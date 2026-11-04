"use client";

// /demo (development only): a duel field with no server behind it, for trying the summon
// animations. Pick a monster and a kind of summon, then click a Monster Zone on either
// side: the page plays the messages a real duel would send for it (materials first,
// then the summon), one after another with the pauses the animations ask for.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Autocomplete, Box, Button, CircularProgress, MenuItem, Paper, Stack, TextField, Typography } from "@mui/material";
import { AppProvider, useApp } from "../AppContext";
import DuelView from "../duel/DuelView";
import { DuelClient } from "@/lib/game/client";
import { LOC, POS } from "@/lib/game/duel";
import { OcgMessageType as T, type ServerMessage } from "@/lib/protocol/gamemsg";
import { CTOS } from "@/lib/protocol/constants";
import { TYPE, type CardInfo } from "@/lib/data/cards";

type Kind = "special" | "ritual" | "fusion" | "synchro" | "xyz" | "link";
type Source = "hand" | "deck" | "grave" | "removed";
type Materials = "field" | "hand";

const KINDS: [Kind, string][] = [
  ["special", "Special Summon"],
  ["ritual", "Ritual Summon"],
  ["fusion", "Fusion Summon"],
  ["synchro", "Synchro Summon"],
  ["xyz", "Xyz Summon"],
  ["link", "Link Summon"],
];
const SOURCES: [Source, string][] = [
  ["hand", "from the hand"],
  ["deck", "from the Deck"],
  ["grave", "from the GY"],
  ["removed", "from banishment"],
];

/** REASON_* bits (ocgcore). */
const R = {
  RELEASE: 0x2,
  MATERIAL: 0x8,
  SPSUMMON: 0x800,
  FUSION: 0x40000,
  SYNCHRO: 0x80000,
  RITUAL: 0x100000,
  XYZ: 0x200000,
  LINK: 0x10000000,
};
const KIND_REASON: Partial<Record<Kind, number>> = { fusion: R.FUSION, synchro: R.SYNCHRO, xyz: R.XYZ, link: R.LINK, ritual: R.RITUAL };

const isMonster = (c: CardInfo) => (c.type & TYPE.MONSTER) !== 0 && (c.type & TYPE.TOKEN) === 0;
const isExtra = (c: CardInfo) => (c.type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK)) !== 0;
const popcount = (n: number) => {
  let k = 0;
  for (let x = n >>> 0; x; x &= x - 1) k++;
  return k;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function DemoPage() {
  return (
    <AppProvider>
      <Demo />
    </AppProvider>
  );
}

function Demo() {
  const { loading, res, config } = useApp();
  const [round, setRound] = useState(0);
  if (loading || !res || !config) {
    return (
      <Stack sx={{ height: "100vh", alignItems: "center", justifyContent: "center" }} spacing={2}>
        <CircularProgress />
        <Typography color="text.secondary">{loading || "Loading…"}</Typography>
      </Stack>
    );
  }
  // A new round is a fresh field.
  return <DemoField key={round} onReset={() => setRound((r) => r + 1)} />;
}

function DemoField({ onReset }: { onReset: () => void }) {
  const { res, config } = useApp();
  const db = res!.cards;
  const monsters = useMemo(() => [...db.cards.values()].filter(isMonster).sort((a, b) => a.name.localeCompare(b.name)), [db]);
  const [card, setCard] = useState<CardInfo | null>(null);
  const [kind, setKind] = useState<Kind>("special");
  const [source, setSource] = useState<Source>("hand");
  const [materials, setMaterials] = useState<Materials>("field");
  const [defense, setDefense] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // What the next click on a zone does (read when the click comes).
  const choice = useRef({ card, kind, source, materials, defense });
  choice.current = { card, kind, source, materials, defense };

  /** The client the field shows: no server, its "sent" answers come back to us. */
  const [client] = useState(() => {
    let onAnswer: (body: Uint8Array) => void = () => {};
    const c = new DuelClient({
      name: "You",
      version: config!.clientVersion,
      formatter: res!.formatter(),
      transport: () => ({
        send(data: Uint8Array) {
          // A CTOS packet: u16 length | u8 type | body. Only the zone answers matter.
          if (data[2] === CTOS.RESPONSE) onAnswer(data.subarray(3));
        },
        close() {},
      }),
    });
    c.join(0, "");
    c.status = "dueling";
    c.selfPos = 0;
    return Object.assign(c, { setOnAnswer: (f: (body: Uint8Array) => void) => (onAnswer = f) });
  });
  const emit = useCallback(() => (client as unknown as { emit(): void }).emit(), [client]);

  /** Applies messages one by one, waiting as long as each one's animation asks (as a real duel does). */
  const play = useCallback(
    async (msgs: object[]) => {
      for (const m of msgs) {
        if ("pause" in m) {
          await sleep((m as { pause: number }).pause);
          continue;
        }
        client.duel.apply(m as unknown as ServerMessage);
        emit();
        const hold = client.duel.takeHold();
        await sleep(Math.max(hold, 60));
      }
    },
    [client, emit],
  );

  /** Asks for a zone: every free Monster Zone on both sides can be clicked. */
  const askZone = useCallback(() => {
    const d = client.duel;
    let mask = 0;
    for (const p of [0, 1]) {
      const shift = p === d.me ? 0 : 16;
      // Spell & Trap Zones and the unused bits: not selectable.
      mask |= 0xff80 << shift;
      d.players[p].mzone.forEach((c, i) => {
        if (c) mask |= 1 << (i + shift);
      });
    }
    client.prompt = { id: Date.now(), msg: { type: T.SELECT_DISFIELD, player: d.me, count: 1, field_mask: mask >>> 0 } as unknown as ServerMessage, hint: 0n };
    emit();
  }, [client, emit]);

  // The empty duel: 40 cards in each Deck, 15 in each Extra Deck, 5 in each hand.
  useEffect(() => {
    const randomMains = (n: number) => Array.from({ length: n }, () => pick(monsters.filter((c) => !isExtra(c)))?.code ?? 0);
    client.duel.apply({ type: T.START, playerType: 0, lp: [8000, 8000], deck: [40, 40], extra: [15, 15] } as unknown as ServerMessage);
    client.duel.apply({ type: T.NEW_TURN, player: 0 } as unknown as ServerMessage);
    play([
      { type: T.DRAW, player: 0, drawn: randomMains(5).map((code) => ({ code, position: POS.FACEUP_ATTACK })) },
      { type: T.DRAW, player: 1, drawn: randomMains(5).map(() => ({ code: 0, position: POS.FACEDOWN_DEFENSE })) },
    ]).then(askZone);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A zone was clicked: summon there.
  useEffect(() => {
    client.setOnAnswer((body) => {
      const player = body[0];
      const sequence = body[2];
      const c = choice.current;
      if (!c.card) {
        setNote("Pick a monster first.");
        askZone();
        return;
      }
      setBusy(true);
      setNote(null);
      const msgs = summonMessages(client, db, monsters, c, player, sequence);
      play(msgs)
        .catch((e) => setNote(String(e)))
        .finally(() => {
          setBusy(false);
          askZone();
        });
    });
  }, [client, db, monsters, play, askZone]);

  const usesSource = kind === "special";
  const usesMaterials = kind !== "special";
  return (
    <Box sx={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <Paper square elevation={0} sx={{ borderBottom: 1, borderColor: "divider", px: 2, py: 1, position: "relative", zIndex: 3 }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 1 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
            Summon demo
          </Typography>
          <Autocomplete
            size="small"
            sx={{ width: 320 }}
            options={monsters}
            value={card}
            onChange={(_, v) => setCard(v)}
            getOptionLabel={(c) => c.name}
            isOptionEqualToValue={(a, b) => a.code === b.code}
            // Thousands of monsters: match by name (or passcode) and show the first 100.
            filterOptions={(opts, { inputValue }) => {
              const q = inputValue.trim().toLowerCase();
              const out = q ? opts.filter((c) => c.name.toLowerCase().includes(q) || String(c.code) === q) : opts;
              return out.slice(0, 100);
            }}
            renderOption={(props, c) => (
              <li {...props} key={c.code}>
                {c.name}
              </li>
            )}
            renderInput={(p) => <TextField {...p} label="Monster" />}
          />
          <TextField select size="small" label="Summon" value={kind} onChange={(e) => setKind(e.target.value as Kind)} sx={{ width: 170 }}>
            {KINDS.map(([k, label]) => (
              <MenuItem key={k} value={k}>
                {label}
              </MenuItem>
            ))}
          </TextField>
          {usesSource && (
            <TextField select size="small" label="From" value={source} onChange={(e) => setSource(e.target.value as Source)} sx={{ width: 170 }}>
              {SOURCES.map(([k, label]) => (
                <MenuItem key={k} value={k}>
                  {label}
                </MenuItem>
              ))}
            </TextField>
          )}
          {usesMaterials && (
            <TextField
              select
              size="small"
              label={kind === "ritual" ? "Tributes" : "Materials"}
              value={materials}
              onChange={(e) => setMaterials(e.target.value as Materials)}
              sx={{ width: 150 }}
            >
              <MenuItem value="field">on the field</MenuItem>
              <MenuItem value="hand">in the hand</MenuItem>
            </TextField>
          )}
          <TextField
            select
            size="small"
            label="Position"
            value={defense && kind !== "link" ? "def" : "atk"}
            onChange={(e) => setDefense(e.target.value === "def")}
            disabled={kind === "link"}
            sx={{ width: 120 }}
          >
            <MenuItem value="atk">Attack</MenuItem>
            <MenuItem value="def">Defense</MenuItem>
          </TextField>
          <Typography variant="body2" color={note ? "warning.main" : "text.secondary"} sx={{ flex: 1, minWidth: 200 }}>
            {busy ? "Summoning…" : (note ?? "Click a free Monster Zone (yours or the opponent's) to summon there.")}
          </Typography>
          <Button variant="outlined" size="small" onClick={onReset} disabled={busy}>
            Clear field
          </Button>
        </Stack>
      </Paper>
      <Box sx={{ flex: 1, minHeight: 0 }}>
        <DuelView client={client} height="100%" />
      </Box>
    </Box>
  );
}

function pick<X>(list: X[]): X | undefined {
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * The messages for one summon, as a duel would send them: the materials leave (from the
 * field or the hand; put there first if needed), then the monster arrives in the zone.
 * Material cards are random monsters from the database that fit (a Tuner and the rest of
 * the Level for a Synchro Summon, the Rank's Level for an Xyz Summon, one per Link Arrow
 * for a Link Summon).
 */
function summonMessages(
  client: DuelClient,
  db: { cards: Map<number, CardInfo> },
  monsters: CardInfo[],
  c: { card: CardInfo | null; kind: Kind; source: Source; materials: Materials; defense: boolean },
  player: number,
  sequence: number,
): object[] {
  const d = client.duel;
  const card = c.card!;
  const main = monsters.filter((m) => !isExtra(m));
  const position = c.kind !== "link" && c.defense ? POS.FACEUP_DEFENSE : POS.FACEUP_ATTACK;
  const zone = { controller: player, location: LOC.MZONE, sequence, position };
  const out: object[] = [];
  const field = d.players[player];
  // Free Monster Zones besides the target, for materials put on the field first.
  const free = [0, 1, 2, 3, 4].filter((i) => i !== sequence && !field.mzone[i]);
  let handSize = field.hand.length;

  /** Puts a card in `player`'s hand (drawn) and returns its place. */
  const toHand = (code: number) => {
    out.push({ type: T.DRAW, player, drawn: [{ code: player === d.me ? code : 0, position: POS.FACEUP_ATTACK }] });
    return { controller: player, location: LOC.HAND, sequence: handSize++, position: POS.FACEUP_ATTACK };
  };

  if (c.kind === "special") {
    let from: object;
    if (c.source === "hand") {
      from = toHand(card.code);
    } else if (c.source === "deck") {
      from = { controller: player, location: LOC.DECK, sequence: field.deck.length - 1, position: POS.FACEDOWN_DEFENSE };
    } else {
      // Put it there first, then summon it from there.
      const location = c.source === "grave" ? LOC.GRAVE : LOC.REMOVED;
      const pile = c.source === "grave" ? field.grave : field.removed;
      out.push({ type: T.MOVE, card: card.code, from: { controller: player, location: 0, sequence: 0, position: 0 }, to: { controller: player, location, sequence: pile.length, position: POS.FACEUP_ATTACK }, reason: 0 });
      from = { controller: player, location, sequence: pile.length, position: POS.FACEUP_ATTACK };
    }
    out.push({ type: T.MOVE, card: card.code, from, to: zone, reason: R.SPSUMMON });
    return out;
  }

  // The materials (or tributes).
  const level = card.level & 0xff;
  let codes: number[];
  if (c.kind === "synchro") {
    const total = Math.max(2, level || 2);
    const tunerLevel = Math.max(1, Math.min(total - 1, Math.floor(Math.random() * (total - 1)) + 1));
    const tuner = pick(main.filter((m) => m.type & TYPE.TUNER && (m.level & 0xff) === tunerLevel)) ?? pick(main.filter((m) => m.type & TYPE.TUNER));
    const rest = pick(main.filter((m) => !(m.type & TYPE.TUNER) && (m.level & 0xff) === total - (tuner ? tuner.level & 0xff : 0))) ?? pick(main);
    codes = [tuner?.code ?? 0, rest?.code ?? 0];
  } else if (c.kind === "xyz") {
    const same = main.filter((m) => (m.level & 0xff) === level);
    codes = [pick(same.length ? same : main), pick(same.length ? same : main)].map((m) => m?.code ?? 0);
  } else if (c.kind === "link") {
    codes = Array.from({ length: Math.max(1, popcount(card.linkMarker)) }, () => pick(monsters)?.code ?? 0);
  } else {
    // Fusion: two monsters. Ritual: one tribute.
    codes = Array.from({ length: c.kind === "fusion" ? 2 : 1 }, () => pick(main)?.code ?? 0);
  }
  const onField = c.materials === "field" && free.length >= codes.length;
  const places = codes.map((code, i) => {
    if (onField) {
      const at = { controller: player, location: LOC.MZONE, sequence: free[i], position: POS.FACEUP_ATTACK };
      // There already (no summon animation: not a summon).
      out.push({ type: T.MOVE, card: code, from: { controller: player, location: 0, sequence: 0, position: 0 }, to: at, reason: 0 });
      return at;
    }
    return toHand(code);
  });
  // A moment to see them before they go.
  out.push({ pause: 700 });

  const bit = KIND_REASON[c.kind]!;
  if (c.kind === "ritual") {
    // The tributes, then the Ritual Monster from the hand.
    const from = toHand(card.code);
    places.forEach((p, i) => out.push({ type: T.MOVE, card: codes[i], from: p, to: { controller: player, location: LOC.GRAVE, sequence: field.grave.length + i, position: POS.FACEUP_ATTACK }, reason: R.RELEASE | R.MATERIAL | bit }));
    out.push({ type: T.MOVE, card: card.code, from, to: zone, reason: R.SPSUMMON | bit });
    return out;
  }
  // From the face-down Extra Deck (its top card becomes this monster).
  const extraSeq = field.extra.length - 1;
  const extra = { controller: player, location: LOC.EXTRA, sequence: extraSeq, position: POS.FACEDOWN_DEFENSE };
  places.forEach((p, i) => {
    // Xyz materials go under the monster (they travel with it); the others to the GY.
    const to =
      c.kind === "xyz"
        ? { ...extra, overlay_sequence: i, position: POS.FACEUP_ATTACK }
        : { controller: player, location: LOC.GRAVE, sequence: field.grave.length + i, position: POS.FACEUP_ATTACK };
    out.push({ type: T.MOVE, card: codes[i], from: p, to, reason: R.MATERIAL | bit });
  });
  out.push({ type: T.MOVE, card: card.code, from: extra, to: zone, reason: R.SPSUMMON | bit });
  return out;
}

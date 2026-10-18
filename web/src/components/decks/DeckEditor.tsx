"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { Box, Stack, Typography } from "@mui/material";
import { useApp } from "../AppContext";
import { CardImage, cardHeight } from "../CardImage";
import type { Banlist } from "@/lib/protocol/banlist";
import type { Deck } from "@/lib/protocol/ydk";
import { TYPE, type CardDatabase } from "@/lib/data/cards";
import { LIMITS, SECTION_NAMES, canPlace, copyDeck, homeSection, isExtraCard, maxCopies, type Section } from "@/lib/data/deckedit";
import { DRAG_TYPE, LimitBadge, readDrag, type DragData } from "./dnd";

const GAP = 4;
const PER_ROW = 10;
/** Rows each section shows (EDOPro: 4 for the Main Deck, 1 for Extra and Side). */
const ROWS: Record<Section, number> = { main: 4, extra: 1, side: 1 };
/** Height of everything but the card rows: section headers, spacing, the hint line. */
const CHROME = 3 * 26 + 2 * 12 + 2 * 12 + 40;

/** Adds `code` to the deck (where it belongs, or the Side Deck). Returns an error, or the new deck. */
export function addCard(deck: Deck, code: number, db: CardDatabase, toSide: boolean): Deck | string {
  const info = db.get(code);
  if (!info) return "Unknown card";
  const section = toSide ? "side" : homeSection(info);
  const err = canPlace(deck, code, section, db);
  if (err) return err;
  const next = copyDeck(deck);
  next[section].push(code);
  return next;
}

/**
 * The deck being edited: Main, Extra and Side, laid out like EDOPro (10 cards a row; when a
 * section has more, its cards overlap so they still fit). Cards can be dragged around, between
 * sections, in from the search results, or out to the search panel to remove them.
 * Right-click removes a card, Shift+right-click moves it to (or back from) the Side Deck, and
 * double-click adds another copy.
 */
export function DeckEditor({
  deck,
  onChange,
  banlist,
  onHover,
  onError,
  fitHeight,
}: {
  deck: Deck;
  onChange: (d: Deck) => void;
  banlist: Banlist | null;
  onHover: (code: number) => void;
  onError: (text: string) => void;
  /** Height all three sections should fit in (px), like EDOPro's one-screen layout. */
  fitHeight?: number;
}) {
  const { res } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // Cards as wide as 10 fit across, but no taller than lets all 6 rows (4 Main, 1 Extra,
  // 1 Side) fit in fitHeight; the sections are then centred.
  const byWidth = Math.floor((width - GAP * (PER_ROW - 1)) / PER_ROW);
  // Everything that isn't card rows (headers, spacing, borders, the hint line), as measured
  // after the last render; CHROME is only the first guess.
  const [chrome, setChrome] = useState(CHROME);
  const rowsRoom = fitHeight ? fitHeight - chrome - GAP * 3 : Infinity;
  const byHeight = Math.floor(((rowsRoom / 6) * 59) / 86);
  const cw = Math.max(12, Math.min(byWidth, byHeight));
  const ch = cardHeight(cw);
  const rowW = Math.min(width, cw * PER_ROW + GAP * (PER_ROW - 1));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measured = Math.ceil(el.getBoundingClientRect().height - (6 * ch + 3 * GAP));
    if (Math.abs(measured - chrome) > 1) setChrome(measured);
  });
  /** Where a dragged card would go. */
  const [marker, setMarker] = useState<{ section: Section; index: number } | null>(null);
  const db = res?.cards;

  const geometry = (s: Section) => {
    const n = deck[s].length;
    const rows = ROWS[s];
    const cols = Math.max(PER_ROW, Math.ceil(n / rows));
    const step = cols > PER_ROW ? (rowW - cw) / (cols - 1) : cw + GAP;
    return { n, rows, cols, step };
  };

  /** The insertion index for a drop at this point in a section. */
  const indexAt = (s: Section, e: DragEvent<HTMLElement>) => {
    const g = geometry(s);
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const row = Math.min(g.rows - 1, Math.max(0, Math.floor(y / (ch + GAP))));
    // Left half of a card's visible part: before it; right half: after it.
    const half = Math.min(cw, g.step) / 2;
    const col = Math.min(g.cols, Math.max(0, Math.floor((x - half) / g.step) + 1));
    return Math.min(g.n, row * g.cols + col);
  };

  const fail = (err: string) => onError(err);

  const drop = (s: Section, index: number, d: DragData) => {
    if (!db) return;
    if (d.from === "search") {
      const info = db.get(d.code);
      // Dropped on the wrong one of Main / Extra: it goes where it belongs.
      const target = info && s !== "side" ? homeSection(info) : s;
      const err = canPlace(deck, d.code, target, db);
      if (err) return fail(err);
      const next = copyDeck(deck);
      next[target].splice(target === s ? index : next[target].length, 0, d.code);
      return onChange(next);
    }
    if (deck[d.from][d.index] !== d.code) return;
    const err = canPlace(deck, d.code, s, db, d.from);
    if (err) return fail(err);
    const next = copyDeck(deck);
    next[d.from].splice(d.index, 1);
    const at = d.from === s && d.index < index ? index - 1 : index;
    next[s].splice(Math.min(at, next[s].length), 0, d.code);
    onChange(next);
  };

  const remove = (s: Section, index: number) => {
    const next = copyDeck(deck);
    next[s].splice(index, 1);
    onChange(next);
  };

  /** Shift+right-click: to the Side Deck, or from it back to Main / Extra. */
  const toggleSide = (s: Section, index: number) => {
    if (!db) return;
    const code = deck[s][index];
    const info = db.get(code);
    const target: Section = s === "side" ? (info ? homeSection(info) : "main") : "side";
    const err = canPlace(deck, code, target, db, s);
    if (err) return fail(err);
    const next = copyDeck(deck);
    next[s].splice(index, 1);
    next[target].push(code);
    onChange(next);
  };

  const another = (code: number) => {
    if (!db) return;
    const r = addCard(deck, code, db, false);
    if (typeof r === "string") fail(r);
    else onChange(r);
  };

  return (
    <Stack ref={ref} spacing={1.5} sx={{ minWidth: 0 }}>
      {(["main", "extra", "side"] as Section[]).map((s) => {
        const g = geometry(s);
        const height = g.rows * ch + (g.rows - 1) * GAP;
        return (
          <Box key={s}>
            <Box sx={{ width: rowW, mx: "auto" }}>
              <SectionHeader section={s} codes={deck[s]} db={db} />
            </Box>
            <Box
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const index = indexAt(s, e);
                if (marker?.section !== s || marker.index !== index) setMarker({ section: s, index });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setMarker(null);
              }}
              onDrop={(e) => {
                const d = readDrag(e);
                const index = indexAt(s, e);
                setMarker(null);
                if (!d) return;
                e.preventDefault();
                drop(s, index, d);
              }}
              sx={{
                position: "relative",
                height,
                width: rowW,
                mx: "auto",
                bgcolor: "rgba(255,255,255,0.03)",
                border: 1,
                borderColor: marker?.section === s ? "primary.main" : "divider",
                borderRadius: 1,
                boxSizing: "content-box",
              }}
            >
              {deck[s].map((code, i) => (
                <DeckCard
                  key={`${s}-${i}-${code}`}
                  code={code}
                  section={s}
                  index={i}
                  left={(i % g.cols) * g.step}
                  top={Math.floor(i / g.cols) * (ch + GAP)}
                  width={cw}
                  limit={db ? maxCopies(code, db, banlist) : 3}
                  onHover={onHover}
                  onRemove={remove}
                  onToggleSide={toggleSide}
                  onAnother={another}
                />
              ))}
              {marker?.section === s && (
                <Box
                  sx={{
                    position: "absolute",
                    width: 3,
                    height: ch,
                    bgcolor: "primary.main",
                    borderRadius: 2,
                    left: Math.max(0, (marker.index % g.cols) * g.step - 3),
                    top: Math.min(g.rows - 1, Math.floor(marker.index / g.cols)) * (ch + GAP),
                    pointerEvents: "none",
                    zIndex: 100,
                  }}
                />
              )}
            </Box>
          </Box>
        );
      })}
      {/* The hint line goes on short screens, to leave the room to the cards. */}
      <Typography variant="caption" color="text.secondary" sx={{ display: fitHeight !== undefined && fitHeight < 560 ? "none" : undefined }}>
        Drag cards in from the search, between sections, or back to the search to remove them. Right-click: remove · Shift+right-click: to / from the Side Deck ·
        Double-click: one more copy.
      </Typography>
    </Stack>
  );
}

const DeckCard = memo(function DeckCard({
  code,
  section,
  index,
  left,
  top,
  width,
  limit,
  onHover,
  onRemove,
  onToggleSide,
  onAnother,
}: {
  code: number;
  section: Section;
  index: number;
  left: number;
  top: number;
  width: number;
  limit: number;
  onHover: (code: number) => void;
  onRemove: (s: Section, i: number) => void;
  onToggleSide: (s: Section, i: number) => void;
  onAnother: (code: number) => void;
}) {
  return (
    <Box
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ code, from: section, index } satisfies DragData));
        e.dataTransfer.effectAllowed = "copyMove";
      }}
      onMouseEnter={() => onHover(code)}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.shiftKey) onToggleSide(section, index);
        else onRemove(section, index);
      }}
      onDoubleClick={() => onAnother(code)}
      sx={{
        position: "absolute",
        left,
        top,
        zIndex: index,
        cursor: "grab",
        transition: "left .15s ease, top .15s ease",
        "&:hover": { filter: "brightness(1.15)" },
      }}
    >
      <CardImage code={code} width={width} />
      <LimitBadge limit={limit} size={Math.max(14, Math.round(width * 0.26))} />
    </Box>
  );
});

/** "Main Deck 40 · Monster 20 · Spell 12 · Trap 8" (Extra: by kind). */
function SectionHeader({ section, codes, db }: { section: Section; codes: number[]; db?: CardDatabase }) {
  const count = (bit: number) => codes.filter((c) => (db?.get(c)?.type ?? 0) & bit).length;
  const parts =
    section === "extra"
      ? ([
          ["Fusion", count(TYPE.FUSION)],
          ["Synchro", count(TYPE.SYNCHRO)],
          ["Xyz", count(TYPE.XYZ)],
          ["Link", count(TYPE.LINK)],
        ] as const)
      : ([
          ["Monster", count(TYPE.MONSTER)],
          ["Spell", count(TYPE.SPELL)],
          ["Trap", count(TYPE.TRAP)],
          ...(section === "side" ? ([["Extra", codes.filter((c) => db?.get(c) && isExtraCard(db.get(c)!)).length]] as const) : []),
        ] as const);
  const { min, max } = LIMITS[section];
  const bad = codes.length > max || codes.length < min;
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: "baseline", mb: 0.5 }}>
      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
        {SECTION_NAMES[section]}{" "}
        <Box component="span" sx={{ color: bad ? "warning.main" : "text.secondary" }}>
          {codes.length}
        </Box>
      </Typography>
      {parts
        .filter(([, n]) => n > 0)
        .map(([label, n]) => (
          <Typography key={label} variant="caption" color="text.secondary">
            {label} {n}
          </Typography>
        ))}
    </Stack>
  );
}

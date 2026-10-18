"use client";

import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Checkbox, FormControlLabel, MenuItem, Popover, Stack, TextField, Typography } from "@mui/material";
import { useApp } from "../AppContext";
import { CardImage } from "../CardImage";
import type { Banlist } from "@/lib/protocol/banlist";
import { allowedCopies } from "@/lib/protocol/banlist";
import { TYPE, type CardInfo } from "@/lib/data/cards";
import { ATTRIBUTES, RACES } from "@/lib/data/strings";
import { EMPTY_FILTER, SUBTYPES, filterIsEmpty, linkRating, searchCards, type CardFilter } from "@/lib/data/deckedit";
import { DRAG_TYPE, LimitBadge, readDrag, type DragData } from "./dnd";

const ROW_H = 58;
const THUMB_W = 38;

export type SortKey = "type" | "name" | "atk" | "def" | "level";

/** The search's state: filters and the matching cards (in EDOPro's type order). */
export function useCardSearch(banlist: Banlist | null) {
  const { res } = useApp();
  const [filter, setFilter] = useState<CardFilter>(EMPTY_FILTER);
  // Typing stays smooth: the search runs on the deferred value.
  const deferred = useDeferredValue(filter);
  const result = useMemo(() => {
    if (!res || filterIsEmpty(deferred)) return { cards: [] as CardInfo[], more: false };
    return searchCards(res.cards, deferred, banlist, "type", 3000, res.strings.setname);
  }, [res, deferred, banlist]);
  return { filter, setFilter, result };
}
export type CardSearchState = ReturnType<typeof useCardSearch>;

/** Link Arrows in their 3x3 positions (EDOPro's marker bits); the middle is empty. */
const ARROWS: ([number, string] | null)[] = [
  [0x040, "↖"],
  [0x080, "↑"],
  [0x100, "↗"],
  [0x008, "←"],
  null,
  [0x020, "→"],
  [0x001, "↙"],
  [0x002, "↓"],
  [0x004, "↘"],
];

/**
 * EDOPro's search filters in two columns. Left: card category and kind, Attribute, Type,
 * Level/Rank and Scale, alternative formats and Link Arrows. Right: limit, ATK, DEF, the
 * name/text search and Clear.
 */
export function SearchFilters({ search }: { search: CardSearchState }) {
  const { filter: f, setFilter, result } = search;
  const set = (patch: Partial<CardFilter>) => setFilter((prev) => ({ ...prev, ...patch }));
  const subtypes = f.kind === "all" ? [] : SUBTYPES[f.kind];
  const monsters = f.kind === "all" || f.kind === "monster";
  const [arrowsAt, setArrowsAt] = useState<HTMLElement | null>(null);
  const numberHint = 'A number, ">=", "<=", a range like "1000-2000", or "?"';
  const field = { size: "small" as const, fullWidth: true };
  return (
    // One grid: the two columns' rows line up (Link Arrows and Clear search are level).
    <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: 1, rowGap: 0.75, alignItems: "center", alignContent: "start" }}>
        <Stack direction="row" spacing={1}>
          <TextField select {...field} label="Card" value={f.kind} onChange={(e) => set({ kind: e.target.value as CardFilter["kind"], subtype: 0 })}>
            <MenuItem value="all">All</MenuItem>
            <MenuItem value="monster">Monster</MenuItem>
            <MenuItem value="spell">Spell</MenuItem>
            <MenuItem value="trap">Trap</MenuItem>
          </TextField>
          <TextField select {...field} label="Kind" value={f.subtype} onChange={(e) => set({ subtype: Number(e.target.value) })} disabled={!subtypes.length}>
            <MenuItem value={0}>Any</MenuItem>
            {subtypes.map(([bit, name]) => (
              <MenuItem key={bit} value={bit}>
                {name}
              </MenuItem>
            ))}
          </TextField>
        </Stack>
        <TextField select {...field} label="Limit" value={f.limit} onChange={(e) => set({ limit: e.target.value as CardFilter["limit"] })}>
          <MenuItem value="all">Any</MenuItem>
          <MenuItem value="0">Forbidden</MenuItem>
          <MenuItem value="1">Limited</MenuItem>
          <MenuItem value="2">Semi-Limited</MenuItem>
          <MenuItem value="3">Unlimited</MenuItem>
        </TextField>
        <TextField select {...field} label="Attribute" value={f.attribute} onChange={(e) => set({ attribute: Number(e.target.value) })} disabled={!monsters}>
          <MenuItem value={0}>Any</MenuItem>
          {ATTRIBUTES.map(([bit, name]) => (
            <MenuItem key={bit} value={bit}>
              {name}
            </MenuItem>
          ))}
        </TextField>
        <TextField {...field} label="ATK" value={f.atk} onChange={(e) => set({ atk: e.target.value })} disabled={!monsters} placeholder=">=2000" title={numberHint} autoComplete="off" />
        <TextField select {...field} label="Type" value={String(f.race)} onChange={(e) => set({ race: BigInt(e.target.value) })} disabled={!monsters}>
          <MenuItem value="0">Any</MenuItem>
          {RACES.map(([bit, name]) => (
            <MenuItem key={String(bit)} value={String(bit)}>
              {name}
            </MenuItem>
          ))}
        </TextField>
        <TextField {...field} label="DEF" value={f.def} onChange={(e) => set({ def: e.target.value })} disabled={!monsters} placeholder=">=2000" title={numberHint} autoComplete="off" />
        <Stack direction="row" spacing={1}>
          <TextField
            {...field}
            label="Level / Rank / Link"
            value={f.level}
            onChange={(e) => set({ level: e.target.value })}
            disabled={!monsters}
            placeholder="4"
            title={'Level, Rank or Link rating: a number, ">=4", "<=4" or "1-4"'}
            autoComplete="off"
          />
          <TextField {...field} label="Scale" value={f.scale} onChange={(e) => set({ scale: e.target.value })} disabled={!monsters} placeholder="4" title={numberHint} autoComplete="off" />
        </Stack>
        <TextField
          {...field}
          label="Search"
          value={f.text}
          onChange={(e) => set({ text: e.target.value })}
          placeholder="Name or text · $name · @archetype"
          title={'Name or card text. "$..." searches names only, "@..." an archetype. A passcode finds that card.'}
          autoComplete="off"
        />
        {/* Same two halves as Level / Scale above: Link Arrows starts where Scale does. */}
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: 1, alignItems: "center", justifyItems: "start" }}>
          <FormControlLabel
            control={<Checkbox size="small" checked={f.alternative} onChange={(e) => set({ alternative: e.target.checked })} />}
            label={<Typography variant="body2">Alternative formats</Typography>}
            title="Also cards outside the OCG and TCG (anime, video games, Rush, unreleased...)"
            sx={{ mr: 0 }}
          />
          <Button size="small" variant={f.linkMarkers ? "contained" : "outlined"} onClick={(e) => setArrowsAt(e.currentTarget)} disabled={!monsters}>
            Link Arrows{f.linkMarkers ? ` (${popcount(f.linkMarkers)})` : ""}
          </Button>
          <Popover
            open={!!arrowsAt}
            anchorEl={arrowsAt}
            onClose={() => setArrowsAt(null)}
            anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
            transformOrigin={{ vertical: "top", horizontal: "right" }}
          >
            <Box sx={{ p: 1.5 }}>
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
                Link Monsters with all of these arrows
              </Typography>
              <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 40px)", gap: 0.5, justifyContent: "center" }}>
                {ARROWS.map((a, i) =>
                  a ? (
                    <Button
                      key={i}
                      size="small"
                      variant={f.linkMarkers & a[0] ? "contained" : "outlined"}
                      onClick={() => set({ linkMarkers: f.linkMarkers ^ a[0] })}
                      sx={{ minWidth: 0, width: 40, height: 40, fontSize: 20, p: 0 }}
                    >
                      {a[1]}
                    </Button>
                  ) : (
                    <Box key={i} />
                  ),
                )}
              </Box>
              <Button size="small" fullWidth sx={{ mt: 1 }} onClick={() => set({ linkMarkers: 0 })} disabled={!f.linkMarkers}>
                Any arrows
              </Button>
            </Box>
          </Popover>
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
          <Typography variant="body2" color="text.secondary">
            {filterIsEmpty(f) ? "" : `${result.cards.length}${result.more ? "+" : ""} result${result.cards.length === 1 ? "" : "s"}`}
          </Typography>
          <Button size="small" variant="outlined" onClick={() => setFilter(EMPTY_FILTER)}>
            Clear search
          </Button>
        </Stack>
    </Box>
  );
}

function popcount(n: number) {
  let c = 0;
  for (let m = n; m; m &= m - 1) c++;
  return c;
}

/**
 * The search results, right of the deck. They can be dragged into the deck, or added with
 * right-click / double-click (Shift: to the Side Deck). Dropping a deck card here removes it
 * from the deck.
 */
export function SearchResults({
  search,
  banlist,
  onHover,
  onAdd,
  onRemove,
}: {
  search: CardSearchState;
  banlist: Banlist | null;
  onHover: (code: number) => void;
  onAdd: (code: number, toSide: boolean) => void;
  onRemove: (from: DragData) => void;
}) {
  const [dropOver, setDropOver] = useState(false);
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        height: "100%",
        outline: dropOver ? "2px dashed" : "none",
        outlineColor: "error.main",
        borderRadius: 1,
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropOver(false);
      }}
      onDrop={(e) => {
        setDropOver(false);
        const d = readDrag(e);
        // A deck card dropped back here leaves the deck.
        if (d && d.from !== "search") {
          e.preventDefault();
          onRemove(d);
        }
      }}
    >
      <Results cards={search.result.cards} banlist={banlist} onHover={onHover} onAdd={onAdd} empty={filterIsEmpty(search.filter)} />
    </Box>
  );
}

/** The result rows; only the visible ones are rendered. */
function Results({
  cards,
  banlist,
  onHover,
  onAdd,
  empty,
}: {
  cards: CardInfo[];
  banlist: Banlist | null;
  onHover: (code: number) => void;
  onAdd: (code: number, toSide: boolean) => void;
  empty: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  // A new search starts at the top.
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setTop(0);
  }, [cards]);
  const first = Math.max(0, Math.floor(top / ROW_H) - 4);
  const last = Math.min(cards.length, Math.ceil((top + height) / ROW_H) + 4);
  return (
    <Box
      ref={ref}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      sx={{ flex: 1, minHeight: 200, overflowY: "auto", position: "relative", border: 1, borderColor: "divider", borderRadius: 1 }}
    >
      {empty ? (
        <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
          Search by name or passcode, or pick a filter.
        </Typography>
      ) : !cards.length ? (
        <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
          No cards found.
        </Typography>
      ) : (
        <Box sx={{ height: cards.length * ROW_H, position: "relative" }}>
          {cards.slice(first, last).map((c, i) => (
            <ResultRow key={c.code} card={c} top={(first + i) * ROW_H} limit={Math.min(3, allowedCopies(banlist, c.code, c.alias))} onHover={onHover} onAdd={onAdd} />
          ))}
        </Box>
      )}
    </Box>
  );
}

const ResultRow = memo(function ResultRow({
  card,
  top,
  limit,
  onHover,
  onAdd,
}: {
  card: CardInfo;
  top: number;
  limit: number;
  onHover: (code: number) => void;
  onAdd: (code: number, toSide: boolean) => void;
}) {
  const { res } = useApp();
  const t = card.type;
  const monster = (t & TYPE.MONSTER) !== 0;
  const level = t & TYPE.LINK ? `Link ${linkRating(card)}` : t & TYPE.XYZ ? `Rank ${card.level}` : `Lv ${card.level}`;
  const stats = monster ? `${res?.attributeNames(card.attribute).join("/") ?? ""} · ${level} · ${stat(card.attack)}${t & TYPE.LINK ? "" : ` / ${stat(card.defense)}`}` : "";
  return (
    <Box
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ code: card.code, from: "search" } satisfies DragData));
        // "copyMove": the deck accepts drops as "move" (a plain "copy" would be refused there).
        e.dataTransfer.effectAllowed = "copyMove";
      }}
      onMouseEnter={() => onHover(card.code)}
      onContextMenu={(e) => {
        e.preventDefault();
        onAdd(card.code, e.shiftKey);
      }}
      onDoubleClick={(e) => onAdd(card.code, e.shiftKey)}
      sx={{
        position: "absolute",
        top,
        left: 0,
        right: 0,
        height: ROW_H,
        display: "flex",
        alignItems: "center",
        gap: 1,
        px: 1,
        cursor: "grab",
        userSelect: "none",
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      <Box sx={{ position: "relative", flex: "0 0 auto" }}>
        <CardImage code={card.code} width={THUMB_W} />
        <LimitBadge limit={limit} size={14} />
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
          {card.name}
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap component="div">
          {res?.typeLine(card)}
        </Typography>
        {stats && (
          <Typography variant="caption" color="text.secondary" noWrap component="div">
            {stats}
          </Typography>
        )}
      </Box>
    </Box>
  );
});

const stat = (v: number) => (v < 0 ? "?" : String(v));

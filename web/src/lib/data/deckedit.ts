// Deck building: what may go where (EDOPro's rules), sorting, the card search filters, and
// ydke:// links. No UI here.

import { allowedCopies, type Banlist } from "../protocol/banlist";
import type { Deck } from "../protocol/ydk";
import { EXTRA_DECK_TYPES, TYPE, type CardDatabase, type CardInfo } from "./cards";

export type Section = keyof Deck;
export const SECTIONS: Section[] = ["main", "extra", "side"];
export const SECTION_NAMES: Record<Section, string> = { main: "Main Deck", extra: "Extra Deck", side: "Side Deck" };
/** EDOPro's deck sizes. */
export const LIMITS: Record<Section, { min: number; max: number }> = {
  main: { min: 40, max: 60 },
  extra: { min: 0, max: 15 },
  side: { min: 0, max: 15 },
};

export const emptyDeck = (): Deck => ({ main: [], extra: [], side: [] });
export const copyDeck = (d: Deck): Deck => ({ main: [...d.main], extra: [...d.extra], side: [...d.side] });
export const sameDeck = (a: Deck, b: Deck) => SECTIONS.every((s) => a[s].length === b[s].length && a[s].every((c, i) => c === b[s][i]));

export const isExtraCard = (c: CardInfo) => (c.type & EXTRA_DECK_TYPES) !== 0 && (c.type & TYPE.TOKEN) === 0;
/** Tokens can't be put in a deck at all. */
export const isDeckable = (c: CardInfo) => (c.type & TYPE.TOKEN) === 0;
/** Where a card goes when added without saying where: the Extra Deck for Fusion/Synchro/Xyz/Link. */
export const homeSection = (c: CardInfo): Section => (isExtraCard(c) ? "extra" : "main");
/** Alternate artworks share a name: they count as copies of the same card. */
export const copyKey = (c: CardInfo) => c.alias || c.code;

/** How many copies of `code` the deck has (all sections, alternate artworks included). */
export function copiesIn(deck: Deck, code: number, db: CardDatabase): number {
  const info = db.get(code);
  const key = info ? copyKey(info) : code;
  let n = 0;
  for (const s of SECTIONS) for (const c of deck[s]) if (c === code || (db.get(c) ? copyKey(db.get(c)!) : c) === key) n++;
  return n;
}

/** Copies the banlist allows (at most 3). */
export function maxCopies(code: number, db: CardDatabase, list: Banlist | null): number {
  const info = db.get(code);
  return Math.max(0, Math.min(3, allowedCopies(list, code, info?.alias ?? 0)));
}

/**
 * Whether `code` may be added to `section` (or moved there, if `moving` it within the deck):
 * the right section for its type, the section isn't full, and (when adding) not more copies
 * than three. The banlist doesn't block adding; it only marks cards (EDOPro shows the deck
 * as not valid for that list instead).
 */
export function canPlace(deck: Deck, code: number, section: Section, db: CardDatabase, moving: Section | null = null): string | null {
  const info = db.get(code);
  if (!info) return "Unknown card";
  if (!isDeckable(info)) return "Tokens can't be put in a deck";
  if (section === "main" && isExtraCard(info)) return "Fusion, Synchro, Xyz and Link Monsters go in the Extra Deck";
  if (section === "extra" && !isExtraCard(info)) return "Only Fusion, Synchro, Xyz and Link Monsters go in the Extra Deck";
  if (moving !== section && deck[section].length >= LIMITS[section].max) return `The ${SECTION_NAMES[section]} is full (${LIMITS[section].max})`;
  if (moving === null && copiesIn(deck, code, db) >= 3) return "No more than 3 copies of a card";
  return null;
}

/** What makes the deck not legal under `list` (empty: legal). */
export function deckProblems(deck: Deck, db: CardDatabase, list: Banlist | null): string[] {
  const out: string[] = [];
  if (deck.main.length < LIMITS.main.min) out.push(`Main Deck has ${deck.main.length} cards (40 or more needed)`);
  // One line per card name (alternate artworks count together).
  const seen = new Map<number, number>();
  for (const s of SECTIONS) for (const c of deck[s]) {
    const info = db.get(c);
    const key = info ? copyKey(info) : c;
    if (!seen.has(key)) seen.set(key, c);
  }
  const over = new Set<string>();
  for (const code of seen.values()) {
    const info = db.get(code);
    const n = copiesIn(deck, code, db);
    const max = maxCopies(code, db, list);
    if (n > max) over.add(`${info?.name ?? `#${code}`}: ${n} (${max === 0 ? "forbidden" : `max ${max}`})`);
  }
  out.push(...over);
  return out;
}

/** EDOPro-like order: Monsters, Spells, Traps; then by kind, Level, ATK and name. */
export function compareCards(a: CardInfo, b: CardInfo): number {
  const group = (c: CardInfo) => (c.type & TYPE.MONSTER ? 0 : c.type & TYPE.SPELL ? 1 : 2);
  const kind = (c: CardInfo) => {
    const t = c.type;
    if (t & TYPE.MONSTER) {
      if (t & TYPE.FUSION) return 10;
      if (t & TYPE.SYNCHRO) return 11;
      if (t & TYPE.XYZ) return 12;
      if (t & TYPE.LINK) return 13;
      if (t & TYPE.RITUAL) return 3;
      if (t & TYPE.PENDULUM) return 2;
      return t & TYPE.EFFECT ? 1 : 0;
    }
    if (t & TYPE.QUICKPLAY) return 1;
    if (t & TYPE.CONTINUOUS) return 2;
    if (t & TYPE.EQUIP) return 3;
    if (t & TYPE.FIELD) return 4;
    if (t & TYPE.RITUAL) return 5;
    if (t & TYPE.COUNTER) return 6;
    return 0;
  };
  return (
    group(a) - group(b) ||
    kind(a) - kind(b) ||
    (a.type & TYPE.MONSTER ? b.level - a.level || b.attack - a.attack || b.defense - a.defense : 0) ||
    a.name.localeCompare(b.name) ||
    a.code - b.code
  );
}

export function sortDeck(deck: Deck, db: CardDatabase): Deck {
  const sort = (codes: number[]) =>
    [...codes].sort((x, y) => {
      const a = db.get(x);
      const b = db.get(y);
      if (!a || !b) return (a ? 0 : 1) - (b ? 0 : 1) || x - y;
      return compareCards(a, b);
    });
  return { main: sort(deck.main), extra: sort(deck.extra), side: sort(deck.side) };
}

/** Shuffles the Main Deck (like EDOPro's Shuffle button). */
export function shuffleDeck(deck: Deck): Deck {
  const main = [...deck.main];
  for (let i = main.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [main[i], main[j]] = [main[j], main[i]];
  }
  return { ...copyDeck(deck), main };
}

/* ---------- ydke:// ---------- */

function encodeCodes(codes: number[]): string {
  let bin = "";
  for (const c of codes) bin += String.fromCharCode(c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, (c >>> 24) & 0xff);
  return btoa(bin);
}

/** ydke://<main>!<extra>!<side>! (base64 of little-endian 32-bit passcodes). */
export function toYdke(deck: Deck): string {
  return `ydke://${encodeCodes(deck.main)}!${encodeCodes(deck.extra)}!${encodeCodes(deck.side)}!`;
}

/* ---------- search ---------- */

export interface CardFilter {
  /**
   * Like EDOPro: plain text matches the name or the card text, "$text" the name only, and
   * "@text" an archetype (by its name). A passcode finds that card.
   */
  text: string;
  kind: "all" | "monster" | "spell" | "trap";
  /** One TYPE bit (Effect, Fusion, Quick-Play...), or 0 for any. */
  subtype: number;
  attribute: number;
  race: bigint;
  /** Number filters: "", "4", ">=4", "<2000", "1000-2000", "?" (unknown). */
  level: string;
  scale: string;
  atk: string;
  def: string;
  /** Allowed copies under the chosen banlist, or "all". */
  limit: "all" | "0" | "1" | "2" | "3";
  /** Link Arrows the card must have (all of them), as a link-marker mask; 0 = any. */
  linkMarkers: number;
  /** Also cards outside the OCG and TCG (anime, video games, Rush, unreleased...). */
  alternative: boolean;
}

export const EMPTY_FILTER: CardFilter = {
  text: "",
  kind: "all",
  subtype: 0,
  attribute: 0,
  race: 0n,
  level: "",
  scale: "",
  atk: "",
  def: "",
  limit: "all",
  linkMarkers: 0,
  alternative: false,
};

export const SUBTYPES: Record<"monster" | "spell" | "trap", [number, string][]> = {
  monster: [
    [TYPE.NORMAL, "Normal"],
    [TYPE.EFFECT, "Effect"],
    [TYPE.RITUAL, "Ritual"],
    [TYPE.FUSION, "Fusion"],
    [TYPE.SYNCHRO, "Synchro"],
    [TYPE.XYZ, "Xyz"],
    [TYPE.PENDULUM, "Pendulum"],
    [TYPE.LINK, "Link"],
    [TYPE.TUNER, "Tuner"],
    [TYPE.FLIP, "Flip"],
    [TYPE.TOON, "Toon"],
    [TYPE.SPIRIT, "Spirit"],
    [TYPE.UNION, "Union"],
    [TYPE.GEMINI, "Gemini"],
  ],
  spell: [
    [-1, "Normal"],
    [TYPE.QUICKPLAY, "Quick-Play"],
    [TYPE.CONTINUOUS, "Continuous"],
    [TYPE.EQUIP, "Equip"],
    [TYPE.FIELD, "Field"],
    [TYPE.RITUAL, "Ritual"],
  ],
  trap: [
    [-1, "Normal"],
    [TYPE.CONTINUOUS, "Continuous"],
    [TYPE.COUNTER, "Counter"],
  ],
};

/** "4", ">=4", "<= 2000", "1000-2000", "?" -> a test; null if empty or unreadable. */
export function numberTest(expr: string): ((v: number) => boolean) | null {
  const e = expr.replace(/\s+/g, "");
  if (!e) return null;
  if (e === "?") return (v) => v < 0;
  let m = e.match(/^(\d+)-(\d+)$/);
  if (m) {
    const lo = Math.min(Number(m[1]), Number(m[2]));
    const hi = Math.max(Number(m[1]), Number(m[2]));
    return (v) => v >= lo && v <= hi;
  }
  m = e.match(/^(<=|>=|<|>|=)?(\d+)$/);
  if (!m) return null;
  const n = Number(m[2]);
  switch (m[1]) {
    case "<=":
      return (v) => v >= 0 && v <= n;
    case ">=":
      return (v) => v >= n;
    case "<":
      return (v) => v >= 0 && v < n;
    case ">":
      return (v) => v > n;
    default:
      return (v) => v === n;
  }
}

/** Whether a card is in an archetype (EDOPro's setcode match: base and, if any, sub-archetype). */
export function inArchetype(c: CardInfo, set: number): boolean {
  return c.setcodes.some((s) => (s & 0xfff) === (set & 0xfff) && (s & set) === set);
}


/** Cards matching `f`, in EDOPro's order (or `sort`), at most `max`. */
export function searchCards(
  db: CardDatabase,
  f: CardFilter,
  list: Banlist | null,
  sort: "type" | "name" | "atk" | "def" | "level" = "type",
  max = 3000,
  /** Archetype names (strings.conf "setname"), for "@" searches. */
  setnames?: Map<number, string>,
): { cards: CardInfo[]; more: boolean } {
  const raw = f.text.trim().toLowerCase();
  const mode = raw.startsWith("@") ? "archetype" : raw.startsWith("$") ? "name" : "any";
  const q = mode === "any" ? raw : raw.slice(1).trim();
  const asCode = mode === "any" && /^\d+$/.test(q) ? Number(q) : null;
  const sets = mode === "archetype" && q ? [...(setnames ?? new Map<number, string>())].filter(([, n]) => n.toLowerCase().includes(q)).map(([id]) => id) : [];
  const tests = {
    level: numberTest(f.level),
    scale: numberTest(f.scale),
    atk: numberTest(f.atk),
    def: numberTest(f.def),
  };
  const kindBit = f.kind === "monster" ? TYPE.MONSTER : f.kind === "spell" ? TYPE.SPELL : f.kind === "trap" ? TYPE.TRAP : 0;
  const out: CardInfo[] = [];
  for (const c of db.cards.values()) {
    if (!isDeckable(c)) continue;
    // OCG/TCG cards only, unless alternative formats are wanted.
    if (!f.alternative && !(c.scope & 0x3)) continue;
    if (kindBit && !(c.type & kindBit)) continue;
    if (f.subtype === -1 && c.type & (TYPE.QUICKPLAY | TYPE.CONTINUOUS | TYPE.EQUIP | TYPE.FIELD | TYPE.RITUAL | TYPE.COUNTER)) continue;
    if (f.subtype > 0 && !(c.type & f.subtype)) continue;
    const monster = (c.type & TYPE.MONSTER) !== 0;
    if (f.attribute && !(monster && c.attribute & f.attribute)) continue;
    if (f.race && !(monster && c.race & f.race)) continue;
    if (tests.level && !(monster && tests.level(c.type & TYPE.LINK ? linkRating(c) : c.level))) continue;
    if (tests.scale && !(c.type & TYPE.PENDULUM && tests.scale(c.lscale))) continue;
    if (tests.atk && !(monster && tests.atk(c.attack))) continue;
    if (tests.def && !(monster && !(c.type & TYPE.LINK) && tests.def(c.defense))) continue;
    if (f.linkMarkers && !(c.type & TYPE.LINK && (c.linkMarker & f.linkMarkers) === f.linkMarkers)) continue;
    if (f.limit !== "all" && Math.min(3, allowedCopies(list, c.code, c.alias)) !== Number(f.limit)) continue;
    if (q) {
      if (mode === "archetype") {
        if (!sets.some((set) => inArchetype(c, set))) continue;
      } else if (c.code !== asCode) {
        const name = c.name.toLowerCase().includes(q);
        if (!name && (mode === "name" || !c.desc.toLowerCase().includes(q))) continue;
      }
    }
    out.push(c);
  }
  const by: Record<typeof sort, (a: CardInfo, b: CardInfo) => number> = {
    type: compareCards,
    name: (a, b) => a.name.localeCompare(b.name) || a.code - b.code,
    atk: (a, b) => b.attack - a.attack || compareCards(a, b),
    def: (a, b) => b.defense - a.defense || compareCards(a, b),
    level: (a, b) => b.level - a.level || compareCards(a, b),
  };
  // An exact passcode first.
  out.sort((a, b) => (b.code === asCode ? 1 : 0) - (a.code === asCode ? 1 : 0) || by[sort](a, b));
  return { cards: out.slice(0, max), more: out.length > max };
}

/** A Link Monster's rating (number of arrows). */
export function linkRating(c: CardInfo): number {
  let n = 0;
  for (let m = c.linkMarker; m; m &= m - 1) n++;
  return n;
}

/** True when nothing in the filter narrows the search (EDOPro shows no results then). */
export const filterIsEmpty = (f: CardFilter) =>
  !f.text.trim().replace(/^[@$]/, "") &&
  f.kind === "all" &&
  !f.attribute &&
  !f.race &&
  !f.level &&
  !f.scale &&
  !f.atk &&
  !f.def &&
  f.limit === "all" &&
  !f.linkMarkers;

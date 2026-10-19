"use client";

import { memo, useLayoutEffect, useRef, useState } from "react";
import { Box } from "@mui/material";
import LinkIcon from "@mui/icons-material/Link";
import { useApp } from "./AppContext";
import { DROP_MS, FADE_MS, FLY_MS, LIFT, WINDUP, motion, type AppearStyle, type LandPlan } from "@/lib/game/motion";
import { UPRIGHT, placeOnScreen, tiltOf } from "./duel/tilt";
import { cardImage } from "@/lib/data/config";

/** Every card is drawn at exactly 59:86 (width:height). */
export const CARD_RATIO = 86 / 59;
export const cardHeight = (width: number) => Math.round((width * 86) / 59);

interface Props {
  code: number;
  /** Width in px; height follows the card ratio. */
  width: number;
  faceDown?: boolean;
  /** Rotate 90° for defense position. */
  sideways?: boolean;
  /** Rotate 180° (opponent's cards). */
  flipped?: boolean;
  selected?: boolean;
  highlight?: "action" | "select" | "target" | "linked" | null;
  dim?: boolean;
  /** Effects negated: black and white except the reds, with a glitched red cross. */
  negated?: boolean;
  /** Pop-up: start in colour, then turn negated, to show that it just happened. */
  negateIntro?: boolean;
  /** DuelCard id: enables move animations and lets overlays find this card. */
  trackId?: number;
  /** Chain link numbers shown as badges on the card. */
  chainLinks?: number[];
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  onHover?: (code: number) => void;
  onLeave?: () => void;
  title?: string;
}

/* ---------- move animations (FLIP) ---------- */

const lastRects = new Map<number, DOMRect>();
/**
 * Where each card's element sits in the page layout (offsets, which transforms don't
 * change), to tell a real change of place (a hand re-centring) from its cell being shaken,
 * scaled or lifted by an effect, or its rect read mid-animation on the tilted field.
 */
const lastLayout = new Map<number, string>();
function layoutOf(el: HTMLElement): string {
  let x = 0;
  let y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) {
    x += e.offsetLeft;
    y += e.offsetTop;
  }
  return `${x},${y},${el.offsetWidth},${el.offsetHeight}`;
}
/** The element showing each card right now, so its rect can be re-read after a resize. */
const tracked = new Map<number, HTMLElement>();
if (typeof window !== "undefined") {
  // Layout changes from resizing are not card moves: once the page has settled, every card's
  // stored place becomes where it is now (cards still moving keep their destination).
  let pending = 0;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      for (const [id, el] of tracked) {
        if (!el.isConnected) tracked.delete(id);
        else if (!el.getAnimations().length) {
          lastRects.set(id, el.getBoundingClientRect());
          lastLayout.set(id, layoutOf(el));
        }
      }
    });
  });
}

/** Where vanishing cards (see motion.vanish) were when they left. */
const vanishRects = new Map<number, DOMRect>();

/** Where a vanishing card was last seen on screen. */
export function vanishRect(trackId: number): DOMRect | undefined {
  return vanishRects.get(trackId) ?? lastRects.get(trackId);
}

export function forgetVanish(trackId: number) {
  motion.vanish.delete(trackId);
  // Materials that went somewhere not drawn (Xyz materials, the Deck) never used theirs.
  motion.appear.delete(trackId);
  vanishRects.delete(trackId);
}

/** When (performance.now() ms) each card's latest move animation ends: it has arrived. */
const arrivals = new Map<number, number>();

/** When the card has arrived where it was going (or undefined if it never moved on screen). */
export function arrivalTime(trackId: number): number | undefined {
  return arrivals.get(trackId);
}

/** Last settled on-screen rect of a card (its destination while it is still flying). */
export function cardRect(trackId: number): DOMRect | undefined {
  return lastRects.get(trackId);
}

/** Start keyframe, end keyframe and length (ms) of each way a card can appear. */
const APPEAR: Record<AppearStyle, [Keyframe, Keyframe, number]> = {
  fade: [{ opacity: 0 }, { opacity: 1 }, 380],
  pop: [{ opacity: 0, transform: "scale(1.35)", filter: "brightness(2.5)" }, { opacity: 1, transform: "scale(1)", filter: "brightness(1)" }, 380],
  twist: [{ opacity: 0, transform: "rotate(-540deg) scale(.1)" }, { opacity: 1, transform: "rotate(0) scale(1)" }, 560],
  // Out of a burst of white light (a monster placed in a Spell & Trap Zone).
  light: [
    { opacity: 0, transform: "scale(1.15)", filter: "brightness(4) drop-shadow(0 0 10px #ffffff) drop-shadow(0 0 26px #ffffff)" },
    { opacity: 1, transform: "scale(1)", filter: "brightness(1) drop-shadow(0 0 0px #ffffff) drop-shadow(0 0 0px #ffffff)" },
    620,
  ],
};

/**
 * landAnimation on the tilted field: the card hovers above its cell (lifted off the plane,
 * towards the viewer) and drops onto it. Without a wind-up it hovers in the field's
 * perspective all along. With one, it first shows flat to the screen (turned back by the
 * field's tilt) and upright, and during the wind-up turns to lie like the field before it
 * drops. Where it hovers on screen and how big it is there match the flat field (and the
 * effects drawn at the fall point): above its cell, up the screen for both players, at
 * LIFT.scale. Timing, glow and every other part are as in landAnimation.
 */
function landTilted(el: HTMLElement, plan: LandPlan, prev: DOMRect | undefined, now: DOMRect, tilt: number) {
  const w = WINDUP[plan.windup ?? 0];
  const sin = Math.sin((tilt * Math.PI) / 180);
  // Lifted off the plane far enough that a card stood up to face the screen stays clear of
  // it (in front of the cards around it too); its size on screen is set separately.
  const z = (LIFT.rise * now.height) / sin;
  const enterMs = plan.enter === "fly" ? FLY_MS : plan.enter === "fade" || plan.enter === "grow" ? FADE_MS : 1;
  const shown = plan.hold + enterMs;
  // Only when there is time left for the wind-up before the drop.
  const windsUp = plan.dropAt !== undefined && w.ms > 0 && plan.dropAt > shown;
  const flat = windsUp ? -tilt : 0;
  // The card first shows upright, bottom edge down (an opponent's card the way you see
  // your own), and turns to its place's angle (defense: sideways; opponent: turned 180°)
  // during the wind-up.
  const angle = Number(el.dataset.angle) || 0;
  const spin = windsUp ? -(angle > 180 ? angle - 360 : angle) : 0;
  const tf = (x: number, y: number, depth: number, turn: number, scale: number, z2 = 0) =>
    `translate3d(${x}px, ${y}px, ${depth}px) rotateX(${turn}deg) rotateZ(${z2}deg) scale(${scale})`;
  // Sizes on screen: how much this row of the field shrinks a card, and the card's width as
  // it is turned in each frame (upright when it winds up, else as it lies in its cell).
  const face = el.firstElementChild as HTMLElement | null;
  const faceW = face?.offsetWidth || el.offsetWidth;
  const faceH = face?.offsetHeight || el.offsetHeight;
  const row = now.width / (el.offsetWidth || 1);
  const shownW = (windsUp ? (((angle + spin) % 180) + 180) % 180 === 0 : angle % 180 === 0) ? faceW : faceH;
  const cx = now.left + now.width / 2;
  const cy = now.top + now.height / 2;
  // "Above" is up the screen for both players: the field leans back, so up is away from
  // the field towards the viewer for the opponent's cards too.
  const above = (rise: number) => cy - rise * now.height;
  const hover = (depth: number, turn: number, z2: number, rise: number, size: number, x = cx, y = above(rise)) =>
    placeOnScreen(el, (px, py, s) => tf(px, py, depth, turn, s, z2), x, y, size * shownW * row);
  const rest = tf(0, 0, 0, 0, 1);
  const lift = hover(z, flat, spin, LIFT.rise, LIFT.scale);
  const at = plan.dropAt !== undefined ? lift : rest;
  let start = at;
  if (plan.enter === "grow") start = hover(z, flat, spin, LIFT.rise, LIFT.scale * 0.5);
  if (plan.enter === "fly" && prev && now.width) {
    if (windsUp) {
      // From where it was, already stood up and upright, at the size it was there.
      start = placeOnScreen(el, (px, py, s) => tf(px, py, z, flat, s, spin), prev.left + prev.width / 2, prev.top + prev.height / 2, prev.width);
    } else {
      start = placeOnScreen(el, (px, py, s) => tf(px, py, 0, 0, s), prev.left + prev.width / 2, prev.top + prev.height / 2, prev.width);
    }
  }
  const total = plan.dropAt !== undefined ? Math.max(plan.dropAt, shown) + DROP_MS : shown;
  const o = (t: number) => Math.min(1, Math.max(0, t / total));
  const visibleFrom = plan.enter === "fly" ? 1 : 0;
  const frames: Keyframe[] = [{ offset: 0, transform: start, opacity: visibleFrom }];
  if (plan.hold > 0) frames.push({ offset: o(plan.hold), transform: start, opacity: visibleFrom });
  frames.push({ offset: o(shown), transform: at, opacity: 1, easing: "cubic-bezier(.55,0,1,.45)" });
  if (plan.dropAt !== undefined) {
    const windMs = Math.min(w.ms, Math.max(0, plan.dropAt - shown));
    if (windMs > 0) {
      // Wind-up: rises higher and grows, turning from flat-to-screen to the field's tilt
      // (and from upright to its place's angle).
      const lies = (angle % 180 === 0 ? faceW : faceH) / shownW;
      const high = hover(z * (1 + w.rise / LIFT.rise), 0, 0, LIFT.rise + w.rise, (LIFT.scale + w.grow) * lies);
      frames.push({ offset: o(plan.dropAt - windMs), transform: lift, opacity: 1, easing: "cubic-bezier(.3,0,.3,1)" });
      frames.push({ offset: o(plan.dropAt), transform: high, opacity: 1, easing: "cubic-bezier(.55,0,1,.45)" });
    } else if (plan.dropAt > shown) {
      frames.push({ offset: o(plan.dropAt), transform: lift, opacity: 1, easing: "cubic-bezier(.55,0,1,.45)" });
    }
    frames.push({ offset: 1, transform: rest, opacity: 1 });
  }
  frames[0].easing = plan.enter === "fly" ? "cubic-bezier(.2,.7,.2,1)" : "linear";
  if (frames.length > 2 && plan.hold > 0) frames[1].easing = plan.enter === "fly" ? "cubic-bezier(.2,.7,.2,1)" : "ease-out";
  if (plan.glow) {
    const c = plan.glow;
    const lit = `brightness(1.55) drop-shadow(0 0 8px ${c}) drop-shadow(0 0 24px ${c})`;
    const flare = `brightness(2.2) drop-shadow(0 0 12px ${c}) drop-shadow(0 0 36px ${c})`;
    const off = `brightness(1) drop-shadow(0 0 0px transparent) drop-shadow(0 0 0px transparent)`;
    const shownAt = plan.hold > 0 ? 2 : 1;
    frames.forEach((f, i) => {
      f.filter = i === frames.length - 1 && plan.dropAt !== undefined ? off : i <= shownAt ? flare : lit;
    });
  }
  el.animate(frames, { duration: total, fill: "none" });
  return total;
}

/**
 * A summoned card's arrival (see LandPlan): hidden for `hold`, then it flies / fades / cuts in
 * at the fall point above its zone (bigger), waits, and drops into the zone.
 */
function landAnimation(el: HTMLElement, plan: LandPlan, prev: DOMRect | undefined, now: DOMRect) {
  const tilt = tiltOf(el);
  if (tilt) return landTilted(el, plan, prev, now, tilt);
  const lift = `translate(0, ${plan.dir * LIFT.rise * now.height}px) scale(${LIFT.scale})`;
  const at = plan.dropAt !== undefined ? lift : "translate(0, 0) scale(1)";
  let start = at;
  // Link: grows in from half size where it appears.
  if (plan.enter === "grow") start = `translate(0, ${plan.dir * LIFT.rise * now.height}px) scale(${LIFT.scale * 0.5})`;
  if (plan.enter === "fly" && prev && now.width) {
    const dx = prev.left + prev.width / 2 - (now.left + now.width / 2);
    const dy = prev.top + prev.height / 2 - (now.top + now.height / 2);
    start = `translate(${dx}px, ${dy}px) scale(${prev.width / now.width})`;
  }
  const enterMs = plan.enter === "fly" ? FLY_MS : plan.enter === "fade" || plan.enter === "grow" ? FADE_MS : 1;
  const shown = plan.hold + enterMs;
  const total = plan.dropAt !== undefined ? Math.max(plan.dropAt, shown) + DROP_MS : shown;
  const o = (t: number) => Math.min(1, Math.max(0, t / total));
  const visibleFrom = plan.enter === "fly" ? 1 : 0;
  const frames: Keyframe[] = [{ offset: 0, transform: start, opacity: visibleFrom, zIndex: 50 }];
  if (plan.hold > 0) frames.push({ offset: o(plan.hold), transform: start, opacity: visibleFrom, zIndex: 50 });
  frames.push({ offset: o(shown), transform: at, opacity: 1, zIndex: 50, easing: "cubic-bezier(.55,0,1,.45)" });
  if (plan.dropAt !== undefined) {
    // Wind-up: by how hard it will land, it rises a little higher and grows before dropping
    // (the drop still starts at dropAt, so it lands at the same moment, only harder).
    const w = WINDUP[plan.windup ?? 0];
    const windMs = Math.min(w.ms, Math.max(0, plan.dropAt - shown));
    if (windMs > 0) {
      const high = `translate(0, ${plan.dir * (LIFT.rise + w.rise) * now.height}px) scale(${LIFT.scale + w.grow})`;
      frames.push({ offset: o(plan.dropAt - windMs), transform: lift, opacity: 1, zIndex: 50, easing: "cubic-bezier(.3,0,.3,1)" });
      frames.push({ offset: o(plan.dropAt), transform: high, opacity: 1, zIndex: 50, easing: "cubic-bezier(.55,0,1,.45)" });
    } else if (plan.dropAt > shown) {
      frames.push({ offset: o(plan.dropAt), transform: lift, opacity: 1, zIndex: 50, easing: "cubic-bezier(.55,0,1,.45)" });
    }
    frames.push({ offset: 1, transform: "translate(0, 0) scale(1)", opacity: 1, zIndex: 50 });
  }
  // The flight eases out; the fall eases in (set per keyframe above).
  frames[0].easing = plan.enter === "fly" ? "cubic-bezier(.2,.7,.2,1)" : "linear";
  if (frames.length > 2 && plan.hold > 0) frames[1].easing = plan.enter === "fly" ? "cubic-bezier(.2,.7,.2,1)" : "ease-out";
  // Shining (Xyz, Ritual): part of the card's own animation, so the light stays on the card
  // through the wind-up and the drop, and is gone once it has landed.
  if (plan.glow) {
    const c = plan.glow;
    const lit = `brightness(1.55) drop-shadow(0 0 8px ${c}) drop-shadow(0 0 24px ${c})`;
    const flare = `brightness(2.2) drop-shadow(0 0 12px ${c}) drop-shadow(0 0 36px ${c})`;
    const off = `brightness(1) drop-shadow(0 0 0px transparent) drop-shadow(0 0 0px transparent)`;
    // The frame where it has fully appeared.
    const shownAt = plan.hold > 0 ? 2 : 1;
    frames.forEach((f, i) => {
      // Flares as it appears, settles into a glow until the drop, and fades as it lands.
      f.filter = i === frames.length - 1 && plan.dropAt !== undefined ? off : i <= shownAt ? flare : lit;
    });
  }
  el.animate(frames, { duration: total, fill: "none" });
  return total;
}

/**
 * The transform that shows `el` (now at `now` on screen) moved by (sdx, sdy) on screen and
 * `width` px wide: where a move starts from. On the tilted field both are found by
 * measuring, since a card's size on screen there depends on where it is in the field
 * (a plain scale would shrink or grow it twice, and it would jump as it set off).
 */
function flipFrom(el: HTMLElement, now: DOMRect, sdx: number, sdy: number, width: number): string {
  if (!tiltOf(el)) return `translate(${sdx}px, ${sdy}px) scale(${width / (now.width || 1)})`;
  return placeOnScreen(el, (x, y, s) => `translate(${x}px, ${y}px) scale(${s})`, now.left + now.width / 2 + sdx, now.top + now.height / 2 + sdy, width);
}

function useMoveAnimation(trackId: number | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(trackId);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || trackId === undefined) return;
    const running = el.getAnimations();
    if (running.length) {
      if (shown.current === trackId) {
        // Still moving. Has its place changed meanwhile (e.g. the hand re-centred as another
        // card came in)? Look where it is now, and where its place is without the animation.
        // Compared by layout: the rect would also change while its cell ripples or is
        // lifted, and restarting the flight then makes it judder.
        const layout = layoutOf(el);
        const dest = lastRects.get(trackId);
        if (!dest || lastLayout.get(trackId) === layout) return; // Same place: carry on.
        lastLayout.set(trackId, layout);
        // Only its own moves (transform) are redone. Effects that move it relative to its
        // place with `translate` (an attack's rush, a knock-back, a shuffle) carry on: they
        // follow the new place by themselves, and stopping one cuts an attack short.
        const moves = running.filter((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => k.transform !== undefined));
        // (Its new place is picked up once they are done: the next update glides it there.)
        if (!moves.length) return;
        const visual = el.getBoundingClientRect();
        moves.forEach((a) => a.cancel());
        const place = el.getBoundingClientRect();
        // A new place: glide there from where it was on screen right before this update (no
        // jump). The page has already moved it with its place, so that is its old place plus
        // how far off its place the animation still had it.
        lastRects.set(trackId, place);
        const sdx = visual.left - place.left + (dest.left - place.left) + (visual.width - place.width) / 2;
        const sdy = visual.top - place.top + (dest.top - place.top) + (visual.height - place.height) / 2;
        const glide = Math.min(520, 380 + Math.hypot(sdx, sdy) * 0.4);
        arrivals.set(trackId, performance.now() + glide);
        el.animate(
          [
            { transform: flipFrom(el, place, sdx, sdy, visual.width), zIndex: 50 },
            { transform: "translate(0, 0) scale(1)", zIndex: 50 },
          ],
          // Already moving: carries on at its pace (no fresh burst of speed), settles gently.
          { duration: glide, easing: "cubic-bezier(.3,.35,.25,1)" },
        );
        return;
      }
      // The element now shows another card: drop the old card's animation and start fresh.
      running.forEach((a) => a.cancel());
    }
    shown.current = trackId;
    tracked.set(trackId, el);
    const now = el.getBoundingClientRect();
    const prev = lastRects.get(trackId);
    lastRects.set(trackId, now);
    lastLayout.set(trackId, layoutOf(el));
    const vanished = motion.vanish.delete(trackId);
    if (vanished && prev) vanishRects.set(trackId, prev);
    const plan = motion.land.get(trackId);
    if (plan) {
      motion.land.delete(trackId);
      arrivals.set(trackId, performance.now() + landAnimation(el, plan, prev, now));
      return;
    }
    const appear = motion.appear.get(trackId);
    if (appear) {
      // Hidden while an effect plays, then shows up in place instead of flying in.
      motion.appear.delete(trackId);
      const [from, to, length] = APPEAR[appear.style];
      const total = appear.hold + length;
      el.animate([from, { ...from, offset: appear.hold / total }, to], { duration: total, easing: "cubic-bezier(.2,.8,.3,1)" });
      arrivals.set(trackId, performance.now() + total);
      return;
    }
    arrivals.set(trackId, performance.now());
    if (vanished) return;
    // Coming into a hand: from its pile if it wasn't drawn anywhere (e.g. from inside the
    // Deck), and only when its turn comes (several fly in one after another).
    const pileKey = motion.handFrom.get(trackId);
    motion.handFrom.delete(trackId);
    const startAt = motion.handAt.get(trackId);
    motion.handAt.delete(trackId);
    let from = prev;
    if (!from && pileKey) {
      const r = document.querySelector(`[data-pile="${pileKey}"]`)?.getBoundingClientRect();
      if (r) from = new DOMRect(r.left + r.width / 2 - now.width / 2, r.top + r.height / 2 - now.height / 2, now.width, now.height);
    }
    if (!from || !now.width) return;
    const sdx = from.left + from.width / 2 - (now.left + now.width / 2);
    const sdy = from.top + from.height / 2 - (now.top + now.height / 2);
    if (Math.abs(sdx) < 3 && Math.abs(sdy) < 3) return;
    const scale = from.width / now.width;
    const distance = Math.hypot(sdx, sdy);
    // Sliding along its row (a hand re-centring): slower and gentle. Anything else: a quick flight.
    const slide = Math.abs(sdy) < 3 && Math.abs(scale - 1) < 0.01 && Math.abs(sdx) < now.width * 3;
    const flight = slide ? 450 : Math.min(550, 220 + distance * 0.5);
    const delay = startAt !== undefined ? Math.max(0, startAt - performance.now()) : 0;
    arrivals.set(trackId, performance.now() + delay + flight);
    el.animate(
      [
        { transform: flipFrom(el, now, sdx, sdy, from.width), zIndex: 50 },
        { transform: "translate(0, 0) scale(1)", zIndex: 50 },
      ],
      // Waits where it was until its turn.
      { duration: flight, delay, fill: "backwards", easing: slide ? "cubic-bezier(.45,0,.25,1)" : "cubic-bezier(.2,.7,.2,1)" },
    );
  });
  return ref;
}

/* ---------- negation: only reds keep their colour ---------- */

const RED_KEEP_ID = "negate-redkeep";
/** Bump when the filter below changes. */
const RED_KEEP_VERSION = "4";

/**
 * Adds the "only reds keep their colour" SVG filter to the page once. It mixes a
 * black-and-white copy of the picture with the original seen through a mask of how much
 * redder than green and blue each pixel is: strong and dark reds stay, orange, brown,
 * magenta and skin tones turn grey. Raise the -5 / -2 to keep fewer colours. Black (and,
 * fading out, dark greys up to about 30% brightness) turns red: the "black" layer's
 * alpha is 1.2 x opacity - 4 x brightness (so empty, transparent pixels stay empty); lower the 1.2 to tint fewer darks.
 */
function ensureRedKeepFilter() {
  if (typeof document === "undefined") return;
  // Replaced when its definition changes (after an update without a full page reload).
  const old = document.getElementById(RED_KEEP_ID);
  if (old?.getAttribute("data-version") === RED_KEEP_VERSION) return;
  old?.closest("svg")?.remove();
  const div = document.createElement("div");
  div.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute;width:0;height:0" aria-hidden="true">
    <filter id="${RED_KEEP_ID}" data-version="${RED_KEEP_VERSION}" color-interpolation-filters="sRGB">
      <feColorMatrix in="SourceGraphic" type="saturate" values="0" result="gray" />
      <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0.55  0 0 0 0 0.1  0 0 0 0 0.1  -0.85 -2.86 -0.29 1.2 0" result="black" />
      <feComposite in="black" in2="gray" operator="over" result="base" />
      <feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  3 -5 -2 0 -0.2" result="red" />
      <feComposite in="red" in2="base" operator="over" />
    </filter>
  </svg>`;
  document.body.appendChild(div.firstElementChild!);
}

/** The negated look of a card picture. */
const NEGATED_FILTER = `url(#${RED_KEEP_ID})`;

/* ---------- negation: glitched red cross ---------- */

/**
 * A red X over the (black-and-white) card that glitches: slices of it jump sideways, with
 * red/cyan colour-split ghosts, and now and then the whole cross jolts. `intro`: appears
 * after a short delay (the pop-up shows the change).
 */
function Glitch({ width, height, intro }: { width: number; height: number; intro?: boolean }) {
  // The cross shows while the card is hovered (always in the pop-up, which can't be hovered).
  // A square X (45°) in the middle of the card.
  const side = Math.round(Math.min(width, height) * 0.78);
  const x0 = (width - side) / 2;
  const y0 = (height - side) / 2;
  const stroke = Math.max(3, Math.round(width * 0.12));
  const d = Math.max(3, Math.round(width * 0.1));
  const cross = (color: string, extra?: object) => (
    <Box
      component="svg"
      viewBox={`0 0 ${width} ${height}`}
      sx={{ position: "absolute", inset: 0, width, height, overflow: "visible", ...extra }}
    >
      <g stroke={color} strokeWidth={stroke} strokeLinecap="square">
        <line x1={x0} y1={y0} x2={x0 + side} y2={y0 + side} />
        <line x1={x0 + side} y1={y0} x2={x0} y2={y0 + side} />
      </g>
    </Box>
  );
  return (
    <Box
      sx={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        overflow: "hidden",
        borderRadius: "4px",
        zIndex: 1,
        opacity: intro ? 0 : 1,
        animation: intro ? "glitchIn .3s steps(3, end) .45s forwards" : undefined,
        "@keyframes glitchIn": { to: { opacity: 1 } },
        "@keyframes crossJolt": {
          "0%, 100%": { transform: "translate(0, 0)", opacity: 1 },
          "12%": { transform: `translate(${d}px, 0)`, opacity: 0.6 },
          "14%": { transform: "translate(0, 0)", opacity: 1 },
          "31%": { transform: `translate(${-d}px, 1px) skewX(10deg)` },
          "33%": { transform: "translate(0, 0)" },
          "47%": { transform: "translate(0, 0)", opacity: 1 },
          "48%": { transform: `translate(${d * 0.6}px, -1px)`, opacity: 0.3 },
          "50%": { transform: "translate(0, 0)", opacity: 1 },
          "62%": { transform: `translate(${d}px, 0)` },
          "64%": { transform: `translate(${-d}px, 1px)` },
          "66%": { transform: "translate(0, 0)" },
          "79%": { transform: "translate(0, 0) scaleX(1)" },
          "80%": { transform: `translate(${d * 1.2}px, 0) scaleX(1.15)` },
          "82%": { transform: "translate(0, 0) scaleX(1)" },
          "89%": { transform: `translate(${-d * 1.5}px, 0) skewX(-12deg)` },
          "91%": { transform: "translate(0, 0)" },
        },
        "@keyframes crossSliceA": {
          "0%, 100%": { clipPath: "inset(0 0 100% 0)", transform: "translateX(0)" },
          "10%": { clipPath: "inset(18% 0 66% 0)", transform: `translateX(${-d}px)` },
          "16%": { clipPath: "inset(52% 0 34% 0)", transform: `translateX(${d}px)` },
          "22%": { clipPath: "inset(0 0 100% 0)" },
          "60%": { clipPath: "inset(70% 0 14% 0)", transform: `translateX(${d * 1.5}px)` },
          "66%": { clipPath: "inset(30% 0 58% 0)", transform: `translateX(${-d}px)` },
          "72%": { clipPath: "inset(0 0 100% 0)" },
        },
        "@keyframes crossTear": {
          "0%, 100%": { clipPath: "none", transform: "translateX(0)" },
          "20%": { clipPath: "polygon(0 0, 100% 0, 100% 38%, 0 38%, 0 46%, 100% 46%, 100% 100%, 0 100%)" },
          "24%": { clipPath: "none" },
          "55%": { clipPath: "polygon(0 0, 100% 0, 100% 64%, 0 64%, 0 70%, 100% 70%, 100% 100%, 0 100%)", transform: `translateX(${d * 0.5}px)` },
          "59%": { clipPath: "none", transform: "translateX(0)" },
          "86%": { clipPath: "polygon(0 0, 100% 0, 100% 15%, 0 15%, 0 24%, 100% 24%, 100% 100%, 0 100%)" },
          "90%": { clipPath: "none" },
        },
        "@keyframes crossSliceB": {
          "0%, 100%": { clipPath: "inset(100% 0 0 0)", transform: "translateX(0)" },
          "34%": { clipPath: "inset(40% 0 46% 0)", transform: `translateX(${d}px)` },
          "40%": { clipPath: "inset(8% 0 80% 0)", transform: `translateX(${-d * 1.5}px)` },
          "46%": { clipPath: "inset(100% 0 0 0)" },
          "84%": { clipPath: "inset(62% 0 24% 0)", transform: `translateX(${-d}px)` },
          "90%": { clipPath: "inset(100% 0 0 0)" },
        },
      }}
    >
      {/* Half see-through, so the card shows through the cross. */}
      <Box sx={{ position: "absolute", inset: 0, opacity: 0.5, animation: "crossJolt 1.3s steps(1, end) infinite" }}>
        {/* Colour-split ghosts, offset, showing in the jumping slices. */}
        {cross("#00e5ff", { opacity: 0.85, mixBlendMode: "screen", animation: "crossSliceA 0.9s steps(1, end) infinite", left: -d / 2 })}
        {cross("#ff1744", { opacity: 0.9, mixBlendMode: "screen", animation: "crossSliceB 1.1s steps(1, end) infinite", left: d / 2 })}
        {/* The cross itself, torn by a few sliced bands too. */}
        {cross("#e53935", { filter: "drop-shadow(0 0 3px rgba(255,23,68,.8))", animation: "crossTear 1.6s steps(1, end) infinite" })}
      </Box>
    </Box>
  );
}

/* ---------- turning over ---------- */

/** How long a card takes to turn over (face-down <-> face-up), ms. */
const FLIP_MS = 420;

/**
 * Turns a card over when it goes face-down <-> face-up in place (a Set card activated or
 * flipped, a monster flipped face-down, a face-down monster flipped when attacked): it turns
 * edge-on still showing its old side, swaps sides, and turns back open. Returns the side and
 * code to draw right now, the element to turn, and whether it is turning.
 */
function useFlip(trackId: number | undefined, back: boolean, code: number, spin: number) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef({ id: trackId, back, code, spin });
  /** The old side, shown until the card is edge-on. */
  const [old, setOld] = useState<{ back: boolean; code: number } | null>(null);
  const [turning, setTurning] = useState(false);
  useLayoutEffect(() => {
    const prev = last.current;
    last.current = { id: trackId, back, code, spin };
    // Only the same card changing sides (not a new card in this spot).
    if (trackId === undefined || prev.id !== trackId || prev.back === back) return;
    setOld({ back: prev.back, code: prev.code });
    setTurning(true);
    // A card turned round (the opponent's, see `spin`) that comes the right way up as it
    // turns over (a card revealed in their hand) swaps that too while edge-on, so it only
    // turns over, without also spinning round.
    const a = `rotate(${prev.spin}deg)`;
    const b = `rotate(${spin}deg)`;
    const anim = ref.current?.animate(
      [
        // One continuous turn: edge-on at the halfway point (where the sides swap), then it
        // keeps turning the same way and opens from the other edge.
        { transform: `perspective(700px) rotateY(0deg) scale(1) ${a}`, easing: "ease-in" },
        { transform: `perspective(700px) rotateY(-90deg) scale(1.06) ${a}`, offset: 0.5 },
        { transform: `perspective(700px) rotateY(90deg) scale(1.06) ${b}`, offset: 0.5, easing: "ease-out" },
        { transform: `perspective(700px) rotateY(0deg) scale(1) ${b}` },
      ],
      { duration: FLIP_MS },
    );
    const half = setTimeout(() => setOld(null), FLIP_MS / 2);
    const done = setTimeout(() => setTurning(false), FLIP_MS);
    return () => {
      clearTimeout(half);
      clearTimeout(done);
      anim?.cancel();
      setOld(null);
      setTurning(false);
    };
  }, [trackId, back]); // eslint-disable-line react-hooks/exhaustive-deps
  // Turning over right now (this render already, before the effect starts the animation).
  const changing = turning || old !== null || (trackId !== undefined && last.current.id === trackId && last.current.back !== back);
  // Keep the newest code for the old side's face, if it was face-up and nothing better is known.
  if (!old) last.current.code = code;
  // (Not in the render that starts a turn: the effect still needs the old way round.)
  if (!old && !turning && last.current.back === back) last.current.spin = spin;
  return { ref, turning, changing, back: old ? old.back : back, code: old ? old.code || code : code };
}

/* ---------- card back ---------- */

function CardBack({ width, height }: { width: number; height: number }) {
  const { config } = useApp();
  const src = config?.cardBackUrl || `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/img/card-back.jpg`;
  return <img src={src} alt="Card back" width={width} height={height} style={{ display: "block", width, height, objectFit: "cover" }} draggable={false} />;
}

function CardImageInner({
  code,
  width,
  faceDown,
  sideways,
  flipped,
  selected,
  highlight,
  dim,
  negated,
  negateIntro,
  trackId,
  chainLinks,
  onClick,
  onHover,
  onLeave,
  title,
}: Props) {
  const { config, res } = useApp();
  const [broken, setBroken] = useState<number | null>(null);
  const ref = useMoveAnimation(trackId);
  // Turned 180° (the opponent's cards): drawn on the turning element, so it can change sides
  // with the card when it turns over (see useFlip); lying sideways is drawn around it.
  const spin = flipped ? 180 : 0;
  const flip = useFlip(trackId, faceDown || !code, code, spin);
  const height = cardHeight(width);
  const showBack = faceDown || !code;
  // The negated look's filter must be on the page before the card is drawn with it.
  if (negated) ensureRedKeepFilter();
  const name = code ? res?.cards.name(code) : "";
  const ring =
    highlight === "action"
      ? "0 0 0 2px #ffd54f, 0 0 10px 2px rgba(255,213,79,.75)"
      : highlight === "select"
        ? "0 0 0 2px #e6e6e6, 0 0 10px 2px rgba(230,230,230,.6)"
        : highlight === "target"
          ? "0 0 0 2px #ff6b6b, 0 0 10px 2px rgba(255,107,107,.6)"
          : highlight === "linked"
            ? "0 0 0 2px #ffffff, 0 0 14px 4px rgba(255,255,255,.8)"
            : "none";
  const outerW = sideways ? height : width;
  const outerH = sideways ? width : height;
  const angle = (sideways ? 90 : 0) + (flipped ? 180 : 0);
  return (
    <Box
      ref={ref}
      data-card-id={trackId}
      data-angle={angle}
      title={title ?? (showBack ? undefined : name)}
      onClick={onClick}
      onMouseEnter={() => onHover?.(code)}
      onMouseLeave={onLeave}
      sx={{
        width: outerW,
        height: outerH,
        position: "relative",
        cursor: onClick ? "pointer" : "default",
        flex: "0 0 auto",
        opacity: dim ? 0.45 : 1,
        transition: "opacity .15s ease",
        // A negated card's glitched cross only shows on hover.
        "& .negate-x": { opacity: 0, transition: "opacity .12s ease" },
        // On the tilted field: lets the Chain Link badge stand up (see UPRIGHT). A see-through
        // card would be flattened (badge and all), so there its parts are dimmed instead.
        "[data-tilt] &": { transformStyle: "preserve-3d", opacity: 1 },
        ...(dim ? { "[data-tilt] & > *": { opacity: 0.45 } } : {}),
        "&:hover .negate-x": { opacity: 1 },
      }}
    >
      <Box
        data-face
        sx={{
          position: "absolute",
          left: "50%",
          top: "50%",
          width,
          height,
          transform: `translate(-50%, -50%) rotate(${angle - spin}deg)`,
          borderRadius: "4px",
          boxShadow: selected ? "0 0 0 3px #f5c518, 0 0 12px 3px rgba(245,197,24,.8)" : ring,
          overflow: "hidden",
          // Clear while turning over, so the narrowing card shows the field behind it.
          bgcolor: flip.turning ? "transparent" : "#111111",
          // Negated: black and white except the reds (and the glitched red cross on hover, see Glitch).
          filter: negated && !negateIntro ? NEGATED_FILTER : "none",
          // Turning over and changing position together: one motion, same length and pace.
          transition: flip.changing ? `transform ${FLIP_MS}ms ease-in-out, filter .3s ease` : "transform .25s ease, filter .3s ease",
          // Pop-up: in colour first, then it turns grey as the glitch starts.
          ...(negated && negateIntro
            ? { animation: "negateIn .45s steps(1, end) .3s forwards", "@keyframes negateIn": { to: { filter: NEGATED_FILTER } } }
            : {}),
        }}
      >
        <Box ref={flip.ref} sx={{ width, height, transform: `rotate(${spin}deg)`, transition: flip.changing ? "none" : "transform .25s ease" }}>
        {flip.back ? (
          <CardBack width={width} height={height} />
        ) : broken === flip.code || !config ? (
          <Box
            sx={{
              width,
              height,
              boxSizing: "border-box",
              p: 0.5,
              fontSize: Math.max(9, width / 8),
              lineHeight: 1.15,
              color: "#ddd",
              bgcolor: "#333333",
              border: "1px solid #444",
              borderRadius: "4px",
              overflow: "hidden",
              wordBreak: "break-word",
            }}
          >
            {name}
          </Box>
        ) : (
          <img
            src={cardImage(config, flip.code)}
            alt={name}
            width={width}
            height={height}
            loading="lazy"
            draggable={false}
            onError={() => setBroken(flip.code)}
            style={{ display: "block", width, height, objectFit: "cover" }}
          />
        )}
        </Box>
      </Box>
      {negated && !showBack && (
        <Box
          sx={{
            position: "absolute",
            left: "50%",
            top: "50%",
            width,
            height,
            transform: `translate(-50%, -50%) rotate(${angle}deg)`,
            pointerEvents: "none",
          }}
        >
          {/* A red border just inside the card's edge. The target / equip / action highlights
              are drawn outside the edge, so both show at once. Not under the card's black-and-
              white filter, so it stays red. */}
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              borderRadius: "4px",
              boxShadow: "inset 0 0 0 1px #e53935, inset 0 0 5px rgba(229,57,53,.5)",
              zIndex: 2,
            }}
          />
          <Box className={negateIntro ? undefined : "negate-x"} sx={{ position: "absolute", inset: 0 }}>
            <Glitch width={width} height={height} intro={negateIntro} />
          </Box>
        </Box>
      )}
      {chainLinks && chainLinks.length > 0 && (
        <Box
          sx={{
            position: "absolute",
            top: -10,
            left: "50%",
            transform: "translateX(-50%)",
            "[data-tilt] &": { transform: `translateX(-50%) ${UPRIGHT}` },
            display: "flex",
            gap: "2px",
            zIndex: 5,
            pointerEvents: "none",
          }}
        >
          {chainLinks.map((n) => (
            <Box
              key={n}
              title={`Chain Link ${n}`}
              sx={{
                height: 22,
                minWidth: 22,
                px: 0.6,
                borderRadius: "11px",
                bgcolor: "#f5c518",
                color: "#1b1300",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "1px",
                boxShadow: "0 0 0 2px #222222, 0 0 8px rgba(245,197,24,.8)",
                animation: "chainPop .3s ease",
                "@keyframes chainPop": { from: { transform: "scale(0)" }, to: { transform: "scale(1)" } },
              }}
            >
              <LinkIcon sx={{ fontSize: 14, transform: "rotate(-45deg)" }} />
              <Box component="span" sx={{ fontSize: 11.5, fontWeight: 800, lineHeight: 1 }}>
                {n}
              </Box>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

export const CardImage = memo(CardImageInner);

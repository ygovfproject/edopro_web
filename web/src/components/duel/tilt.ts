// The duel field is drawn as a plane tilted away from the viewer: one 3D transform on the
// field grid, so the cells and the cards on them tilt together (hands and effects stay
// flat). These helpers size the tilt and convert screen-space moves into the plane.

/** Width of the field's far (top) edge relative to its near (bottom) edge on screen. */
export const TILT_RATIO = 13 / 20;
/** Height of the tilted field on screen relative to the flat field. */
export const TILT_HEIGHT = 0.67;
/**
 * How far the field leans back (degrees). With the near edge at full width (see
 * planeGeometry) the drawn height is H * cos(t) * (1 + r) / 2, so the angle follows from
 * TILT_HEIGHT and TILT_RATIO (about 35.7 degrees).
 */
export const TILT_DEG = (Math.acos((2 * TILT_HEIGHT) / (1 + TILT_RATIO)) * 180) / Math.PI;

/**
 * Appended to a badge's transform on the field (ATK/DEF, Chain Link, Pendulum Scale, pile
 * count): stands it up to face the screen, and lifts it off the plane so it stays in front
 * of its card. (Every element between the field and the badge must keep preserve-3d.)
 */
export const UPRIGHT = `translateZ(8px) rotateX(${-TILT_DEG}deg)`;

/**
 * Perspective, scale and layout margins for a field of `height` px tilted by TILT_DEG so its
 * top edge is TILT_RATIO of its bottom edge, and its bottom edge keeps its untilted width.
 * The margins (negative) shrink the layout box to what is drawn.
 */
export function planeGeometry(height: number) {
  const r = TILT_RATIO;
  const t = (TILT_DEG * Math.PI) / 180;
  // Near edge drawn at its full width: k * p / (p - a) = 1, with (p - a) / (p + a) = r.
  const scale = (2 * r) / (1 + r);
  const a = scale * (height / 2) * Math.sin(t); // how far each edge moves in depth
  const perspective = (a * (1 + r)) / (1 - r);
  const half = scale * (height / 2) * Math.cos(t);
  const top = (half * perspective) / (perspective + a); // drawn above the centre
  const bottom = (half * perspective) / (perspective - a); // drawn below it
  return {
    perspective,
    scale,
    marginTop: -(height / 2 - top),
    marginBottom: -(height / 2 - bottom),
  };
}

/** The field's tilt (degrees) if `el` is on it, else 0. */
export function tiltOf(el: Element): number {
  const plane = el.closest<HTMLElement>("[data-tilt]");
  return plane ? Number(plane.dataset.tilt) || 0 : 0;
}

/**
 * The translate (in `el`'s own layout space) that moves `el`'s centre by (dx, dy) on screen.
 * Off the field that is just (dx, dy); on the tilted field it is found by measuring how the
 * element actually moves (a few Newton steps, since perspective isn't linear).
 */
export function screenToLocal(el: HTMLElement, dx: number, dy: number): [number, number] {
  if (!el.closest("[data-tilt]")) return [dx, dy];
  const saved = el.style.translate;
  const centre = (x: number, y: number): [number, number] => {
    el.style.translate = `${x}px ${y}px`;
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  const [cx, cy] = centre(0, 0);
  const tx = cx + dx;
  const ty = cy + dy;
  let x = dx;
  let y = dy;
  for (let i = 0; i < 4; i++) {
    const [px, py] = centre(x, y);
    const ex = tx - px;
    const ey = ty - py;
    if (Math.hypot(ex, ey) < 0.5) break;
    const step = 24;
    const [ax, ay] = centre(x + step, y);
    const [bx, by] = centre(x, y + step);
    const j11 = (ax - px) / step;
    const j21 = (ay - py) / step;
    const j12 = (bx - px) / step;
    const j22 = (by - py) / step;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-6) break;
    x += (ex * j22 - j12 * ey) / det;
    y += (j11 * ey - ex * j21) / det;
  }
  el.style.translate = saved;
  return [x, y];
}

/** Centre of `el` on screen and its width, with `transform` set inline for the measurement. */
function probe(el: HTMLElement, transform: string): [number, number, number] {
  el.style.transform = transform;
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2, r.width];
}

/**
 * Places `el` on screen through its own transform: finds the x/y of `tf(x, y, s)` that puts
 * its centre at (cx, cy) on screen, and the scale `s` that makes it `width` px wide there
 * (`tf` is the rest of the transform: depth, turns, which are kept as given). Measured, not
 * computed, since the field's perspective isn't linear. Returns the transform.
 * `el` must have no running animations (they would be measured too).
 */
export function placeOnScreen(el: HTMLElement, tf: (x: number, y: number, s: number) => string, cx: number, cy: number, width?: number): string {
  const saved = el.style.transform;
  let s = 1;
  let x = 0;
  let y = 0;
  const solve = () => {
    for (let i = 0; i < 5; i++) {
      const [px, py] = probe(el, tf(x, y, s));
      const ex = cx - px;
      const ey = cy - py;
      if (Math.hypot(ex, ey) < 0.5) break;
      const step = 24;
      const [ax, ay] = probe(el, tf(x + step, y, s));
      const [bx, by] = probe(el, tf(x, y + step, s));
      const j11 = (ax - px) / step;
      const j21 = (ay - py) / step;
      const j12 = (bx - px) / step;
      const j22 = (by - py) / step;
      const det = j11 * j22 - j12 * j21;
      if (Math.abs(det) < 1e-6) break;
      x += (ex * j22 - j12 * ey) / det;
      y += (j11 * ey - ex * j21) / det;
    }
  };
  solve();
  if (width) {
    // The scale works about the element's centre, so the centre stays put: one more pass
    // only corrects what perspective makes of the new size.
    const w = probe(el, tf(x, y, s))[2];
    if (w > 0) {
      s = width / w;
      solve();
    }
  }
  el.style.transform = saved;
  return tf(x, y, s);
}

/** Where the tilted field is drawn, to draw an effect in its plane (see FieldPlane in FxOverlay). */
export interface PlaneFrame {
  /** The perspective box around the field, on screen (it isn't transformed itself). */
  left: number;
  top: number;
  width: number;
  height: number;
  perspective: string;
  origin: string;
  /** The field grid's layout box inside it, and its 3D transform. */
  gridLeft: number;
  gridTop: number;
  gridWidth: number;
  gridHeight: number;
  transform: string;
}

/** The tilted field's frame, or null when there is no tilted field. */
export function planeFrame(): PlaneFrame | null {
  const grid = document.querySelector<HTMLElement>("[data-tilt]");
  const wrap = grid?.parentElement;
  if (!grid || !wrap) return null;
  const r = wrap.getBoundingClientRect();
  const ws = getComputedStyle(wrap);
  return {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    perspective: ws.perspective,
    origin: ws.perspectiveOrigin,
    // The box's perspective usually makes it the grid's offset parent; if not, both are
    // laid out against the same one.
    gridLeft: grid.offsetParent === wrap ? grid.offsetLeft : grid.offsetLeft - wrap.offsetLeft,
    gridTop: grid.offsetParent === wrap ? grid.offsetTop : grid.offsetTop - wrap.offsetTop,
    gridWidth: grid.offsetWidth,
    gridHeight: grid.offsetHeight,
    transform: getComputedStyle(grid).transform,
  };
}

/**
 * The point of the tilted field's plane (in the grid's own layout px) that is drawn at
 * (sx, sy) on screen, found by moving a probe over the field. Null without a tilted field.
 */
export function toPlane(sx: number, sy: number): [number, number] | null {
  const grid = document.querySelector<HTMLElement>("[data-tilt]");
  if (!grid) return null;
  const probeEl = document.createElement("div");
  probeEl.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;visibility:hidden";
  grid.appendChild(probeEl);
  const at = (x: number, y: number): [number, number] => {
    probeEl.style.left = `${x}px`;
    probeEl.style.top = `${y}px`;
    const r = probeEl.getBoundingClientRect();
    return [r.left, r.top];
  };
  let x = grid.offsetWidth / 2;
  let y = grid.offsetHeight / 2;
  for (let i = 0; i < 6; i++) {
    const [px, py] = at(x, y);
    const ex = sx - px;
    const ey = sy - py;
    if (Math.hypot(ex, ey) < 0.3) break;
    const step = 20;
    const [ax, ay] = at(x + step, y);
    const [bx, by] = at(x, y + step);
    const j11 = (ax - px) / step;
    const j21 = (ay - py) / step;
    const j12 = (bx - px) / step;
    const j22 = (by - py) / step;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-6) break;
    x += (ex * j22 - j12 * ey) / det;
    y += (j11 * ey - ex * j21) / det;
  }
  probeEl.remove();
  return [x, y];
}

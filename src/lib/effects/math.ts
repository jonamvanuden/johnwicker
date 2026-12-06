/**
 * Frame-based, deterministic animation math shared by the browser preview
 * and the final renderer. Nothing here reads wall-clock time: the same frame
 * number always produces the same output.
 */

export type Easing = "linear" | "easeIn" | "easeOut" | "easeInOut" | "outBack";

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

export function ease(t: number, easing: Easing = "easeInOut"): number {
  const x = clamp01(t);
  switch (easing) {
    case "linear":
      return x;
    case "easeIn":
      return x * x * x;
    case "easeOut":
      return 1 - (1 - x) ** 3;
    case "easeInOut":
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
    case "outBack": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
    }
  }
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Progress 0..1 of a window [start, start+duration) at `frame`. */
export function progress(frame: number, start: number, duration: number): number {
  if (duration <= 0) return frame >= start ? 1 : 0;
  return clamp01((frame - start) / duration);
}

/** Deterministic pseudo-random in [0,1) from integer inputs. */
export function hashRandom(...n: number[]): number {
  let h = 2166136261;
  for (const v of n) {
    h ^= Math.floor(v) & 0xffffffff;
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export interface Transform {
  scale: number;
  /** Translation as a fraction of the frame width/height. */
  x: number;
  y: number;
  rotate: number;
  blur: number;
  originX: number;
  originY: number;
}

export const IDENTITY: Transform = { scale: 1, x: 0, y: 0, rotate: 0, blur: 0, originX: 0.5, originY: 0.5 };

type Params = Record<string, unknown>;
const num = (p: Params, k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);
const str = <T extends string>(p: Params, k: string, d: T) => (typeof p[k] === "string" ? (p[k] as T) : d);

/** Camera transform for one effect at a frame local to the effect window. */
export function cameraTransform(type: string, params: Params, frame: number, duration: number): Partial<Transform> {
  const t = progress(frame, 0, duration);
  switch (type) {
    case "slow_zoom_in":
    case "slow_zoom_out":
    case "fast_zoom_in": {
      const e = ease(t, str(params, "easing", type === "fast_zoom_in" ? "easeOut" : "easeInOut"));
      const from = num(params, "from", type === "slow_zoom_out" ? 1.12 : 1);
      const to = num(params, "to", type === "slow_zoom_out" ? 1 : type === "fast_zoom_in" ? 1.2 : 1.12);
      return { scale: lerp(from, to, e), originX: num(params, "originX", 0.5), originY: num(params, "originY", 0.5) };
    }
    case "pan_left":
    case "pan_right":
    case "pan_up":
    case "pan_down": {
      const e = ease(t, str(params, "easing", "easeInOut"));
      const d = num(params, "distance", 0.08);
      const scale = Math.max(num(params, "scale", 1.15), 1 + d * 2 + 0.01); // never reveal edges
      const offset = lerp(d / 2, -d / 2, e);
      if (type === "pan_left") return { scale, x: offset };
      if (type === "pan_right") return { scale, x: -offset };
      if (type === "pan_up") return { scale, y: offset };
      return { scale, y: -offset };
    }
    case "depth_parallax": {
      const e = ease(t, "easeInOut");
      const depth = num(params, "depth", 0.06);
      const scale = num(params, "scale", 1.12);
      return { scale: lerp(scale, scale + depth, e), x: lerp(-depth / 3, depth / 3, e), y: lerp(depth / 6, -depth / 6, e) };
    }
    case "camera_shake": {
      const amp = num(params, "amplitude", 6) / 1000;
      const freq = num(params, "frequency", 6);
      const seed = num(params, "seed", 7);
      const decay = 1 - t;
      const step = Math.floor(frame * (freq / 6));
      return { x: (hashRandom(seed, step, 1) - 0.5) * 2 * amp * decay, y: (hashRandom(seed, step, 2) - 0.5) * 2 * amp * decay, rotate: (hashRandom(seed, step, 3) - 0.5) * amp * 40 * decay, scale: 1 + amp * 2 };
    }
    case "focus_reveal": {
      const dur = num(params, "durationFrames", 24);
      const p = ease(progress(frame, 0, dur), "easeOut");
      return { blur: lerp(num(params, "fromBlur", 14), 0, p), scale: lerp(1.04, 1, p) };
    }
    default:
      return {};
  }
}

/** Composes partial transforms (scales multiply, offsets add, blur max). */
export function composeTransforms(parts: Partial<Transform>[]): Transform {
  const out = { ...IDENTITY };
  for (const p of parts) {
    if (p.scale !== undefined) out.scale *= p.scale;
    if (p.x !== undefined) out.x += p.x;
    if (p.y !== undefined) out.y += p.y;
    if (p.rotate !== undefined) out.rotate += p.rotate;
    if (p.blur !== undefined) out.blur = Math.max(out.blur, p.blur);
    if (p.originX !== undefined) out.originX = p.originX;
    if (p.originY !== undefined) out.originY = p.originY;
  }
  return out;
}

export function transformCss(t: Transform, width: number, height: number): string {
  return `translate(${(t.x * width).toFixed(2)}px, ${(t.y * height).toFixed(2)}px) scale(${t.scale.toFixed(5)}) rotate(${t.rotate.toFixed(3)}deg)`;
}

export interface TransitionState {
  /** Opacity of the incoming scene content. */
  opacity: number;
  /** Solid colour drawn under the incoming content (fade through black). */
  underlay?: { color: string; opacity: number };
  /** Solid colour drawn over the incoming content (flash). */
  overlay?: { color: string; opacity: number };
  clipPath?: string;
  blur?: number;
  x?: number;
  hueRotate?: number;
}

/** State of the incoming scene at `frame` (relative to scene start). */
export function transitionState(type: string, params: Params, frame: number, duration: number): TransitionState {
  if (duration <= 0 || frame >= duration) return { opacity: 1 };
  const t = progress(frame, 0, duration);
  switch (type) {
    case "crossfade":
      return { opacity: ease(t, "easeInOut") };
    case "fade_to_black":
      return t < 0.5 ? { opacity: 0, underlay: { color: "#000", opacity: ease(t * 2, "easeIn") } } : { opacity: ease((t - 0.5) * 2, "easeOut"), underlay: { color: "#000", opacity: 1 } };
    case "fade_from_black":
      return { opacity: ease(t, "easeOut"), underlay: { color: "#000", opacity: 1 } };
    case "directional_wipe": {
      const p = ease(t, "easeInOut") * 100;
      const dir = str(params, "direction", "left");
      const clip = dir === "left" ? `inset(0 0 0 ${100 - p}%)` : dir === "right" ? `inset(0 ${100 - p}% 0 0)` : dir === "up" ? `inset(${100 - p}% 0 0 0)` : `inset(0 0 ${100 - p}% 0)`;
      return { opacity: 1, clipPath: clip };
    }
    case "flash_cut":
      return { opacity: 1, overlay: { color: "#fff", opacity: num(params, "peakOpacity", 0.6) * (1 - ease(t, "easeOut")) } };
    case "blur_transition":
      return { opacity: ease(Math.min(1, t * 1.6), "easeOut"), blur: num(params, "maxBlur", 18) * (1 - ease(t, "easeOut")) };
    case "glitch_cut": {
      const seed = num(params, "seed", 3);
      const r = hashRandom(seed, frame);
      return { opacity: r > 0.25 || t > 0.6 ? 1 : 0.3, x: (hashRandom(seed, frame, 9) - 0.5) * 0.04 * (1 - t), hueRotate: (r - 0.5) * 90 * (1 - t) };
    }
    default:
      return { opacity: 1 };
  }
}

/** Per-word reveal progress for staggered typography. */
export function staggeredProgress(frame: number, count: number, stagger: number, duration: number): number[] {
  return Array.from({ length: count }, (_, i) => progress(frame, i * stagger, duration));
}

/** Counter value at a frame, eased, rounded to `decimals`. */
export function counterValue(from: number, to: number, frame: number, duration: number, decimals = 0): number {
  const v = lerp(from, to, ease(progress(frame, 0, duration), "easeOut"));
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

export function formatNumber(v: number, decimals: number): string {
  return v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** CSS filter string for the colour-grading style of image effects. */
export function gradeFilter(params: Params): string {
  return `brightness(${num(params, "brightness", 1)}) contrast(${num(params, "contrast", 1)}) saturate(${num(params, "saturate", 1)}) sepia(${num(params, "sepia", 0)}) hue-rotate(${num(params, "hueRotate", 0)}deg)`;
}

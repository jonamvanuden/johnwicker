import { z } from "zod";

/**
 * The animation registry. The director may only reference effects listed
 * here, and the renderer only executes registered, validated effects.
 * This file is pure data so it can be shared by the server, the worker,
 * the browser preview and the Remotion renderer.
 */

export type EffectCategory = "camera" | "transition" | "typography" | "graphic" | "image" | "layout";
export type LayerType = "image" | "video" | "text" | "graphic" | "scene";
export type Intensity = "subtle" | "medium" | "strong";

export interface EffectDefinition<P extends z.ZodTypeAny = z.ZodTypeAny> {
  id: string;
  category: EffectCategory;
  label: string;
  description: string;
  params: P;
  layerTypes: LayerType[];
  defaultDurationFrames: number;
  intensity: Intensity;
  /** Effect ids that must not be combined with this one on the same layer/scene. */
  incompatibleWith: string[];
  /** Name of the Remotion component that previews this effect in the catalog. */
  previewComponent: string;
}

const zoomParams = z.object({
  from: z.number().min(0.5).max(3).default(1),
  to: z.number().min(0.5).max(3).default(1.12),
  originX: z.number().min(0).max(1).default(0.5),
  originY: z.number().min(0).max(1).default(0.5),
  easing: z.enum(["linear", "easeIn", "easeOut", "easeInOut"]).default("easeInOut"),
});
const panParams = z.object({
  distance: z.number().min(0).max(0.3).default(0.08),
  scale: z.number().min(1).max(1.6).default(1.15),
  easing: z.enum(["linear", "easeIn", "easeOut", "easeInOut"]).default("easeInOut"),
});
const empty = z.object({}).default({});
const transitionParams = z.object({
  direction: z.enum(["left", "right", "up", "down"]).default("left"),
});
const textParams = z.object({
  staggerFrames: z.number().int().min(0).max(30).default(3),
  durationFrames: z.number().int().min(1).max(90).default(15),
});

function def<P extends z.ZodTypeAny>(d: EffectDefinition<P>): EffectDefinition<P> {
  return d;
}

const CAMERA: EffectDefinition[] = [
  def({ id: "slow_zoom_in", category: "camera", label: "Slow zoom in", description: "Gentle push towards the subject.", params: zoomParams, layerTypes: ["image", "video"], defaultDurationFrames: 150, intensity: "subtle", incompatibleWith: ["slow_zoom_out", "fast_zoom_in", "pan_left", "pan_right", "pan_up", "pan_down", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "slow_zoom_out", category: "camera", label: "Slow zoom out", description: "Gentle pull away, revealing context.", params: zoomParams.extend({ from: z.number().min(0.5).max(3).default(1.12), to: z.number().min(0.5).max(3).default(1) }), layerTypes: ["image", "video"], defaultDurationFrames: 150, intensity: "subtle", incompatibleWith: ["slow_zoom_in", "fast_zoom_in", "pan_left", "pan_right", "pan_up", "pan_down", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "fast_zoom_in", category: "camera", label: "Fast zoom in", description: "Punch-in for emphasis.", params: zoomParams.extend({ to: z.number().min(0.5).max(3).default(1.2), easing: z.enum(["linear", "easeIn", "easeOut", "easeInOut"]).default("easeOut") }), layerTypes: ["image", "video"], defaultDurationFrames: 20, intensity: "strong", incompatibleWith: ["slow_zoom_in", "slow_zoom_out", "pan_left", "pan_right", "pan_up", "pan_down", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "pan_left", category: "camera", label: "Pan left", description: "Horizontal drift to the left.", params: panParams, layerTypes: ["image", "video"], defaultDurationFrames: 150, intensity: "subtle", incompatibleWith: ["pan_right", "pan_up", "pan_down", "slow_zoom_in", "slow_zoom_out", "fast_zoom_in", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "pan_right", category: "camera", label: "Pan right", description: "Horizontal drift to the right.", params: panParams, layerTypes: ["image", "video"], defaultDurationFrames: 150, intensity: "subtle", incompatibleWith: ["pan_left", "pan_up", "pan_down", "slow_zoom_in", "slow_zoom_out", "fast_zoom_in", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "pan_up", category: "camera", label: "Pan up", description: "Vertical tilt upward.", params: panParams, layerTypes: ["image", "video"], defaultDurationFrames: 150, intensity: "subtle", incompatibleWith: ["pan_left", "pan_right", "pan_down", "slow_zoom_in", "slow_zoom_out", "fast_zoom_in", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "pan_down", category: "camera", label: "Pan down", description: "Vertical tilt downward.", params: panParams, layerTypes: ["image", "video"], defaultDurationFrames: 150, intensity: "subtle", incompatibleWith: ["pan_left", "pan_right", "pan_up", "slow_zoom_in", "slow_zoom_out", "fast_zoom_in", "static_hold", "depth_parallax"], previewComponent: "CameraPreview" }),
  def({ id: "camera_shake", category: "camera", label: "Camera shake", description: "Short deterministic shake for impact moments.", params: z.object({ amplitude: z.number().min(0).max(20).default(6), frequency: z.number().min(0.5).max(12).default(6), seed: z.number().int().default(7) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 15, intensity: "strong", incompatibleWith: ["static_hold"], previewComponent: "CameraPreview" }),
  def({ id: "depth_parallax", category: "camera", label: "Depth parallax", description: "Pseudo-3D drift: zoom combined with counter-pan.", params: z.object({ depth: z.number().min(0).max(0.2).default(0.06), scale: z.number().min(1).max(1.5).default(1.12) }), layerTypes: ["image"], defaultDurationFrames: 150, intensity: "medium", incompatibleWith: ["slow_zoom_in", "slow_zoom_out", "fast_zoom_in", "pan_left", "pan_right", "pan_up", "pan_down", "static_hold"], previewComponent: "CameraPreview" }),
  def({ id: "focus_reveal", category: "camera", label: "Focus reveal", description: "Starts blurred and racks into focus.", params: z.object({ fromBlur: z.number().min(0).max(30).default(14), durationFrames: z.number().int().min(1).max(120).default(24) }), layerTypes: ["image", "video"], defaultDurationFrames: 24, intensity: "medium", incompatibleWith: ["gaussian_blur"], previewComponent: "CameraPreview" }),
  def({ id: "static_hold", category: "camera", label: "Static hold", description: "No camera movement.", params: empty, layerTypes: ["image", "video"], defaultDurationFrames: 90, intensity: "subtle", incompatibleWith: ["slow_zoom_in", "slow_zoom_out", "fast_zoom_in", "pan_left", "pan_right", "pan_up", "pan_down", "camera_shake", "depth_parallax"], previewComponent: "CameraPreview" }),
];

const TRANSITIONS: EffectDefinition[] = [
  def({ id: "hard_cut", category: "transition", label: "Hard cut", description: "Instant cut.", params: empty, layerTypes: ["scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "crossfade", category: "transition", label: "Crossfade", description: "Dissolve from the previous scene.", params: empty, layerTypes: ["scene"], defaultDurationFrames: 10, intensity: "subtle", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "fade_to_black", category: "transition", label: "Fade to black", description: "Previous scene fades out to black.", params: empty, layerTypes: ["scene"], defaultDurationFrames: 12, intensity: "medium", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "fade_from_black", category: "transition", label: "Fade from black", description: "Scene fades in from black.", params: empty, layerTypes: ["scene"], defaultDurationFrames: 12, intensity: "medium", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "directional_wipe", category: "transition", label: "Directional wipe", description: "Scene wipes in from one side.", params: transitionParams, layerTypes: ["scene"], defaultDurationFrames: 12, intensity: "medium", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "flash_cut", category: "transition", label: "Flash cut", description: "Brief white flash. Use rarely.", params: z.object({ peakOpacity: z.number().min(0).max(0.8).default(0.6) }), layerTypes: ["scene"], defaultDurationFrames: 6, intensity: "strong", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "blur_transition", category: "transition", label: "Blur transition", description: "Scene resolves from blur.", params: z.object({ maxBlur: z.number().min(0).max(40).default(18) }), layerTypes: ["scene"], defaultDurationFrames: 12, intensity: "medium", incompatibleWith: [], previewComponent: "TransitionPreview" }),
  def({ id: "glitch_cut", category: "transition", label: "Glitch cut", description: "Short RGB-split glitch.", params: z.object({ seed: z.number().int().default(3) }), layerTypes: ["scene"], defaultDurationFrames: 8, intensity: "strong", incompatibleWith: [], previewComponent: "TransitionPreview" }),
];

const TYPOGRAPHY: EffectDefinition[] = [
  ...["word_reveal", "letter_reveal", "typewriter", "fade_in", "slide_in", "scale_in", "dramatic_text", "highlighted_word", "kinetic_typography"].map((id) =>
    def({
      id,
      category: "typography",
      label: id.replace(/_/g, " "),
      description: `Text animation: ${id.replace(/_/g, " ")}.`,
      params: textParams,
      layerTypes: ["text"],
      defaultDurationFrames: 20,
      intensity: id === "dramatic_text" || id === "kinetic_typography" ? "strong" : "subtle",
      incompatibleWith: [],
      previewComponent: "TextPreview",
    }),
  ),
  def({ id: "chapter_title", category: "typography", label: "Chapter title", description: "Full-screen chapter card.", params: z.object({ number: z.number().int().min(0).optional() }).default({}), layerTypes: ["text"], defaultDurationFrames: 60, intensity: "medium", incompatibleWith: [], previewComponent: "TextPreview" }),
  def({ id: "lower_third", category: "typography", label: "Lower third", description: "Caption band in the lower third.", params: z.object({ subtitle: z.string().max(120).optional() }).default({}), layerTypes: ["text"], defaultDurationFrames: 20, intensity: "subtle", incompatibleWith: [], previewComponent: "TextPreview" }),
  def({ id: "subtitle_emphasis", category: "typography", label: "Subtitle emphasis", description: "Subtitle line with emphasised words.", params: empty, layerTypes: ["text"], defaultDurationFrames: 10, intensity: "subtle", incompatibleWith: [], previewComponent: "TextPreview" }),
];

const dataPoint = z.object({ label: z.string().max(40), value: z.number() });

const GRAPHICS: EffectDefinition[] = [
  def({ id: "animated_counter", category: "graphic", label: "Animated counter", description: "Number counts up to a value.", params: z.object({ from: z.number().default(0), to: z.number(), decimals: z.number().int().min(0).max(4).default(0), prefix: z.string().max(8).default(""), suffix: z.string().max(12).default(""), label: z.string().max(80).default("") }), layerTypes: ["graphic"], defaultDurationFrames: 45, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "line_chart_reveal", category: "graphic", label: "Line chart reveal", description: "Line chart drawn left to right.", params: z.object({ title: z.string().max(80).default(""), points: z.array(dataPoint).min(2).max(40), unit: z.string().max(12).default("") }), layerTypes: ["graphic"], defaultDurationFrames: 60, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "bar_chart_growth", category: "graphic", label: "Bar chart growth", description: "Bars grow from the baseline.", params: z.object({ title: z.string().max(80).default(""), points: z.array(dataPoint).min(1).max(12), unit: z.string().max(12).default("") }), layerTypes: ["graphic"], defaultDurationFrames: 45, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "timeline_progress", category: "graphic", label: "Timeline progress", description: "Events appear along a timeline.", params: z.object({ events: z.array(z.object({ label: z.string().max(60), date: z.string().max(30) })).min(1).max(10) }), layerTypes: ["graphic"], defaultDurationFrames: 60, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "progress_indicator", category: "graphic", label: "Progress indicator", description: "Bar filling to a percentage.", params: z.object({ value: z.number().min(0).max(100), label: z.string().max(80).default("") }), layerTypes: ["graphic"], defaultDurationFrames: 40, intensity: "subtle", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "animated_arrow", category: "graphic", label: "Animated arrow", description: "Arrow drawn between two points.", params: z.object({ fromX: z.number().min(0).max(1), fromY: z.number().min(0).max(1), toX: z.number().min(0).max(1), toY: z.number().min(0).max(1) }), layerTypes: ["graphic"], defaultDurationFrames: 20, intensity: "subtle", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "circle_highlight", category: "graphic", label: "Circle highlight", description: "Hand-drawn circle around a point.", params: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), radius: z.number().min(0.02).max(0.5).default(0.12) }), layerTypes: ["graphic"], defaultDurationFrames: 20, intensity: "subtle", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "underline_reveal", category: "graphic", label: "Underline reveal", description: "Underline sweeps under a region.", params: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().min(0.02).max(1) }), layerTypes: ["graphic"], defaultDurationFrames: 15, intensity: "subtle", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "document_highlight", category: "graphic", label: "Document highlight", description: "Mock document with a highlighted passage.", params: z.object({ title: z.string().max(100).default(""), lines: z.array(z.string().max(140)).min(1).max(12), highlightLine: z.number().int().min(0).default(0) }), layerTypes: ["graphic"], defaultDurationFrames: 40, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "headline_reveal", category: "graphic", label: "Headline reveal", description: "Article headline card reveal. Marked as illustrative.", params: z.object({ headline: z.string().max(160), source: z.string().max(60).default(""), date: z.string().max(30).default("") }), layerTypes: ["graphic"], defaultDurationFrames: 30, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
  def({ id: "comparison_reveal", category: "graphic", label: "Comparison reveal", description: "Two values compared side by side.", params: z.object({ leftLabel: z.string().max(40), leftValue: z.string().max(30), rightLabel: z.string().max(40), rightValue: z.string().max(30) }), layerTypes: ["graphic"], defaultDurationFrames: 40, intensity: "medium", incompatibleWith: [], previewComponent: "GraphicPreview" }),
];

const IMAGE_EFFECTS: EffectDefinition[] = [
  def({ id: "vignette", category: "image", label: "Vignette", description: "Darkened edges.", params: z.object({ strength: z.number().min(0).max(1).default(0.5) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
  def({ id: "film_grain", category: "image", label: "Film grain", description: "Frame-seeded grain texture.", params: z.object({ amount: z.number().min(0).max(0.5).default(0.12) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
  def({ id: "desaturation", category: "image", label: "Desaturation", description: "Reduce saturation.", params: z.object({ amount: z.number().min(0).max(1).default(0.5) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
  def({ id: "color_grade", category: "image", label: "Color grade", description: "Brightness, contrast and tint.", params: z.object({ brightness: z.number().min(0.5).max(1.5).default(1), contrast: z.number().min(0.5).max(1.5).default(1.05), saturate: z.number().min(0).max(2).default(1), sepia: z.number().min(0).max(1).default(0), hueRotate: z.number().min(-180).max(180).default(0) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
  def({ id: "gaussian_blur", category: "image", label: "Gaussian blur", description: "Static blur, e.g. behind typography.", params: z.object({ radius: z.number().min(0).max(40).default(8) }), layerTypes: ["image", "video"], defaultDurationFrames: 0, intensity: "medium", incompatibleWith: ["focus_reveal"], previewComponent: "ImageEffectPreview" }),
  def({ id: "spotlight", category: "image", label: "Spotlight", description: "Radial light on a point of interest.", params: z.object({ x: z.number().min(0).max(1).default(0.5), y: z.number().min(0).max(1).default(0.5), radius: z.number().min(0.05).max(1).default(0.35), darkness: z.number().min(0).max(1).default(0.6) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "medium", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
  def({ id: "gradient_overlay", category: "image", label: "Gradient overlay", description: "Gradient for text legibility.", params: z.object({ direction: z.enum(["bottom", "top", "left", "right"]).default("bottom"), opacity: z.number().min(0).max(1).default(0.7) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
  def({ id: "scanlines", category: "image", label: "Scanlines", description: "CRT-style scanlines.", params: z.object({ opacity: z.number().min(0).max(0.5).default(0.15) }), layerTypes: ["image", "video", "scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "ImageEffectPreview" }),
];

const LAYOUTS: EffectDefinition[] = ["fullscreen", "split_screen", "picture_in_picture", "image_collage", "image_with_text", "document_view", "statistic_card"].map((id) =>
  def({ id, category: "layout", label: id.replace(/_/g, " "), description: `Scene layout: ${id.replace(/_/g, " ")}.`, params: empty, layerTypes: ["scene"], defaultDurationFrames: 0, intensity: "subtle", incompatibleWith: [], previewComponent: "LayoutPreview" }),
);

export const EFFECTS: EffectDefinition[] = [...CAMERA, ...TRANSITIONS, ...TYPOGRAPHY, ...GRAPHICS, ...IMAGE_EFFECTS, ...LAYOUTS];

const BY_ID = new Map(EFFECTS.map((e) => [e.id, e]));

export function getEffect(id: string): EffectDefinition | undefined {
  return BY_ID.get(id);
}

export function effectIds(category: EffectCategory): string[] {
  return EFFECTS.filter((e) => e.category === category).map((e) => e.id);
}

export const CAMERA_EFFECTS = effectIds("camera");
export const TRANSITION_TYPES = effectIds("transition");
export const TEXT_ANIMATIONS = effectIds("typography");
export const GRAPHIC_TYPES = effectIds("graphic");
export const IMAGE_EFFECT_TYPES = effectIds("image");
export const LAYOUT_TYPES = effectIds("layout");

/** Returns pairs of mutually incompatible effects present in `ids`. */
export function findIncompatibilities(ids: string[]): [string, string][] {
  const conflicts: [string, string][] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = BY_ID.get(ids[i]);
      const b = BY_ID.get(ids[j]);
      if (!a || !b) continue;
      if (ids[i] === ids[j] || a.incompatibleWith.includes(b.id) || b.incompatibleWith.includes(a.id)) conflicts.push([a.id, b.id]);
    }
  }
  return conflicts;
}

/** Parses effect parameters against the registered schema, applying defaults. */
export function parseEffectParams(id: string, params: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const effect = BY_ID.get(id);
  if (!effect) return { ok: false, error: `Unknown effect "${id}"` };
  const result = effect.params.safeParse(params ?? {});
  if (!result.success) return { ok: false, error: `${id}: ${result.error.issues.map((i) => `${i.path.join(".") || "params"} ${i.message}`).join("; ")}` };
  return { ok: true, value: (result.data ?? {}) as Record<string, unknown> };
}

/** Compact, JSON-safe description of an effect's parameters for the API and the director prompt. */
export function describeParams(schema: z.ZodTypeAny): Record<string, string> {
  let s: z.ZodTypeAny = schema;
  while (s instanceof z.ZodDefault || s instanceof z.ZodOptional) s = s instanceof z.ZodDefault ? s._def.innerType : s._def.innerType;
  if (!(s instanceof z.ZodObject)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(s.shape as Record<string, z.ZodTypeAny>)) out[key] = describeType(value);
  return out;
}

function describeType(t: z.ZodTypeAny): string {
  if (t instanceof z.ZodDefault) return `${describeType(t._def.innerType)} = ${JSON.stringify(t._def.defaultValue())}`;
  if (t instanceof z.ZodOptional) return `${describeType(t._def.innerType)}?`;
  if (t instanceof z.ZodNumber) {
    const checks = t._def.checks as { kind: string; value?: number }[];
    const min = checks.find((c) => c.kind === "min")?.value;
    const max = checks.find((c) => c.kind === "max")?.value;
    const int = checks.some((c) => c.kind === "int");
    return `${int ? "int" : "number"}${min !== undefined || max !== undefined ? `[${min ?? ""}..${max ?? ""}]` : ""}`;
  }
  if (t instanceof z.ZodString) return "string";
  if (t instanceof z.ZodBoolean) return "boolean";
  if (t instanceof z.ZodEnum) return (t._def.values as string[]).map((v) => JSON.stringify(v)).join("|");
  if (t instanceof z.ZodArray) return `${describeType(t._def.type)}[]`;
  if (t instanceof z.ZodObject) return `{${Object.entries(t.shape as Record<string, z.ZodTypeAny>).map(([k, v]) => `${k}: ${describeType(v)}`).join(", ")}}`;
  return "unknown";
}

export function effectCatalog() {
  return EFFECTS.map((e) => ({
    id: e.id,
    category: e.category,
    label: e.label,
    description: e.description,
    layerTypes: e.layerTypes,
    defaultDurationFrames: e.defaultDurationFrames,
    intensity: e.intensity,
    incompatibleWith: e.incompatibleWith,
    previewComponent: e.previewComponent,
    parameters: describeParams(e.params),
  }));
}

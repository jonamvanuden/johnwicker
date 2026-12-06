import { z } from "zod";

/**
 * The rendering manifest: the contract between the AI pipeline and the
 * rendering engine. Scene positions are absolute timeline frames; layer
 * positions are relative to their containing scene.
 *
 * This module is dependency-free (besides zod) so the browser, the worker and
 * the Remotion bundle can all import it.
 */
export const MANIFEST_SCHEMA_VERSION = 1;
export const RENDERER_VERSION = "stopslop-renderer@1.0.0";

const id = z.string().min(1).max(120);
const frame = z.number().int().min(0);
const positiveFrames = z.number().int().min(1);

export const EffectRefSchema = z.object({
  type: z.string().min(1),
  parameters: z.record(z.unknown()).default({}),
  /** Optional sub-range inside the layer. Defaults to the whole layer. */
  startFrame: frame.optional(),
  durationFrames: positiveFrames.optional(),
});
export type EffectRef = z.infer<typeof EffectRefSchema>;

export const SlotSchema = z.enum(["main", "left", "right", "inset", "background", "collage_1", "collage_2", "collage_3", "collage_4"]);
export type Slot = z.infer<typeof SlotSchema>;

const layerBase = {
  id,
  startFrame: frame,
  durationFrames: positiveFrames,
  slot: SlotSchema.default("main"),
};

export const ImageLayerSchema = z.object({
  ...layerBase,
  type: z.literal("image"),
  assetId: id,
  /** Normalised crop window: centre x/y and scale (1 = full image). */
  crop: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), scale: z.number().min(1).max(4) }).optional(),
  effects: z.array(EffectRefSchema).default([]),
});

export const VideoLayerSchema = z.object({
  ...layerBase,
  type: z.literal("video"),
  assetId: id,
  trimStartFrames: frame.default(0),
  muted: z.boolean().default(true),
  effects: z.array(EffectRefSchema).default([]),
});

export const TextPositionSchema = z.enum(["center", "top", "bottom", "lower_third", "left", "right"]);
export const StyleTokenSchema = z.enum(["headline", "title", "body", "caption", "statistic", "quote", "chapter", "label"]);

export const TextLayerSchema = z.object({
  ...layerBase,
  type: z.literal("text"),
  content: z.string().min(1).max(400),
  position: TextPositionSchema.default("center"),
  animation: z.string().min(1),
  animationParams: z.record(z.unknown()).default({}),
  styleToken: StyleTokenSchema.default("headline"),
  emphasize: z.array(z.string().max(60)).max(8).default([]),
});

export const GraphicLayerSchema = z.object({
  ...layerBase,
  type: z.literal("graphic"),
  graphic: z.string().min(1),
  parameters: z.record(z.unknown()).default({}),
});

export const LayerSchema = z.discriminatedUnion("type", [ImageLayerSchema, VideoLayerSchema, TextLayerSchema, GraphicLayerSchema]);
export type Layer = z.infer<typeof LayerSchema>;
export type ImageLayer = z.infer<typeof ImageLayerSchema>;
export type VideoLayer = z.infer<typeof VideoLayerSchema>;
export type TextLayer = z.infer<typeof TextLayerSchema>;
export type GraphicLayer = z.infer<typeof GraphicLayerSchema>;

export const TransitionSchema = z.object({
  type: z.string().min(1),
  durationFrames: frame,
  parameters: z.record(z.unknown()).default({}),
});

export const SceneSchema = z.object({
  id,
  /** Storyboard segment this scene belongs to. */
  segmentId: id.optional(),
  startFrame: frame,
  durationFrames: positiveFrames,
  layout: z.string().default("fullscreen"),
  transition: TransitionSchema.default({ type: "hard_cut", durationFrames: 0, parameters: {} }),
  /** Scene-wide image effects (vignette, grain, grade…). */
  effects: z.array(EffectRefSchema).default([]),
  layers: z.array(LayerSchema).max(12),
  /** Generated imagery depicting real events is labelled as illustrative. */
  illustrative: z.boolean().default(false),
});
export type Scene = z.infer<typeof SceneSchema>;

export const AudioTrackSchema = z.object({
  id,
  type: z.literal("audio"),
  role: z.enum(["narration", "music", "sfx"]).default("narration"),
  assetId: id,
  startFrame: frame,
  durationFrames: positiveFrames.optional(),
  /** Offset into the source audio. */
  trimStartFrames: frame.default(0),
  volume: z.number().min(0).max(2).default(1),
  fadeInFrames: frame.default(0),
  fadeOutFrames: frame.default(0),
});
export type AudioTrack = z.infer<typeof AudioTrackSchema>;

export const ThemeSchema = z.object({
  palette: z.object({
    background: z.string(),
    surface: z.string(),
    text: z.string(),
    mutedText: z.string(),
    accent: z.string(),
    positive: z.string(),
    negative: z.string(),
  }),
  typography: z.object({
    headingFont: z.string(),
    bodyFont: z.string(),
    headingWeight: z.number(),
    uppercaseHeadings: z.boolean(),
    letterSpacingEm: z.number(),
  }),
  safeMarginPct: z.number().min(0).max(20),
  captions: z.object({
    enabled: z.boolean(),
    position: z.enum(["bottom", "top"]),
    fontSize: z.number(),
    background: z.boolean(),
  }),
});
export type Theme = z.infer<typeof ThemeSchema>;

export const ManifestAssetSchema = z.object({
  type: z.enum(["image", "audio", "video"]),
  mime: z.string(),
  illustrative: z.boolean().default(false),
});

export const CaptionSchema = z.object({
  startFrame: frame,
  endFrame: frame,
  text: z.string().min(1).max(300),
});

export const ManifestSchema = z.object({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  rendererVersion: z.string().default(RENDERER_VERSION),
  projectId: id,
  fps: z.number().int().min(1).max(60),
  width: z.number().int().min(160).max(3840),
  height: z.number().int().min(90).max(2160),
  durationFrames: positiveFrames,
  styleId: id,
  styleVersion: z.number().int().min(1).default(1),
  theme: ThemeSchema,
  assets: z.record(ManifestAssetSchema).default({}),
  tracks: z.array(AudioTrackSchema).default([]),
  scenes: z.array(SceneSchema).min(1),
  captions: z.array(CaptionSchema).default([]),
});
export type Manifest = z.infer<typeof ManifestSchema>;
export type ManifestInput = z.input<typeof ManifestSchema>;

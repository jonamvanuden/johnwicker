import { z } from "zod";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "expected #rrggbb");
const range = (min: number, max: number) =>
  z.tuple([z.number().min(min).max(max), z.number().min(min).max(max)]).refine(([a, b]) => a <= b, "range start must be <= end");

export const StyleLimitsSchema = z.object({
  minSceneSeconds: z.number().min(0.5).max(10).default(2),
  maxSceneSeconds: z.number().min(2).max(60).default(12),
  transitionMs: range(0, 2000).default([200, 500]),
  /** Allowed zoom delta, e.g. [0.05, 0.2] = 5–20 %. */
  zoomRange: range(0, 1).default([0.05, 0.2]),
  maxSimultaneousAnimations: z.number().int().min(1).max(8).default(3),
  maxConsecutiveSameCamera: z.number().int().min(1).max(10).default(2),
  maxFlashesPerMinute: z.number().min(0).max(10).default(2),
  maxShakeAmplitude: z.number().min(0).max(20).default(8),
  safeMarginPct: z.number().min(0).max(20).default(6),
  readingWordsPerSecond: z.number().min(1).max(8).default(3),
});

export const StyleDefinitionSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(""),
  palette: z.object({
    background: hex,
    surface: hex,
    text: hex,
    mutedText: hex,
    accent: hex,
    positive: hex,
    negative: hex,
  }),
  typography: z.object({
    headingFont: z.string().max(200),
    bodyFont: z.string().max(200),
    headingWeight: z.number().int().min(100).max(900).default(800),
    uppercaseHeadings: z.boolean().default(false),
    letterSpacingEm: z.number().min(-0.1).max(0.5).default(0),
  }),
  imagePromptPrefix: z.string().max(1000),
  negativePrompt: z.string().max(1000).default("text, watermark, logo, letters, caption"),
  referenceAssetIds: z.array(z.string()).max(8).default([]),
  lighting: z.string().max(300),
  colorGrading: z.object({
    brightness: z.number().min(0.5).max(1.5).default(1),
    contrast: z.number().min(0.5).max(1.5).default(1),
    saturate: z.number().min(0).max(2).default(1),
    sepia: z.number().min(0).max(1).default(0),
    hueRotate: z.number().min(-180).max(180).default(0),
  }),
  filmGrain: z.number().min(0).max(0.5).default(0),
  vignette: z.number().min(0).max(1).default(0),
  animationIntensity: z.enum(["restrained", "balanced", "energetic"]).default("balanced"),
  preferredTransitions: z.array(z.string()).default(["hard_cut", "crossfade"]),
  preferredEffects: z.array(z.string()).default([]),
  prohibitedEffects: z.array(z.string()).default([]),
  captions: z.object({
    enabled: z.boolean().default(false),
    position: z.enum(["bottom", "top"]).default("bottom"),
    fontSize: z.number().int().min(16).max(96).default(42),
    background: z.boolean().default(true),
  }),
  sound: z.object({
    musicMood: z.string().max(100).default("none"),
    musicVolume: z.number().min(0).max(1).default(0.12),
    sfx: z.boolean().default(false),
  }),
  narrator: z.object({
    voice: z.string().max(100),
    speed: z.number().min(0.5).max(2).default(1),
    deliveryStyle: z.string().max(200).default("calm, authoritative documentary narration"),
    emotionalIntensity: z.number().min(0).max(1).default(0.5),
  }),
  pacing: z.object({
    introSceneSeconds: range(1, 20).default([2.5, 4]),
    defaultSceneSeconds: range(1, 20).default([3, 6]),
    detailSceneSeconds: range(1, 30).default([5, 9]),
  }),
  limits: StyleLimitsSchema.default({}),
});

export type StyleDefinition = z.infer<typeof StyleDefinitionSchema>;
export type StyleLimits = z.infer<typeof StyleLimitsSchema>;

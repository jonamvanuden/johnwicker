import { z } from "zod";

/*
 * Lenient field helpers. Real LLMs send null for fields that do not apply,
 * overshoot length limits and drift on formats; none of that should fail a
 * production run. Nulls become defaults and over-long text is truncated.
 */
const text = (max: number, fallback = "") => z.preprocess((v) => (v === null || v === undefined ? fallback : typeof v === "string" ? v.slice(0, max) : String(v).slice(0, max)), z.string());
const nullableText = (max: number) => z.preprocess((v) => (v === null || v === undefined || v === "" ? null : typeof v === "string" ? v.slice(0, max) : String(v).slice(0, max)), z.string().nullable());
const bool = (fallback: boolean) => z.preprocess((v) => (v === null || v === undefined ? fallback : v === "true" ? true : v === "false" ? false : v), z.boolean());
const num = (min: number, max: number, fallback: number) => z.preprocess((v) => (v === null || v === undefined || v === "" ? fallback : typeof v === "string" ? Number(v) : v), z.number().transform((n) => Math.max(min, Math.min(max, n))));
/** Arrays keep the valid items and drop malformed ones instead of failing the whole response. */
const list = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z
    .preprocess((v) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]), z.array(z.unknown()))
    .transform((arr) => arr.flatMap((x) => {
      const r = item.safeParse(x);
      return r.success ? [r.data as z.output<T>] : [];
    }).slice(0, max));
const oneOf = <const T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) =>
  z.preprocess((v) => (typeof v === "string" && (values as readonly string[]).includes(v) ? v : fallback), z.enum(values as unknown as [T[number], ...T[number][]]));
/** A real number (numeric strings allowed); null, empty or junk fail. */
const realNum = z.preprocess((v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.replace(/[,%$€£\s]/g, "")) : NaN), z.number());
const orNull = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === undefined ? null : v), schema.nullable().catch(null));

/**
 * Structured outputs of the LLM agents. Every LLM response is validated
 * against these schemas before it is persisted or used. LLMs reference script
 * positions by sentence number, never by time: narration timing is the
 * authoritative source for durations.
 */

const sentenceRef = z.preprocess((v) => (typeof v === "string" ? Number(v.replace(/^S/i, "")) : v === null || v === undefined ? 0 : v), z.number().transform((n) => Math.max(0, Math.round(n))));

export const ScriptAnalysisSchema = z.object({
  mainSubject: text(300),
  narrativeStructure: text(1000),
  openingHook: z.preprocess((v) => v ?? {}, z.object({ summary: text(500), endSentence: sentenceRef })),
  chapters: list(z.object({ title: text(100, "Chapter"), startSentence: sentenceRef, summary: text(500) }), 40),
  keyArguments: list(text(300), 30),
  emotionalProgression: list(z.object({ sentence: sentenceRef, emotion: text(40), intensity: num(0, 1, 0.5) }), 60),
  importantNumbers: list(z.object({ sentence: sentenceRef, text: text(80), value: z.preprocess((v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null), z.number().nullable()), unit: text(30), context: text(200) }), 60),
  quotations: list(z.object({ sentence: sentenceRef, text: text(400), speaker: text(100) }), 40),
  visualizableConcepts: list(text(200), 80),
  dramaticRevelations: list(z.object({ sentence: sentenceRef, summary: text(300) }), 30),
  requiredSources: list(z.object({ sentence: sentenceRef, claim: text(300), reason: text(200) }), 60),
  visualMetaphors: list(z.object({ concept: text(150), metaphor: text(300) }), 40),
});
export type ScriptAnalysis = z.infer<typeof ScriptAnalysisSchema>;

export const VISUAL_KINDS = [
  "generated_image",
  "existing_image",
  "typography",
  "statistic",
  "chart",
  "headline",
  "split_screen",
  "timeline",
  "map",
  "video_clip",
  "reuse",
] as const;
export type VisualKind = (typeof VISUAL_KINDS)[number];

/** Kinds that never trigger an image generation call. */
export const NON_GENERATIVE_KINDS: VisualKind[] = ["typography", "statistic", "chart", "headline", "timeline", "reuse", "existing_image", "video_clip"];

const params = z.preprocess((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}), z.record(z.unknown()));

export const StoryboardSegmentSchema = z.object({
  /** Renumbered by the pipeline, so any id the model invents is accepted. */
  id: text(40, "seg_000"),
  startSentence: sentenceRef,
  endSentence: sentenceRef,
  purpose: text(300),
  visualKind: oneOf(VISUAL_KINDS, "generated_image"),
  /** For generated images: what the picture shows (no text in the picture). */
  subject: text(500),
  composition: text(300),
  mood: text(200),
  /** Segment whose image is reused (visualKind "reuse", or a secondary image for split screens). */
  reuseOf: nullableText(40),
  pacing: oneOf(["fast", "normal", "slow"], "normal"),
  importance: num(0, 1, 0.5),
  /** True when a generated image depicts a real-world event and must be labelled illustrative. */
  depictsRealEvent: bool(false),
  chapterTitle: nullableText(100),
  text: nullableText(200),
  statistic: orNull(z.object({ value: realNum, prefix: text(8), suffix: text(12), decimals: num(0, 4, 0).transform(Math.round), label: text(80) })),
  chart: orNull(z.object({ kind: oneOf(["line", "bar"], "bar"), title: text(80), unit: text(12), points: list(z.object({ label: text(40), value: realNum }), 40).refine((a) => a.length >= 1) })),
  timeline: orNull(z.object({ events: list(z.object({ label: text(60), date: text(30) }), 10).refine((a) => a.length >= 1) })),
  headline: orNull(z.object({ headline: text(160).refine((h) => h.length > 0), source: text(60), date: text(30) })),
  comparison: orNull(z.object({ leftLabel: text(40), leftValue: text(30), rightLabel: text(40), rightValue: text(30) })),
  /** User-edited image description; replaces subject/composition/mood in the image prompt. */
  promptOverride: nullableText(1500),
});
export type StoryboardSegment = z.infer<typeof StoryboardSegmentSchema>;

export const StoryboardChunkSchema = z.object({ segments: list(StoryboardSegmentSchema, 400).refine((a) => a.length >= 1, "no segments") });

export const DirectedBeatSchema = z.object({
  /** Exact phrase from the segment's narration where this beat starts. Omit for the first beat. */
  anchorText: nullableText(200),
  layout: text(40, "fullscreen").transform((v) => v || "fullscreen"),
  /** Asset key of the main image ("img_seg_012"), or null for purely graphic beats. */
  image: nullableText(40),
  secondaryImage: nullableText(40),
  crop: orNull(z.object({ x: num(0, 1, 0.5), y: num(0, 1, 0.5), scale: num(1, 3, 1.2) })),
  camera: orNull(z.object({ type: z.string(), parameters: params })),
  imageEffects: list(z.object({ type: z.string(), parameters: params }), 4),
  text: orNull(
    z.object({
      content: text(200).refine((c) => c.trim().length > 0),
      animation: text(40, "word_reveal").transform((v) => v || "word_reveal"),
      position: oneOf(["center", "top", "bottom", "lower_third", "left", "right"], "center"),
      styleToken: oneOf(["headline", "title", "body", "caption", "statistic", "quote", "chapter", "label"], "headline"),
      emphasize: list(text(60), 6),
      /** Phrase at which the text appears; defaults to the beat start. */
      anchorText: nullableText(200),
    }),
  ),
  graphic: orNull(z.object({ type: z.string(), parameters: params })),
  transition: z.preprocess((v) => v ?? {}, z.object({ type: text(40, "hard_cut").transform((v) => v || "hard_cut"), durationMs: num(0, 2000, 0), parameters: params })),
});
export type DirectedBeat = z.infer<typeof DirectedBeatSchema>;

export const DirectedSegmentSchema = z.object({
  segmentId: z.coerce.string(),
  beats: list(DirectedBeatSchema, 6).refine((b) => b.length >= 1, "at least one beat"),
  sound: z.preprocess(
    (v) => v ?? {},
    z.object({
      music: oneOf(["continue", "swell", "drop", "silence"], "continue"),
      sfx: oneOf(["none", "whoosh", "impact", "riser", "click"], "none"),
    }),
  ),
  rationale: text(300),
});
export type DirectedSegment = z.infer<typeof DirectedSegmentSchema>;

export const DirectionChunkSchema = z.object({ segments: list(DirectedSegmentSchema, 100).refine((a) => a.length >= 1, "no segments") });

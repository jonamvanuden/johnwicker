import { z } from "zod";

/**
 * Structured outputs of the LLM agents. Every LLM response is validated
 * against these schemas before it is persisted or used. LLMs reference script
 * positions by sentence number, never by time: narration timing is the
 * authoritative source for durations.
 */

const sentenceRef = z.number().int().min(0);

export const ScriptAnalysisSchema = z.object({
  mainSubject: z.string().max(300),
  narrativeStructure: z.string().max(1000),
  openingHook: z.object({ summary: z.string().max(500), endSentence: sentenceRef }),
  chapters: z.array(z.object({ title: z.string().max(100), startSentence: sentenceRef, summary: z.string().max(500) })).max(40),
  keyArguments: z.array(z.string().max(300)).max(30),
  emotionalProgression: z.array(z.object({ sentence: sentenceRef, emotion: z.string().max(40), intensity: z.number().min(0).max(1) })).max(60),
  importantNumbers: z.array(z.object({ sentence: sentenceRef, text: z.string().max(80), value: z.number().nullable().default(null), unit: z.string().max(30).default(""), context: z.string().max(200).default("") })).max(60),
  quotations: z.array(z.object({ sentence: sentenceRef, text: z.string().max(400), speaker: z.string().max(100).default("") })).max(40),
  visualizableConcepts: z.array(z.string().max(200)).max(80),
  dramaticRevelations: z.array(z.object({ sentence: sentenceRef, summary: z.string().max(300) })).max(30),
  requiredSources: z.array(z.object({ sentence: sentenceRef, claim: z.string().max(300), reason: z.string().max(200) })).max(60),
  visualMetaphors: z.array(z.object({ concept: z.string().max(150), metaphor: z.string().max(300) })).max(40),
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

export const StoryboardSegmentSchema = z.object({
  id: z.string().regex(/^seg_\d{3,4}$/),
  startSentence: sentenceRef,
  endSentence: sentenceRef,
  purpose: z.string().max(300),
  visualKind: z.enum(VISUAL_KINDS),
  /** For generated images: what the picture shows (no text in the picture). */
  subject: z.string().max(500).default(""),
  composition: z.string().max(300).default(""),
  mood: z.string().max(200).default(""),
  /** Segment whose image is reused (visualKind "reuse", or a secondary image for split screens). */
  reuseOf: z.string().nullable().default(null),
  pacing: z.enum(["fast", "normal", "slow"]).default("normal"),
  importance: z.number().min(0).max(1).default(0.5),
  /** True when a generated image depicts a real-world event and must be labelled illustrative. */
  depictsRealEvent: z.boolean().default(false),
  chapterTitle: z.string().max(100).nullable().default(null),
  text: z.string().max(200).nullable().default(null),
  statistic: z.object({ value: z.number(), prefix: z.string().max(8).default(""), suffix: z.string().max(12).default(""), decimals: z.number().int().min(0).max(4).default(0), label: z.string().max(80).default("") }).nullable().default(null),
  chart: z.object({ kind: z.enum(["line", "bar"]), title: z.string().max(80).default(""), unit: z.string().max(12).default(""), points: z.array(z.object({ label: z.string().max(40), value: z.number() })).min(1).max(40) }).nullable().default(null),
  timeline: z.object({ events: z.array(z.object({ label: z.string().max(60), date: z.string().max(30) })).min(1).max(10) }).nullable().default(null),
  headline: z.object({ headline: z.string().max(160), source: z.string().max(60).default(""), date: z.string().max(30).default("") }).nullable().default(null),
  comparison: z.object({ leftLabel: z.string().max(40), leftValue: z.string().max(30), rightLabel: z.string().max(40), rightValue: z.string().max(30) }).nullable().default(null),
  /** User-edited image description; replaces subject/composition/mood in the image prompt. */
  promptOverride: z.string().max(1500).nullable().default(null),
});
export type StoryboardSegment = z.infer<typeof StoryboardSegmentSchema>;

export const StoryboardChunkSchema = z.object({ segments: z.array(StoryboardSegmentSchema).min(1) });

export const DirectedBeatSchema = z.object({
  /** Exact phrase from the segment's narration where this beat starts. Omit for the first beat. */
  anchorText: z.string().max(200).nullable().default(null),
  layout: z.string().default("fullscreen"),
  /** Asset key of the main image ("img_seg_012"), or null for purely graphic beats. */
  image: z.string().nullable().default(null),
  secondaryImage: z.string().nullable().default(null),
  crop: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), scale: z.number().min(1).max(3) }).nullable().default(null),
  camera: z.object({ type: z.string(), parameters: z.record(z.unknown()).default({}) }).nullable().default(null),
  imageEffects: z.array(z.object({ type: z.string(), parameters: z.record(z.unknown()).default({}) })).max(4).default([]),
  text: z
    .object({
      content: z.string().min(1).max(200),
      animation: z.string().default("word_reveal"),
      position: z.enum(["center", "top", "bottom", "lower_third", "left", "right"]).default("center"),
      styleToken: z.enum(["headline", "title", "body", "caption", "statistic", "quote", "chapter", "label"]).default("headline"),
      emphasize: z.array(z.string().max(60)).max(6).default([]),
      /** Phrase at which the text appears; defaults to the beat start. */
      anchorText: z.string().max(200).nullable().default(null),
    })
    .nullable()
    .default(null),
  graphic: z.object({ type: z.string(), parameters: z.record(z.unknown()).default({}) }).nullable().default(null),
  transition: z.object({ type: z.string().default("hard_cut"), durationMs: z.number().min(0).max(2000).default(0), parameters: z.record(z.unknown()).default({}) }).default({}),
});
export type DirectedBeat = z.infer<typeof DirectedBeatSchema>;

export const DirectedSegmentSchema = z.object({
  segmentId: z.string(),
  beats: z.array(DirectedBeatSchema).min(1).max(6),
  sound: z
    .object({
      music: z.enum(["continue", "swell", "drop", "silence"]).default("continue"),
      sfx: z.enum(["none", "whoosh", "impact", "riser", "click"]).default("none"),
    })
    .default({}),
  rationale: z.string().max(300).default(""),
});
export type DirectedSegment = z.infer<typeof DirectedSegmentSchema>;

export const DirectionChunkSchema = z.object({ segments: z.array(DirectedSegmentSchema).min(1) });

import type { ScriptAnalysis, StoryboardSegment, DirectedSegment } from "../../domain/agentSchemas";

export interface SentenceInfo {
  index: number;
  text: string;
  paragraph: number;
  wordCount: number;
}

export interface AnalysisContext {
  title: string;
  sentences: SentenceInfo[];
}

export interface StoryboardContext {
  title: string;
  analysis: ScriptAnalysis;
  sentences: SentenceInfo[];
  firstSegmentNumber: number;
  /** Target words per visual segment for this chunk. */
  targetWordsPerSegment: number;
  introEndSentence: number;
}

export interface DirectionSegmentInput {
  segment: StoryboardSegment;
  text: string;
  durationMs: number;
  /** Position in the video, 0..1. */
  position: number;
}

export interface DirectionContext {
  styleId: string;
  preferredEffects: string[];
  preferredTransitions: string[];
  prohibitedEffects: string[];
  animationIntensity: "restrained" | "balanced" | "energetic";
  segments: DirectionSegmentInput[];
  availableImages: string[];
  previousCamera?: string;
  defaultSceneSeconds: [number, number];
}

export interface RedirectContext extends DirectionContext {
  instruction: string;
  current: DirectedSegment | null;
}

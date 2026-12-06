import type { ZodType, ZodTypeDef } from "zod";
import type { TimedWord } from "../alignment/align";

/**
 * Provider interfaces. Business logic depends only on these, never on a
 * specific model or vendor.
 */

export interface CallContext {
  signal?: AbortSignal;
  /** Deterministic per logical request; forwarded where providers support it. */
  idempotencyKey: string;
}

export interface ProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
  units?: number;
  /** Cost reported by the provider, if any. */
  reportedCostUsd?: number;
}

/** Mock providers use the task + context to produce deterministic structured output. */
export type LLMTask = "analysis" | "storyboard" | "direction" | "redirect" | "metadata";

export interface LLMJsonRequest<T> {
  task: LLMTask;
  system: string;
  user: string;
  schema: ZodType<T, ZodTypeDef, unknown>;
  maxOutputTokens: number;
  temperature?: number;
  /** Structured context; ignored by real providers, used by the mock director. */
  context?: unknown;
}

export interface LLMProvider {
  readonly id: string;
  readonly model: string;
  generateJson<T>(req: LLMJsonRequest<T>, ctx: CallContext): Promise<{ data: T; usage: ProviderUsage }>;
  estimateCost(inputTokens: number, outputTokens: number): number;
}

export interface ImageCapabilities {
  referenceImages: boolean;
  maxReferenceImages: number;
  seed: boolean;
  negativePrompt: boolean;
  maxWidth: number;
  maxHeight: number;
  formats: ("png" | "jpeg" | "webp")[];
}

export interface ImageRequest {
  model: string;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  seed?: number;
  format: "png" | "jpeg" | "webp";
  steps?: number;
}

export interface ImageResult {
  data: Buffer;
  mime: string;
  seed?: number;
  usage: ProviderUsage;
}

export interface ImageProvider {
  readonly id: string;
  capabilities(model: string): ImageCapabilities;
  estimateCost(req: Pick<ImageRequest, "model" | "width" | "height" | "steps">): number;
  generate(req: ImageRequest, ctx: CallContext): Promise<ImageResult>;
  generateWithReferences(req: ImageRequest & { references: { data: Buffer; mime: string }[] }, ctx: CallContext): Promise<ImageResult>;
}

export interface VoiceInfo {
  id: string;
  label: string;
  language: string;
  gender?: string;
  description?: string;
}

export interface SpeechRequest {
  model: string;
  text: string;
  voice: string;
  language: string;
  speed: number;
  deliveryStyle?: string;
  emotionalIntensity?: number;
  format: "wav" | "mp3";
}

export interface SpeechProvider {
  readonly id: string;
  voices(): VoiceInfo[];
  estimateCost(text: string): number;
  synthesize(req: SpeechRequest, ctx: CallContext): Promise<{ data: Buffer; mime: string; usage: ProviderUsage }>;
}

export interface TranscriptionRequest {
  model: string;
  audio: Buffer;
  mime: string;
  language: string;
  durationMs: number;
  /** The text that was meant to be spoken; used as a decoding hint. */
  expectedText: string;
}

export interface AlignmentProvider {
  readonly id: string;
  estimateCost(durationMs: number): number;
  transcribe(req: TranscriptionRequest, ctx: CallContext): Promise<{ text: string; words: TimedWord[]; usage: ProviderUsage }>;
}

/** The request may or may not have been processed (and billed) by the provider. */
export class UnknownOutcomeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnknownOutcomeError";
  }
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

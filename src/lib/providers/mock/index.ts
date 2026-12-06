import { heuristicAnalysis, heuristicDirection, heuristicRedirect, heuristicStoryboard } from "../../pipeline/agents/heuristics";
import type { AnalysisContext, DirectionContext, RedirectContext, StoryboardContext } from "../../pipeline/agents/contexts";
import type {
  AlignmentProvider,
  CallContext,
  ImageCapabilities,
  ImageProvider,
  ImageRequest,
  ImageResult,
  LLMJsonRequest,
  LLMProvider,
  ProviderUsage,
  SpeechProvider,
  SpeechRequest,
  TranscriptionRequest,
  VoiceInfo,
} from "../types";
import { QWEN3_TTS_VOICES } from "../deepinfra/speech";
import { encodeWav, mockWordSchedule, placeholderImage } from "./media";

/** Offline providers: free, deterministic, used when no API key is configured and in tests. */

export class MockLLM implements LLMProvider {
  readonly id = "mock";
  readonly model = "mock-director";
  estimateCost(): number {
    return 0;
  }
  async generateJson<T>(req: LLMJsonRequest<T>, ctx: CallContext): Promise<{ data: T; usage: ProviderUsage }> {
    if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error("aborted");
    let raw: unknown;
    switch (req.task) {
      case "analysis":
        raw = heuristicAnalysis(req.context as AnalysisContext);
        break;
      case "storyboard":
        raw = { segments: heuristicStoryboard(req.context as StoryboardContext) };
        break;
      case "direction":
        raw = { segments: heuristicDirection(req.context as DirectionContext) };
        break;
      case "redirect":
        raw = { segments: heuristicRedirect(req.context as RedirectContext) };
        break;
      case "metadata":
        raw = req.context;
        break;
    }
    const data = req.schema.parse(raw);
    return { data, usage: { inputTokens: Math.ceil(req.user.length / 4), outputTokens: Math.ceil(JSON.stringify(raw).length / 4), reportedCostUsd: 0 } };
  }
}

export class MockImage implements ImageProvider {
  readonly id = "mock";
  capabilities(): ImageCapabilities {
    return { referenceImages: true, maxReferenceImages: 4, seed: true, negativePrompt: true, maxWidth: 4096, maxHeight: 4096, formats: ["png"] };
  }
  estimateCost(): number {
    return 0;
  }
  async generate(req: ImageRequest, ctx: CallContext): Promise<ImageResult> {
    if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error("aborted");
    // Keep mock images small; the renderer scales them.
    const w = Math.min(req.width, 640);
    const h = Math.round((w * req.height) / req.width);
    return { data: placeholderImage(req.prompt, w, h, req.seed ?? 0), mime: "image/png", seed: req.seed, usage: { units: 1, reportedCostUsd: 0 } };
  }
  generateWithReferences(req: ImageRequest & { references: { data: Buffer; mime: string }[] }, ctx: CallContext): Promise<ImageResult> {
    return this.generate(req, ctx);
  }
}

export class MockSpeech implements SpeechProvider {
  readonly id = "mock";
  voices(): VoiceInfo[] {
    return QWEN3_TTS_VOICES;
  }
  estimateCost(): number {
    return 0;
  }
  async synthesize(req: SpeechRequest, ctx: CallContext): Promise<{ data: Buffer; mime: string; usage: ProviderUsage }> {
    if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error("aborted");
    const schedule = mockWordSchedule(req.text, req.speed);
    return { data: encodeWav(schedule.totalMs, 16000, schedule.words), mime: "audio/wav", usage: { units: req.text.length, reportedCostUsd: 0 } };
  }
}

export class MockAlignment implements AlignmentProvider {
  readonly id = "mock";
  estimateCost(): number {
    return 0;
  }
  async transcribe(req: TranscriptionRequest, ctx: CallContext) {
    if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error("aborted");
    // The mock TTS used the same schedule; rescale it to the actual duration.
    const schedule = mockWordSchedule(req.expectedText);
    const k = schedule.totalMs > 0 ? req.durationMs / schedule.totalMs : 1;
    const words = schedule.words.map((w) => ({ word: w.word, startMs: Math.round(w.startMs * k), endMs: Math.round(w.endMs * k) }));
    return { text: req.expectedText, words, usage: { units: req.durationMs / 60_000, reportedCostUsd: 0 } };
  }
}

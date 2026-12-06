import type { TimedWord } from "../../alignment/align";
import { fetchWithRetry } from "../http";
import type { AlignmentProvider, CallContext, ProviderUsage, TranscriptionRequest } from "../types";

interface Options {
  apiKey: string;
  baseUrl: string;
  pricePerMinute: number;
  timeoutMs: number;
  maxRetries: number;
}

interface VerboseTranscription {
  text: string;
  words?: { word: string; start: number; end: number }[];
  segments?: { text: string; start: number; end: number }[];
}

/** Whisper-compatible timestamped transcription (word granularity). */
export class DeepInfraAlignment implements AlignmentProvider {
  readonly id = "deepinfra";
  constructor(private readonly opts: Options) {}

  estimateCost(durationMs: number): number {
    return (durationMs / 60_000) * this.opts.pricePerMinute;
  }

  async transcribe(req: TranscriptionRequest, ctx: CallContext): Promise<{ text: string; words: TimedWord[]; usage: ProviderUsage }> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(req.audio)], { type: req.mime }), req.mime === "audio/wav" ? "audio.wav" : "audio.mp3");
    form.append("model", req.model);
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    form.append("timestamp_granularities[]", "segment");
    if (req.language) form.append("language", req.language);
    // Whisper's prompt is limited (~224 tokens); the tail of the expected text is the useful hint.
    form.append("prompt", req.expectedText.slice(-600));

    const res = await fetchWithRetry(
      `${this.opts.baseUrl}/v1/openai/audio/transcriptions`,
      { method: "POST", headers: { authorization: `Bearer ${this.opts.apiKey}`, "x-idempotency-key": ctx.idempotencyKey }, body: form },
      { timeoutMs: this.opts.timeoutMs, maxRetries: this.opts.maxRetries, signal: ctx.signal, billed: true, label: "alignment" },
    );
    const json = (await res.json()) as VerboseTranscription;
    let words: TimedWord[] = (json.words ?? []).map((w) => ({ word: w.word.trim(), startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000) }));
    if (!words.length && json.segments?.length) {
      // Segment-level fallback: spread each segment's words evenly over its span.
      words = json.segments.flatMap((s) => {
        const parts = s.text.trim().split(/\s+/).filter(Boolean);
        const span = (s.end - s.start) * 1000;
        return parts.map((p, i) => ({ word: p, startMs: Math.round(s.start * 1000 + (span * i) / parts.length), endMs: Math.round(s.start * 1000 + (span * (i + 1)) / parts.length) }));
      });
    }
    return { text: json.text ?? "", words, usage: { units: req.durationMs / 60_000 } };
  }
}

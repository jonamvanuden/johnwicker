import { fetchWithRetry } from "../http";
import type { CallContext, ProviderUsage, SpeechProvider, SpeechRequest, VoiceInfo } from "../types";

interface Options {
  apiKey: string;
  baseUrl: string;
  pricePerMChar: number;
  timeoutMs: number;
  maxRetries: number;
}

/** Preset speakers of Qwen3-TTS CustomVoice. Custom/cloned voice ids can be typed in as well. */
export const QWEN3_TTS_VOICES: VoiceInfo[] = [
  { id: "Ryan", label: "Ryan", language: "en", gender: "male", description: "Deep, steady English narrator" },
  { id: "Aiden", label: "Aiden", language: "en", gender: "male", description: "Clear, neutral American male" },
  { id: "Eric", label: "Eric", language: "en", gender: "male", description: "Bright, confident male" },
  { id: "Dylan", label: "Dylan", language: "en", gender: "male", description: "Youthful, energetic male" },
  { id: "Serena", label: "Serena", language: "en", gender: "female", description: "Warm, gentle female" },
  { id: "Vivian", label: "Vivian", language: "en", gender: "female", description: "Bright, expressive female" },
  { id: "Uncle_Fu", label: "Uncle Fu", language: "zh", gender: "male", description: "Seasoned, low male" },
  { id: "Ono_Anna", label: "Ono Anna", language: "ja", gender: "female", description: "Playful Japanese female" },
  { id: "Sohee", label: "Sohee", language: "ko", gender: "female", description: "Warm Korean female" },
];

/** DeepInfra text-to-speech via the OpenAI-compatible /audio/speech endpoint. */
export class DeepInfraSpeech implements SpeechProvider {
  readonly id = "deepinfra";
  constructor(private readonly opts: Options) {}

  voices(): VoiceInfo[] {
    return QWEN3_TTS_VOICES;
  }

  estimateCost(text: string): number {
    return (text.length * this.opts.pricePerMChar) / 1_000_000;
  }

  async synthesize(req: SpeechRequest, ctx: CallContext): Promise<{ data: Buffer; mime: string; usage: ProviderUsage }> {
    const instructions = [req.deliveryStyle, req.emotionalIntensity !== undefined ? `Emotional intensity ${Math.round(req.emotionalIntensity * 10)}/10.` : ""].filter(Boolean).join(" ");
    const res = await fetchWithRetry(
      `${this.opts.baseUrl}/v1/openai/audio/speech`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}`, "x-idempotency-key": ctx.idempotencyKey },
        body: JSON.stringify({ model: req.model, input: req.text, voice: req.voice, response_format: req.format, speed: req.speed, ...(instructions ? { instructions } : {}) }),
      },
      { timeoutMs: this.opts.timeoutMs, maxRetries: this.opts.maxRetries, signal: ctx.signal, billed: true, label: "speech" },
    );
    const data = Buffer.from(await res.arrayBuffer());
    const mime = res.headers.get("content-type")?.split(";")[0] ?? (req.format === "wav" ? "audio/wav" : "audio/mpeg");
    return { data, mime, usage: { units: req.text.length } };
  }
}

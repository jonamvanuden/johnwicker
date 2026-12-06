import { getConfig } from "../config";
import { DeepInfraAlignment } from "./deepinfra/alignment";
import { DeepInfraImage } from "./deepinfra/image";
import { DeepInfraLLM } from "./deepinfra/llm";
import { DeepInfraSpeech } from "./deepinfra/speech";
import { MockAlignment, MockImage, MockLLM, MockSpeech } from "./mock";
import type { AlignmentProvider, ImageProvider, LLMProvider, SpeechProvider } from "./types";

export interface Providers {
  llm: LLMProvider;
  image: ImageProvider;
  speech: SpeechProvider;
  alignment: AlignmentProvider;
  models: { llm: string; speech: string; alignment: string; image: string };
}

let override: Providers | undefined;

/** For tests and tools: inject a provider set. */
export function setProviders(p: Providers | undefined) {
  override = p;
}

export function getProviders(): Providers {
  if (override) return override;
  const c = getConfig();
  const common = { apiKey: c.deepinfra.apiKey, baseUrl: c.deepinfra.baseUrl, timeoutMs: c.limits.providerTimeoutMs, maxRetries: c.limits.providerMaxRetries };
  const need = (kind: string) => {
    if (!c.deepinfra.apiKey) throw new Error(`${kind} provider "deepinfra" requires DEEPINFRA_API_KEY`);
  };
  const llm: LLMProvider = c.providers.llm === "deepinfra" ? (need("LLM"), new DeepInfraLLM({ ...common, timeoutMs: c.limits.llmTimeoutMs, model: c.llm.model, inputPricePerMTok: c.llm.inputPricePerMTok, outputPricePerMTok: c.llm.outputPricePerMTok })) : new MockLLM();
  const image: ImageProvider = c.providers.image === "deepinfra" ? (need("Image"), new DeepInfraImage(common)) : new MockImage();
  const speech: SpeechProvider = c.providers.speech === "deepinfra" ? (need("Speech"), new DeepInfraSpeech({ ...common, pricePerMChar: c.speech.pricePerMChar })) : new MockSpeech();
  const alignment: AlignmentProvider = c.providers.alignment === "deepinfra" ? (need("Alignment"), new DeepInfraAlignment({ ...common, pricePerMinute: c.alignment.pricePerMinute })) : new MockAlignment();
  return {
    llm,
    image,
    speech,
    alignment,
    models: {
      llm: llm.model,
      speech: speech.id === "mock" ? "mock-tts" : c.speech.model,
      alignment: alignment.id === "mock" ? "mock-aligner" : c.alignment.model,
      image: image.id === "mock" ? "mock-image" : c.image.model,
    },
  };
}

/** Image models offered in the UI. Licence notes are informational; verify before commercial use. */
export const IMAGE_MODELS = [
  { id: "black-forest-labs/FLUX-1-schnell", label: "FLUX.1 [schnell]", license: "Apache-2.0 (commercial use permitted)", default: true },
  { id: "black-forest-labs/FLUX-2-klein-9b", label: "FLUX.2 [klein] 9B", license: "Check model card before commercial use", default: false },
  { id: "black-forest-labs/FLUX-1-dev", label: "FLUX.1 [dev]", license: "Non-commercial licence for weights; check provider terms", default: false },
  { id: "black-forest-labs/FLUX-1.1-pro", label: "FLUX 1.1 [pro]", license: "Commercial via provider API terms", default: false },
];

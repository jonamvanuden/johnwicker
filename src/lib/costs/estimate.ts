import type { Providers } from "../providers";

export const DENSITY_IMAGES_PER_MINUTE: Record<"light" | "standard" | "dense", number> = {
  light: 4.5,
  standard: 6.5,
  dense: 8.5,
};

/** Conservative token estimate (~4 characters per token for English). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

export interface ProductionEstimate {
  words: number;
  narrationMinutes: number;
  segments: number;
  images: number;
  beats: number;
  llm: { inputTokens: number; outputTokens: number; usd: number };
  imagesUsd: number;
  narrationUsd: number;
  alignmentUsd: number;
  videoUsd: number;
  totalUsd: number;
}

/**
 * Pre-production cost estimate. Deliberately errs on the high side; the
 * ledger records actual provider charges once known.
 */
export function estimateProduction(opts: {
  scriptText: string;
  wordCount: number;
  density: "light" | "standard" | "dense";
  imagesPerMinute?: number;
  imageModel: string;
  imageSize: { width: number; height: number };
  providers: Providers;
}): ProductionEstimate {
  const { providers } = opts;
  const minutes = Math.max(0.25, opts.wordCount / 150);
  const imagesPerMinute = opts.imagesPerMinute ?? DENSITY_IMAGES_PER_MINUTE[opts.density];
  const images = Math.ceil(minutes * imagesPerMinute);
  const segments = Math.ceil(images * 1.25);
  const beats = Math.ceil(minutes * 13);
  const scriptTokens = estimateTokens(opts.scriptText);

  const analysisIn = scriptTokens * 1.15 + 900;
  const analysisOut = 3500;
  const storyChunks = Math.max(1, Math.ceil(segments / 30));
  const storyboardIn = scriptTokens * 1.2 + storyChunks * 1800;
  const storyboardOut = segments * 230;
  const directionChunks = Math.max(1, Math.ceil(segments / 12));
  const directionIn = directionChunks * 4200 + segments * 220;
  const directionOut = segments * 380;
  const inputTokens = Math.round((analysisIn + storyboardIn + directionIn) * 1.15); // +15% for repair rounds
  const outputTokens = Math.round((analysisOut + storyboardOut + directionOut) * 1.15);
  const llmUsd = providers.llm.estimateCost(inputTokens, outputTokens);

  const perImage = providers.image.estimateCost({ model: opts.imageModel, ...opts.imageSize });
  const imagesUsd = perImage * images * 1.1; // headroom for regenerations
  const narrationUsd = providers.speech.estimateCost(opts.scriptText) * 1.05;
  const alignmentUsd = providers.alignment.estimateCost(minutes * 60_000 * 1.1);

  return {
    words: opts.wordCount,
    narrationMinutes: minutes,
    segments,
    images,
    beats,
    llm: { inputTokens, outputTokens, usd: llmUsd },
    imagesUsd,
    narrationUsd,
    alignmentUsd,
    videoUsd: 0,
    totalUsd: llmUsd + imagesUsd + narrationUsd + alignmentUsd,
  };
}

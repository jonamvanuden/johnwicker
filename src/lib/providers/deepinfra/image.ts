import { fetchWithRetry } from "../http";
import { ProviderError, type CallContext, type ImageCapabilities, type ImageProvider, type ImageRequest, type ImageResult } from "../types";

interface Options {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
}

interface InferenceResponse {
  images?: string[];
  image_url?: string;
  seed?: number;
  inference_status?: { cost?: number; status?: string };
}

/**
 * Per-model pricing (USD) as published by DeepInfra; used for estimates only.
 * Confirmed costs come from inference_status.cost.
 */
const PRICING: Record<string, (w: number, h: number, steps: number) => number> = {
  "black-forest-labs/FLUX-1-schnell": (w, h, steps) => 0.0005 * (w / 1024) * (h / 1024) * steps,
  "black-forest-labs/FLUX-2-klein-9b": (w, h) => 0.015 * (w / 1024) * (h / 1024),
  "black-forest-labs/FLUX-1-dev": (w, h) => 0.009 * (w / 1024) * (h / 1024),
  "black-forest-labs/FLUX-1.1-pro": () => 0.04,
  "black-forest-labs/FLUX-pro": () => 0.05,
};

const DEFAULT_STEPS: Record<string, number> = {
  "black-forest-labs/FLUX-1-schnell": 4,
  "black-forest-labs/FLUX-1-dev": 28,
};

/** Models that accept input images (reference-based / in-context editing). */
function supportsReferences(model: string): boolean {
  const extra = (process.env.IMAGE_REFERENCE_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return /kontext|FLUX-2/i.test(model) || extra.includes(model);
}

export class DeepInfraImage implements ImageProvider {
  readonly id = "deepinfra";
  constructor(private readonly opts: Options) {}

  capabilities(model: string): ImageCapabilities {
    const refs = supportsReferences(model);
    return { referenceImages: refs, maxReferenceImages: refs ? 4 : 0, seed: true, negativePrompt: !/schnell/i.test(model), maxWidth: 2048, maxHeight: 2048, formats: ["png", "jpeg", "webp"] };
  }

  estimateCost(req: Pick<ImageRequest, "model" | "width" | "height" | "steps">): number {
    const fn = PRICING[req.model];
    const steps = req.steps ?? DEFAULT_STEPS[req.model] ?? 25;
    return fn ? fn(req.width, req.height, steps) : 0.02;
  }

  generate(req: ImageRequest, ctx: CallContext): Promise<ImageResult> {
    return this.run(req, [], ctx);
  }

  generateWithReferences(req: ImageRequest & { references: { data: Buffer; mime: string }[] }, ctx: CallContext): Promise<ImageResult> {
    if (!this.capabilities(req.model).referenceImages) return this.run(req, [], ctx);
    return this.run(req, req.references, ctx);
  }

  private async run(req: ImageRequest, references: { data: Buffer; mime: string }[], ctx: CallContext): Promise<ImageResult> {
    const steps = req.steps ?? DEFAULT_STEPS[req.model];
    const body: Record<string, unknown> = {
      prompt: req.prompt,
      width: req.width,
      height: req.height,
      ...(steps ? { num_inference_steps: steps } : {}),
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
      ...(req.negativePrompt && this.capabilities(req.model).negativePrompt ? { negative_prompt: req.negativePrompt } : {}),
      ...(req.format !== "png" ? { output_format: req.format } : {}),
    };
    if (references.length === 1) body.image = `data:${references[0].mime};base64,${references[0].data.toString("base64")}`;
    else if (references.length > 1) body.images = references.map((r) => `data:${r.mime};base64,${r.data.toString("base64")}`);

    const res = await fetchWithRetry(
      `${this.opts.baseUrl}/v1/inference/${req.model}`,
      { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}`, "x-idempotency-key": ctx.idempotencyKey }, body: JSON.stringify(body) },
      { timeoutMs: this.opts.timeoutMs, maxRetries: this.opts.maxRetries, signal: ctx.signal, billed: true, label: `image:${req.model}` },
    );
    const json = (await res.json()) as InferenceResponse;
    const src = json.images?.[0] ?? json.image_url;
    if (!src) throw new ProviderError("image: response contained no image");
    let data: Buffer;
    let mime = `image/${req.format === "jpeg" ? "jpeg" : req.format}`;
    const m = src.match(/^data:([^;]+);base64,(.*)$/);
    if (m) {
      mime = m[1];
      data = Buffer.from(m[2], "base64");
    } else {
      const url = src.startsWith("http") ? src : `${this.opts.baseUrl}${src}`;
      const img = await fetchWithRetry(url, { headers: { authorization: `Bearer ${this.opts.apiKey}` } }, { timeoutMs: this.opts.timeoutMs, maxRetries: this.opts.maxRetries, signal: ctx.signal, billed: false, label: "image:download" });
      mime = img.headers.get("content-type") ?? mime;
      data = Buffer.from(await img.arrayBuffer());
    }
    return { data, mime, seed: json.seed ?? req.seed, usage: { units: 1, reportedCostUsd: json.inference_status?.cost } };
  }
}

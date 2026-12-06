import { log } from "../../log";
import { extractJson, fetchWithRetry } from "../http";
import type { CallContext, LLMJsonRequest, LLMProvider, ProviderUsage } from "../types";

interface Options {
  apiKey: string;
  baseUrl: string;
  model: string;
  inputPricePerMTok: number;
  outputPricePerMTok: number;
  timeoutMs: number;
  maxRetries: number;
}

interface ChatResponse {
  choices: { message: { content: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; estimated_cost?: number };
}

/** DeepInfra OpenAI-compatible chat completions with JSON output and schema validation. */
export class DeepInfraLLM implements LLMProvider {
  readonly id = "deepinfra";
  constructor(private readonly opts: Options) {}

  get model() {
    return this.opts.model;
  }

  estimateCost(inputTokens: number, outputTokens: number): number {
    return (inputTokens * this.opts.inputPricePerMTok + outputTokens * this.opts.outputPricePerMTok) / 1_000_000;
  }

  private async call(messages: { role: string; content: string }[], req: LLMJsonRequest<unknown>, ctx: CallContext) {
    const res = await fetchWithRetry(
      `${this.opts.baseUrl}/v1/openai/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}`, "x-idempotency-key": ctx.idempotencyKey },
        body: JSON.stringify({
          model: this.opts.model,
          messages,
          response_format: { type: "json_object" },
          max_tokens: req.maxOutputTokens,
          temperature: req.temperature ?? 0.4,
        }),
      },
      { timeoutMs: this.opts.timeoutMs, maxRetries: this.opts.maxRetries, signal: ctx.signal, billed: true, label: `llm:${req.task}` },
    );
    const body = (await res.json()) as ChatResponse;
    const content = body.choices?.[0]?.message?.content ?? "";
    const usage: ProviderUsage = {
      inputTokens: body.usage?.prompt_tokens,
      outputTokens: body.usage?.completion_tokens,
      reportedCostUsd: body.usage?.estimated_cost,
    };
    return { content, usage, finish: body.choices?.[0]?.finish_reason };
  }

  async generateJson<T>(req: LLMJsonRequest<T>, ctx: CallContext): Promise<{ data: T; usage: ProviderUsage }> {
    const messages = [
      { role: "system", content: `${req.system}\n\nRespond with a single JSON object only. No prose, no code fences.` },
      { role: "user", content: req.user },
    ];
    const first = await this.call(messages, req as LLMJsonRequest<unknown>, ctx);
    const usage = { ...first.usage };
    const attempt = (content: string) => {
      try {
        return req.schema.safeParse(extractJson(content));
      } catch (err) {
        return { success: false as const, error: { issues: [{ path: [], message: (err as Error).message }] } };
      }
    };
    let parsed = attempt(first.content);
    if (parsed.success) return { data: parsed.data, usage };

    // One repair round: show the model its validation errors.
    const issues = parsed.error.issues.slice(0, 20).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    log.warn("llm.repair", { task: req.task, finish: first.finish, issues: issues.slice(0, 500) });
    const second = await this.call(
      [...messages, { role: "assistant", content: first.content.slice(0, 60_000) }, { role: "user", content: `The JSON did not match the required schema:\n${issues}\nReturn the corrected, complete JSON object.` }],
      req as LLMJsonRequest<unknown>,
      { ...ctx, idempotencyKey: `${ctx.idempotencyKey}:repair` },
    );
    usage.inputTokens = (usage.inputTokens ?? 0) + (second.usage.inputTokens ?? 0);
    usage.outputTokens = (usage.outputTokens ?? 0) + (second.usage.outputTokens ?? 0);
    if (usage.reportedCostUsd !== undefined || second.usage.reportedCostUsd !== undefined) {
      usage.reportedCostUsd = (usage.reportedCostUsd ?? 0) + (second.usage.reportedCostUsd ?? 0);
    }
    parsed = attempt(second.content);
    if (parsed.success) return { data: parsed.data, usage };
    const err = new Error(`LLM ${req.task} output failed validation: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`) as Error & { usage?: ProviderUsage };
    err.usage = usage;
    throw err;
  }
}

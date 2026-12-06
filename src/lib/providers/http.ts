import { log } from "../log";
import { ProviderError, UnknownOutcomeError } from "./types";

export interface HttpOptions {
  timeoutMs: number;
  maxRetries: number;
  signal?: AbortSignal;
  /**
   * For billed requests, a timeout or dropped connection after the request was
   * sent means the outcome is unknown; those are never retried automatically.
   */
  billed: boolean;
  label: string;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true },
    );
  });

export function backoffMs(attempt: number, retryAfterHeader?: string | null): number {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader);
    if (Number.isFinite(secs)) return Math.min(60_000, secs * 1000);
    const date = Date.parse(retryAfterHeader);
    if (Number.isFinite(date)) return Math.min(60_000, Math.max(0, date - Date.now()));
  }
  const base = Math.min(30_000, 500 * 2 ** attempt);
  return base / 2 + Math.random() * (base / 2);
}

/**
 * fetch with timeout, cancellation, bounded exponential backoff and
 * rate-limit handling. Retries only when the provider has clearly not
 * processed the request (429, 502/503, connection refused).
 */
export async function fetchWithRetry(url: string, init: RequestInit, opts: HttpOptions): Promise<Response> {
  let attempt = 0;
  for (;;) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("aborted");
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal });
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const e = err as Error & { cause?: { code?: string } };
      const code = e.cause?.code ?? "";
      const neverSent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(code);
      if (!neverSent && opts.billed) {
        log.warn("provider.unknown_outcome", { label: opts.label, error: e.message, code, ms: Date.now() - started });
        throw new UnknownOutcomeError(`${opts.label}: request outcome unknown (${timeout.aborted ? "timeout" : e.message})`);
      }
      if (attempt >= opts.maxRetries) throw new ProviderError(`${opts.label}: ${e.message}`, undefined, true);
      const wait = backoffMs(attempt);
      log.warn("provider.retry", { label: opts.label, attempt, waitMs: Math.round(wait), error: e.message });
      await sleep(wait, opts.signal);
      attempt++;
      continue;
    }

    if (res.ok) {
      log.debug("provider.ok", { label: opts.label, status: res.status, ms: Date.now() - started });
      return res;
    }
    const body = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 529;
    if (!retryable || attempt >= opts.maxRetries) {
      throw new ProviderError(`${opts.label}: HTTP ${res.status} ${body.slice(0, 500)}`, res.status, retryable);
    }
    const wait = backoffMs(attempt, res.headers.get("retry-after"));
    log.warn("provider.retry", { label: opts.label, attempt, status: res.status, waitMs: Math.round(wait) });
    await sleep(wait, opts.signal);
    attempt++;
  }
}

/** Extracts a JSON object from an LLM reply, tolerating code fences and leading prose. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error("Response did not contain a JSON object");
  }
}

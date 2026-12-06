import { ZodError, type ZodTypeAny, type z } from "zod";
import { log } from "../log";
import { PathTraversalError } from "../storage/assetStorage";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), { ...init, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(init.headers ?? {}) } });
}

export function notFound(what = "Not found"): never {
  throw new HttpError(404, what);
}

/** Wraps a route handler with uniform error handling. Internal errors never leak stack traces. */
export function handler<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      return await fn(req, ctx);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, details: err.details }, { status: err.status });
      if (err instanceof ZodError) return json({ error: "Invalid request", details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, { status: 400 });
      if (err instanceof PathTraversalError) return json({ error: "Invalid path" }, { status: 400 });
      log.error("api.error", { url: req.url, method: req.method, error: (err as Error).message, stack: (err as Error).stack?.split("\n").slice(0, 5).join(" | ") });
      return json({ error: "Internal server error" }, { status: 500 });
    }
  };
}

export async function body<S extends ZodTypeAny>(req: Request, schema: S, maxBytes = 1_000_000): Promise<z.infer<S>> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new HttpError(413, "Request body too large");
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "Request body too large");
  let data: unknown = {};
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Body must be JSON");
    }
  }
  return schema.parse(data);
}

const ID_RE = /^[a-z]{2,4}_[a-z0-9]{6,40}$|^[a-z0-9_]{1,80}$/;

/** Route params are user input; only accept well-formed ids. */
export async function idParam(params: Promise<{ id: string }>): Promise<string> {
  const { id } = await params;
  if (!ID_RE.test(id)) throw new HttpError(400, "Invalid id");
  return id;
}

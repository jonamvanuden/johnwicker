import path from "node:path";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  return n;
}

function str(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? fallback : raw;
}

export type ProviderKind = "deepinfra" | "mock";

function providerKind(name: string): ProviderKind {
  const explicit = process.env[name];
  if (explicit === "deepinfra" || explicit === "mock") return explicit;
  return process.env.DEEPINFRA_API_KEY ? "deepinfra" : "mock";
}

/**
 * Server-side configuration. Never import this from client components:
 * it carries provider credentials.
 */
export function getConfig() {
  const dataDir = path.resolve(str("STOPSLOP_DATA_DIR", "./data"));
  return {
    dataDir,
    dbPath: path.join(dataDir, "stopslop.db"),
    assetsDir: path.join(dataDir, "assets"),
    rendersDir: path.join(dataDir, "renders"),
    deepinfra: {
      apiKey: process.env.DEEPINFRA_API_KEY ?? "",
      baseUrl: str("DEEPINFRA_BASE_URL", "https://api.deepinfra.com"),
    },
    providers: {
      llm: providerKind("LLM_PROVIDER"),
      image: providerKind("IMAGE_PROVIDER"),
      speech: providerKind("SPEECH_PROVIDER"),
      alignment: providerKind("ALIGNMENT_PROVIDER"),
    },
    llm: {
      model: str("LLM_MODEL", "Qwen/Qwen3-235B-A22B-Instruct-2507"),
      inputPricePerMTok: num("LLM_INPUT_PRICE_PER_MTOK", 0.13),
      outputPricePerMTok: num("LLM_OUTPUT_PRICE_PER_MTOK", 0.6),
    },
    image: {
      model: str("IMAGE_MODEL", "black-forest-labs/FLUX-1-schnell"),
      concurrency: num("IMAGE_CONCURRENCY", 4),
    },
    speech: {
      model: str("SPEECH_MODEL", "Qwen/Qwen3-TTS"),
      pricePerMChar: num("SPEECH_PRICE_PER_MCHAR", 20),
    },
    alignment: {
      model: str("ALIGNMENT_MODEL", "openai/whisper-large-v3-turbo"),
      pricePerMinute: num("ALIGNMENT_PRICE_PER_MINUTE", 0.0002),
    },
    limits: {
      maxScriptChars: num("MAX_SCRIPT_CHARS", 60_000),
      maxUploadBytes: num("MAX_UPLOAD_BYTES", 25 * 1024 * 1024),
      renderConcurrency: num("RENDER_CONCURRENCY", 1),
      providerTimeoutMs: num("PROVIDER_TIMEOUT_MS", 120_000),
      /** LLM calls generate long JSON and need more time than media calls. */
      llmTimeoutMs: num("LLM_TIMEOUT_MS", 300_000),
      providerMaxRetries: num("PROVIDER_MAX_RETRIES", 4),
    },
    worker: {
      pollMs: num("WORKER_POLL_MS", 1000),
      leaseMs: num("JOB_LEASE_MS", 60_000),
    },
  };
}

export type AppConfig = ReturnType<typeof getConfig>;

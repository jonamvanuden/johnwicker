import { getConfig } from "../lib/config";
import { getDb } from "../lib/db";
import { log } from "../lib/log";
import { ensureBuiltinStyles } from "../lib/repo/styles";
import { Worker } from "./runner";

/**
 * Persistent background worker. Run as its own process (systemd unit or
 * Docker service) next to the web server; both share the SQLite database
 * (WAL mode) and the asset directory.
 */
async function main() {
  const cfg = getConfig();
  getDb();
  ensureBuiltinStyles();
  const { renderJob } = await import("../lib/render/renderService");
  const worker = new Worker({ handleRender: renderJob, renderConcurrency: cfg.limits.renderConcurrency, generationConcurrency: Number(process.env.WORKER_GENERATION_CONCURRENCY ?? 2) });
  worker.start();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info("worker.shutdown", { signal });
    const timeout = setTimeout(() => process.exit(1), 30_000);
    await worker.stop();
    clearTimeout(timeout);
    getDb().close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.error("worker.fatal", { error: (err as Error).message, stack: (err as Error).stack });
  process.exit(1);
});

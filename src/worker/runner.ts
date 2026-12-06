import os from "node:os";
import crypto from "node:crypto";
import { getConfig } from "../lib/config";
import { getDb, now } from "../lib/db";
import { claimNextJob, finishJob, heartbeat, type JobRecord, type JobTable } from "../lib/jobs/queue";
import { log } from "../lib/log";
import { CancelledError } from "../lib/pipeline/context";
import { handlePipelineError, regenerateNarrationSection, regenerateSceneImage, redirect, refreshTail, runPipeline, type JobRuntime } from "../lib/pipeline/orchestrator";
import { emit } from "../lib/repo/events";

export const SHUTDOWN = "shutdown";

export class Worker {
  readonly id = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString("hex")}`;
  private running = new Map<string, { job: JobRecord; table: JobTable; controller: AbortController; promise: Promise<void> }>();
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private readonly cfg = getConfig();

  constructor(private readonly opts: { generationConcurrency?: number; renderConcurrency?: number; handleRender?: (job: JobRecord, rt: JobRuntime & { progress(p: number): void }) => Promise<void> } = {}) {}

  start() {
    log.info("worker.start", { id: this.id });
    const tick = () => {
      if (this.stopped) return;
      try {
        this.poll();
      } catch (err) {
        log.error("worker.poll_failed", { error: (err as Error).message });
      }
      this.timer = setTimeout(tick, this.cfg.worker.pollMs);
    };
    tick();
  }

  /** Claims and starts jobs up to the configured concurrency. Returns the started jobs (used by tests). */
  poll(): JobRecord[] {
    const started: JobRecord[] = [];
    const genRunning = [...this.running.values()].filter((r) => r.table === "generation_jobs").length;
    if (genRunning < (this.opts.generationConcurrency ?? 2)) {
      const job = claimNextJob("generation_jobs", this.id, this.cfg.worker.leaseMs);
      if (job) started.push(this.launch(job, "generation_jobs"));
    }
    if (this.opts.handleRender) {
      const job = claimNextJob("render_jobs", this.id, this.cfg.worker.leaseMs, { maxRunning: this.opts.renderConcurrency ?? this.cfg.limits.renderConcurrency });
      if (job) started.push(this.launch(job, "render_jobs"));
    }
    return started;
  }

  private launch(job: JobRecord, table: JobTable): JobRecord {
    const controller = new AbortController();
    let progress: number | undefined;
    const beat = () => {
      const r = heartbeat(table, job.id, this.id, this.cfg.worker.leaseMs, progress);
      if (r !== "ok" && !controller.signal.aborted) {
        log.warn("worker.job_interrupted", { jobId: job.id, reason: r });
        controller.abort(new CancelledError(r === "lost" ? "Lease lost" : "Cancellation requested"));
      }
    };
    const interval = setInterval(beat, Math.max(1000, this.cfg.worker.leaseMs / 3));
    const rt: JobRuntime & { progress(p: number): void } = {
      signal: controller.signal,
      heartbeat: () => {
        if (controller.signal.aborted) throw controller.signal.reason instanceof Error ? controller.signal.reason : new CancelledError();
      },
      progress: (p) => {
        progress = p;
      },
    };
    log.info("worker.job_start", { jobId: job.id, kind: job.kind, table, projectId: job.projectId, attempt: job.attempts });

    const promise = (async () => {
      try {
        if (table === "render_jobs") await this.opts.handleRender!(job, rt);
        else await this.dispatch(job, rt);
        finishJob(table, job.id, this.id, "completed");
      } catch (err) {
        const reason = controller.signal.reason as Error | undefined;
        if (reason?.message === SHUTDOWN) {
          // Hand the job back; another worker (or this one after restart) resumes from checkpoints.
          getDb().run(`UPDATE ${table} SET status = 'queued', claimed_by = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND claimed_by = ?`, now(), job.id, this.id);
        } else if (err instanceof CancelledError || controller.signal.aborted) {
          finishJob(table, job.id, this.id, "cancelled", (err as Error).message);
        } else {
          finishJob(table, job.id, this.id, "failed", (err as Error).message?.slice(0, 2000));
          log.error("worker.job_failed", { jobId: job.id, kind: job.kind, error: (err as Error).message });
        }
      } finally {
        clearInterval(interval);
        this.running.delete(job.id);
      }
    })();
    this.running.set(job.id, { job, table, controller, promise });
    return job;
  }

  private async dispatch(job: JobRecord, rt: JobRuntime) {
    const pid = job.projectId;
    const p = job.payload as Record<string, unknown>;
    const guarded = async (fn: () => Promise<void>, stage?: string) => {
      try {
        await fn();
      } catch (err) {
        if ((rt.signal.reason as Error | undefined)?.message === SHUTDOWN) throw err;
        // runPipeline records its own failures; for scene-level work, report without failing the project.
        if (job.kind !== "pipeline" && !(err instanceof CancelledError)) emit(pid, "error", `${job.kind} failed: ${(err as Error).message.slice(0, 400)}`, { stage, payload: p });
        throw err;
      }
    };
    switch (job.kind) {
      case "pipeline":
        return guarded(() => runPipeline(pid, rt));
      case "regenerate_image":
        return guarded(() => regenerateSceneImage(pid, String(p.sceneId), rt, p.prompt === undefined ? undefined : (p.prompt as string | null)));
      case "redirect_scene":
        return guarded(() => redirect(pid, String(p.sceneId), String(p.instruction ?? ""), rt));
      case "regenerate_narration":
        return guarded(() => regenerateNarrationSection(pid, Number(p.sectionIdx), rt));
      case "recompile":
        return guarded(() => refreshTail(pid, rt, ["TIMELINE_VALIDATION"]));
      default:
        handlePipelineError(pid, undefined, new Error(`Unknown job kind ${job.kind}`));
        throw new Error(`Unknown job kind ${job.kind}`);
    }
  }

  /** Waits until all running jobs finish (tests). */
  async drain() {
    while (this.running.size) await Promise.allSettled([...this.running.values()].map((r) => r.promise));
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    for (const r of this.running.values()) r.controller.abort(new Error(SHUTDOWN));
    await this.drain();
    log.info("worker.stopped", { id: this.id });
  }
}

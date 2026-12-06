import { getDb, json, now } from "../db";
import { newId } from "../ids";

/**
 * Persistent job queue with claims and leases. A worker claims a job by
 * writing its id and a lease expiry; it must heartbeat before the lease runs
 * out. Jobs whose lease expired (crashed worker) are re-claimed by the next
 * worker, which resumes from the last persisted checkpoint.
 */

export type JobTable = "generation_jobs" | "render_jobs";
export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type GenerationJobKind = "pipeline" | "regenerate_image" | "redirect_scene" | "regenerate_narration" | "recompile";

export interface JobRecord {
  id: string;
  projectId: string;
  kind: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  claimedBy: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  maxAttempts: number;
  cancelRequested: boolean;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  // render jobs only
  manifestId?: string;
  preset?: "final" | "preview";
  progress?: number;
  outputDir?: string | null;
}

interface JobRow {
  id: string;
  project_id: string;
  kind?: string;
  payload_json?: string;
  status: JobStatus;
  claimed_by: string | null;
  lease_expires_at: number | null;
  attempts: number;
  max_attempts: number;
  cancel_requested: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  manifest_id?: string;
  preset?: "final" | "preview";
  progress?: number;
  output_dir?: string | null;
}

function toJob(r: JobRow): JobRecord {
  return {
    id: r.id,
    projectId: r.project_id,
    kind: r.kind ?? "render",
    payload: json(r.payload_json, {}),
    status: r.status,
    claimedBy: r.claimed_by,
    leaseExpiresAt: r.lease_expires_at,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    cancelRequested: !!r.cancel_requested,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    manifestId: r.manifest_id,
    preset: r.preset,
    progress: r.progress,
    outputDir: r.output_dir,
  };
}

export function enqueueGenerationJob(projectId: string, kind: GenerationJobKind, payload: Record<string, unknown> = {}): JobRecord {
  const db = getDb();
  return db.tx(() => {
    if (kind === "pipeline") {
      const active = db.get<JobRow>("SELECT * FROM generation_jobs WHERE project_id = ? AND kind = 'pipeline' AND status IN ('queued','running') AND cancel_requested = 0", projectId);
      if (active) return toJob(active);
    }
    const id = newId("job");
    const ts = now();
    db.run("INSERT INTO generation_jobs (id, project_id, kind, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)", id, projectId, kind, JSON.stringify(payload), ts, ts);
    return toJob(db.get<JobRow>("SELECT * FROM generation_jobs WHERE id = ?", id)!);
  });
}

export function enqueueRenderJob(projectId: string, manifestId: string, preset: "final" | "preview"): JobRecord {
  const db = getDb();
  return db.tx(() => {
    const active = db.get<JobRow>("SELECT * FROM render_jobs WHERE project_id = ? AND preset = ? AND status IN ('queued','running') AND cancel_requested = 0", projectId, preset);
    if (active) return toJob(active);
    const id = newId("rnd");
    const ts = now();
    db.run("INSERT INTO render_jobs (id, project_id, manifest_id, preset, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)", id, projectId, manifestId, preset, ts, ts);
    return toJob(db.get<JobRow>("SELECT * FROM render_jobs WHERE id = ?", id)!);
  });
}

/** Atomically claims the oldest runnable job, including jobs whose lease has expired. */
export function claimNextJob(table: JobTable, workerId: string, leaseMs: number, opts: { maxRunning?: number } = {}): JobRecord | undefined {
  const db = getDb();
  return db.tx(() => {
    const t = Date.now();
    // Expired leases whose attempts are exhausted are failed rather than retried forever.
    db.run(`UPDATE ${table} SET status = 'failed', error = COALESCE(error, 'Lease expired too many times'), updated_at = ? WHERE status = 'running' AND lease_expires_at < ? AND attempts >= max_attempts`, now(), t);
    if (opts.maxRunning !== undefined) {
      const running = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE status = 'running' AND lease_expires_at >= ?`, t)?.n ?? 0;
      if (running >= opts.maxRunning) return undefined;
    }
    const row = db.get<JobRow>(
      `SELECT * FROM ${table}
        WHERE (status = 'queued' OR (status = 'running' AND lease_expires_at < ?))
          AND cancel_requested = 0
          ${table === "generation_jobs" ? "AND project_id NOT IN (SELECT project_id FROM generation_jobs WHERE status = 'running' AND lease_expires_at >= " + t + ")" : ""}
        ORDER BY created_at ASC LIMIT 1`,
      t,
    );
    if (!row) return undefined;
    const attempt = row.attempts + 1;
    db.run(`UPDATE ${table} SET status = 'running', claimed_by = ?, lease_expires_at = ?, attempts = ?, updated_at = ? WHERE id = ?`, workerId, t + leaseMs, attempt, now(), row.id);
    db.run("INSERT INTO job_attempts (id, job_id, job_table, attempt, worker_id, status, started_at) VALUES (?, ?, ?, ?, ?, 'running', ?)", newId("att"), row.id, table, attempt, workerId, now());
    return toJob(db.get<JobRow>(`SELECT * FROM ${table} WHERE id = ?`, row.id)!);
  });
}

/** Extends the lease. Returns "lost" if another worker took over, "cancel" if cancellation was requested. */
export function heartbeat(table: JobTable, jobId: string, workerId: string, leaseMs: number, progress?: number): "ok" | "lost" | "cancel" {
  const db = getDb();
  return db.tx(() => {
    const row = db.get<JobRow>(`SELECT * FROM ${table} WHERE id = ?`, jobId);
    if (!row || row.claimed_by !== workerId || row.status !== "running") return "lost";
    if (progress !== undefined && table === "render_jobs") db.run("UPDATE render_jobs SET progress = ? WHERE id = ?", progress, jobId);
    db.run(`UPDATE ${table} SET lease_expires_at = ?, updated_at = ? WHERE id = ?`, Date.now() + leaseMs, now(), jobId);
    return row.cancel_requested ? "cancel" : "ok";
  });
}

export function finishJob(table: JobTable, jobId: string, workerId: string, status: "completed" | "failed" | "cancelled", error?: string, extra: { outputDir?: string } = {}) {
  const db = getDb();
  db.tx(() => {
    db.run(`UPDATE ${table} SET status = ?, error = ?, lease_expires_at = NULL, updated_at = ? ${table === "render_jobs" && extra.outputDir ? ", output_dir = ?, progress = 1" : ""} WHERE id = ? AND claimed_by = ?`, ...([status, error ?? null, now(), ...(table === "render_jobs" && extra.outputDir ? [extra.outputDir] : []), jobId, workerId] as string[]));
    db.run("UPDATE job_attempts SET status = ?, error = ?, finished_at = ? WHERE job_id = ? AND worker_id = ? AND finished_at IS NULL", status, error ?? null, now(), jobId, workerId);
  });
}

/** Requests cancellation of all active jobs of a project. Queued jobs are cancelled immediately. */
export function requestCancel(projectId: string, table: JobTable = "generation_jobs") {
  const db = getDb();
  db.tx(() => {
    db.run(`UPDATE ${table} SET status = 'cancelled', updated_at = ? WHERE project_id = ? AND status = 'queued'`, now(), projectId);
    db.run(`UPDATE ${table} SET cancel_requested = 1, updated_at = ? WHERE project_id = ? AND status = 'running'`, now(), projectId);
  });
}

export function listJobs(projectId: string, table: JobTable = "generation_jobs", limit = 50): JobRecord[] {
  return getDb().all<JobRow>(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`, projectId, limit).map(toJob);
}

export function getJob(table: JobTable, id: string): JobRecord | undefined {
  const r = getDb().get<JobRow>(`SELECT * FROM ${table} WHERE id = ?`, id);
  return r ? toJob(r) : undefined;
}

export function hasActiveJob(projectId: string, table: JobTable = "generation_jobs"): boolean {
  return !!getDb().get(`SELECT 1 FROM ${table} WHERE project_id = ? AND status IN ('queued','running')`, projectId);
}

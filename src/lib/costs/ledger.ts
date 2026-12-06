import { getDb, now } from "../db";
import { newId } from "../ids";
import { log } from "../log";
import { UnknownOutcomeError, type ProviderUsage } from "../providers/types";

export class BudgetExceededError extends Error {
  constructor(
    readonly projectId: string,
    readonly committedUsd: number,
    readonly requestedUsd: number,
    readonly budgetUsd: number,
  ) {
    super(`Budget exceeded: $${committedUsd.toFixed(4)} committed + $${requestedUsd.toFixed(4)} requested > $${budgetUsd.toFixed(2)} limit`);
    this.name = "BudgetExceededError";
  }
}

export interface ReservationInput {
  projectId: string;
  sceneId?: string | null;
  provider: string;
  model: string;
  requestType: "llm" | "image" | "speech" | "alignment" | "video";
  estimateUsd: number;
  /**
   * Identifies the logical request (e.g. "prj_x:image:img_seg_004:v2"). Each
   * attempt gets its own idempotency key derived from it.
   */
  logicalKey: string;
}

export interface UsageRow {
  id: string;
  project_id: string;
  scene_id: string | null;
  provider: string;
  model: string;
  request_type: string;
  logical_key: string;
  idempotency_key: string;
  status: "reserved" | "succeeded" | "failed" | "unknown" | "released";
  estimated_cost_usd: number;
  actual_cost_usd: number | null;
  cost_confirmed: number;
  input_tokens: number | null;
  output_tokens: number | null;
  units: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

/** Money already spent or at risk: settled costs, unknown outcomes and live reservations. */
export function committedSpend(projectId: string): number {
  const row = getDb().get<{ total: number | null }>(
    `SELECT SUM(CASE WHEN status IN ('succeeded','unknown') THEN COALESCE(actual_cost_usd, estimated_cost_usd)
                     WHEN status = 'reserved' THEN estimated_cost_usd ELSE 0 END) AS total
       FROM usage_records WHERE project_id = ?`,
    projectId,
  );
  return row?.total ?? 0;
}

/**
 * Reserves estimated cost before dispatching a paid request. Throws
 * BudgetExceededError if the reservation would exceed the project budget,
 * and UnknownOutcomeError if an earlier attempt of the same logical request
 * may have been processed by the provider (status "unknown", or "reserved"
 * left behind by a crashed worker). Such requests are never resubmitted
 * blindly; the user resolves them first.
 */
export function reserve(input: ReservationInput): { id: string; idempotencyKey: string } {
  const db = getDb();
  return db.tx(() => {
    const last = db.get<UsageRow>("SELECT * FROM usage_records WHERE logical_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", input.logicalKey);
    if (last && (last.status === "unknown" || last.status === "reserved")) {
      if (last.status === "reserved") db.run("UPDATE usage_records SET status = 'unknown', error = 'Interrupted while in flight', updated_at = ? WHERE id = ?", now(), last.id);
      throw new UnknownOutcomeError(`A previous ${input.requestType} request (${input.logicalKey}) has an unknown outcome; resolve it in the cost ledger before retrying`);
    }
    const project = db.get<{ budget_usd: number }>("SELECT budget_usd FROM projects WHERE id = ?", input.projectId);
    if (!project) throw new Error(`Project ${input.projectId} not found`);
    const committed = committedSpend(input.projectId);
    if (input.estimateUsd > 0 && committed + input.estimateUsd > project.budget_usd + 1e-9) {
      throw new BudgetExceededError(input.projectId, committed, input.estimateUsd, project.budget_usd);
    }
    const attempt = (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM usage_records WHERE logical_key = ?", input.logicalKey)?.n ?? 0) + 1;
    const id = newId("use");
    const idempotencyKey = `${input.logicalKey}#${attempt}`;
    const ts = now();
    db.run(
      `INSERT INTO usage_records (id, project_id, scene_id, provider, model, request_type, logical_key, idempotency_key, status, estimated_cost_usd, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`,
      id,
      input.projectId,
      input.sceneId ?? null,
      input.provider,
      input.model,
      input.requestType,
      input.logicalKey,
      idempotencyKey,
      input.estimateUsd,
      ts,
      ts,
    );
    return { id, idempotencyKey };
  });
}

export function settle(id: string, usage: ProviderUsage, fallbackCostUsd?: number) {
  const confirmed = usage.reportedCostUsd !== undefined && usage.reportedCostUsd !== null;
  const actual = confirmed ? usage.reportedCostUsd! : (fallbackCostUsd ?? null);
  getDb().run(
    `UPDATE usage_records SET status = 'succeeded', actual_cost_usd = ?, cost_confirmed = ?, input_tokens = ?, output_tokens = ?, units = ?, updated_at = ? WHERE id = ?`,
    actual,
    confirmed ? 1 : 0,
    usage.inputTokens ?? null,
    usage.outputTokens ?? null,
    usage.units ?? null,
    now(),
    id,
  );
}

export function markFailed(id: string, error: string, usage?: ProviderUsage) {
  // A failed request that still consumed tokens (e.g. an LLM reply that failed validation) is billed.
  const billed = usage && (usage.inputTokens || usage.reportedCostUsd);
  getDb().run(
    `UPDATE usage_records SET status = ?, error = ?, actual_cost_usd = ?, cost_confirmed = ?, input_tokens = ?, output_tokens = ?, updated_at = ? WHERE id = ?`,
    billed ? "succeeded" : "failed",
    error.slice(0, 2000),
    usage?.reportedCostUsd ?? null,
    usage?.reportedCostUsd !== undefined ? 1 : 0,
    usage?.inputTokens ?? null,
    usage?.outputTokens ?? null,
    now(),
    id,
  );
}

export function markUnknown(id: string, error: string) {
  getDb().run("UPDATE usage_records SET status = 'unknown', error = ?, updated_at = ? WHERE id = ?", error.slice(0, 2000), now(), id);
}

/** Lets the user acknowledge an unknown-outcome request so the work can be retried. */
export function resolveUnknown(id: string, outcome: "failed" | "succeeded", actualCostUsd?: number) {
  getDb().run(
    "UPDATE usage_records SET status = ?, actual_cost_usd = COALESCE(?, actual_cost_usd), updated_at = ? WHERE id = ? AND status = 'unknown'",
    outcome,
    actualCostUsd ?? null,
    now(),
    id,
  );
}

/** Wraps a paid provider call: reserve → call → settle / fail / unknown. */
export async function billed<T extends { usage: ProviderUsage }>(input: ReservationInput, call: (idempotencyKey: string) => Promise<T>, fallbackCost?: (result: T) => number): Promise<T> {
  const r = reserve(input);
  try {
    const result = await call(r.idempotencyKey);
    settle(r.id, result.usage, fallbackCost ? fallbackCost(result) : input.estimateUsd);
    return result;
  } catch (err) {
    if (err instanceof UnknownOutcomeError) markUnknown(r.id, err.message);
    else {
      markFailed(r.id, (err as Error).message, (err as { usage?: ProviderUsage }).usage);
      log.warn("ledger.call_failed", { key: r.idempotencyKey, error: (err as Error).message.slice(0, 300) });
    }
    throw err;
  }
}

/** Records a paid call that is not tied to a project (voice previews). */
export async function billedSystem<T extends { usage: ProviderUsage }>(input: Omit<ReservationInput, "projectId">, call: (idempotencyKey: string) => Promise<T>): Promise<T> {
  const db = getDb();
  const id = newId("use");
  const key = `${input.logicalKey}#${Date.now()}`;
  const ts = now();
  db.run(
    `INSERT INTO usage_records (id, project_id, provider, model, request_type, logical_key, idempotency_key, status, estimated_cost_usd, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`,
    id, input.provider, input.model, input.requestType, input.logicalKey, key, input.estimateUsd, ts, ts,
  );
  try {
    const r = await call(key);
    settle(id, r.usage, input.estimateUsd);
    return r;
  } catch (err) {
    if (err instanceof UnknownOutcomeError) markUnknown(id, err.message);
    else markFailed(id, (err as Error).message);
    throw err;
  }
}

/** Unknown-outcome or orphaned requests that block retries until resolved. */
export function unresolvedRequests(projectId: string): UsageRow[] {
  return getDb().all<UsageRow>("SELECT * FROM usage_records WHERE project_id = ? AND status = 'unknown' ORDER BY created_at", projectId);
}

export interface CostSummary {
  budgetUsd: number;
  estimatedUsd: number;
  confirmedUsd: number;
  unconfirmedUsd: number;
  reservedUsd: number;
  unknownCount: number;
  committedUsd: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  byType: Record<string, { calls: number; estimatedUsd: number; actualUsd: number }>;
}

export function costSummary(projectId: string): CostSummary {
  const db = getDb();
  const rows = db.all<UsageRow>("SELECT * FROM usage_records WHERE project_id = ?", projectId);
  const project = db.get<{ budget_usd: number }>("SELECT budget_usd FROM projects WHERE id = ?", projectId);
  const s: CostSummary = { budgetUsd: project?.budget_usd ?? 0, estimatedUsd: 0, confirmedUsd: 0, unconfirmedUsd: 0, reservedUsd: 0, unknownCount: 0, committedUsd: committedSpend(projectId), calls: rows.length, inputTokens: 0, outputTokens: 0, byType: {} };
  for (const r of rows) {
    const t = (s.byType[r.request_type] ??= { calls: 0, estimatedUsd: 0, actualUsd: 0 });
    t.calls++;
    t.estimatedUsd += r.estimated_cost_usd;
    s.inputTokens += r.input_tokens ?? 0;
    s.outputTokens += r.output_tokens ?? 0;
    if (r.status === "reserved") s.reservedUsd += r.estimated_cost_usd;
    if (r.status === "unknown") s.unknownCount++;
    if (r.status === "succeeded") {
      s.estimatedUsd += r.estimated_cost_usd;
      t.actualUsd += r.actual_cost_usd ?? r.estimated_cost_usd;
      if (r.cost_confirmed) s.confirmedUsd += r.actual_cost_usd ?? 0;
      else s.unconfirmedUsd += r.actual_cost_usd ?? r.estimated_cost_usd;
    }
  }
  return s;
}

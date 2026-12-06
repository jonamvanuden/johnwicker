import { z } from "zod";
import { body, handler, HttpError, idParam, json } from "@/lib/api/http";
import { resolveUsage } from "@/lib/api/service";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Resolves a request whose billing outcome is unknown, so the work can be retried. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const input = await body(req, z.object({ outcome: z.enum(["failed", "succeeded"]), actualCostUsd: z.number().min(0).max(1000).optional() }));
  const row = getDb().get<{ project_id: string }>("SELECT project_id FROM usage_records WHERE id = ?", id);
  if (!row) throw new HttpError(404, "Usage record not found");
  resolveUsage(row.project_id, id, input.outcome, input.actualCostUsd);
  return json({ ok: true });
});

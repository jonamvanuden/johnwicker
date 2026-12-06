import { handler, json } from "@/lib/api/http";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handler(async () => {
  getDb().get("SELECT 1");
  const worker = getDb().get<{ t: string | null }>("SELECT MAX(updated_at) AS t FROM generation_jobs WHERE status = 'running'");
  return json({ ok: true, runningJobSince: worker?.t ?? null });
});

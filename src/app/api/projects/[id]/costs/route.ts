import { handler, idParam, json } from "@/lib/api/http";
import { costs } from "@/lib/api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => json(costs(await idParam(params))));

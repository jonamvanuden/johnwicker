import { handler, idParam, json } from "@/lib/api/http";
import { pause } from "@/lib/api/service";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => json({ project: pause(await idParam(params)) }));

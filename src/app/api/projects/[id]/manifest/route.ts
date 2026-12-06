import { handler, idParam, json } from "@/lib/api/http";
import { manifestFor } from "@/lib/api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export const GET = handler<Ctx>(async (req, { params }) => {
  const v = new URL(req.url).searchParams.get("version");
  return json(manifestFor(await idParam(params), v ? Number(v) : undefined));
});

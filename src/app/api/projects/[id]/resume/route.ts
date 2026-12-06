import { body, handler, idParam, json } from "@/lib/api/http";
import { ResumeBody } from "@/lib/api/schemas";
import { resume } from "@/lib/api/service";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const { approve } = await body(req, ResumeBody);
  return json(resume(id, approve), { status: 202 });
});

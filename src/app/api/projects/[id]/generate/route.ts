import { body, handler, idParam, json } from "@/lib/api/http";
import { GenerateBody } from "@/lib/api/schemas";
import { generate } from "@/lib/api/service";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const { fromStage } = await body(req, GenerateBody);
  return json(generate(id, fromStage), { status: 202 });
});

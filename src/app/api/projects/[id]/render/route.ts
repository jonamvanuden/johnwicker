import { body, handler, idParam, json } from "@/lib/api/http";
import { RenderBody } from "@/lib/api/schemas";
import { render } from "@/lib/api/service";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const { preset } = await body(req, RenderBody);
  return json(render(id, preset), { status: 202 });
});

import { body, handler, idParam, json } from "@/lib/api/http";
import { RedirectBody } from "@/lib/api/schemas";
import { sceneAction } from "@/lib/api/service";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const { instruction } = await body(req, RedirectBody);
  return json(sceneAction(id, "redirect_scene", { instruction }), { status: 202 });
});

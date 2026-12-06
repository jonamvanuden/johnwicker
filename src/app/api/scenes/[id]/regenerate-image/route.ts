import { body, handler, idParam, json } from "@/lib/api/http";
import { RegenerateImageBody } from "@/lib/api/schemas";
import { sceneAction } from "@/lib/api/service";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const { prompt } = await body(req, RegenerateImageBody);
  return json(sceneAction(id, "regenerate_image", prompt === undefined ? {} : { prompt }), { status: 202 });
});

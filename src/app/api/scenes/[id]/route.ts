import { body, handler, idParam, json } from "@/lib/api/http";
import { PatchSceneBody } from "@/lib/api/schemas";
import { patchScene } from "@/lib/api/service";
import { getScene, sceneHistory } from "@/lib/repo/scenes";
import { HttpError } from "@/lib/api/http";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const id = await idParam(params);
  const scene = getScene(id);
  if (!scene) throw new HttpError(404, "Scene not found");
  return json({ scene, history: sceneHistory(id) });
});

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  return json({ scene: patchScene(id, await body(req, PatchSceneBody)) });
});

import { body, handler, idParam, json } from "@/lib/api/http";
import { PatchProjectBody } from "@/lib/api/schemas";
import { deleteProject, patchProject, projectDetail } from "@/lib/api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => json(projectDetail(await idParam(params))));

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  return json({ project: patchProject(id, await body(req, PatchProjectBody, 400_000)) });
});

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  deleteProject(await idParam(params));
  return new Response(null, { status: 204 });
});

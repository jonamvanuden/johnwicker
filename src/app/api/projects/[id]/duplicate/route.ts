import { handler, idParam, json } from "@/lib/api/http";
import { projectSummary, requireProject } from "@/lib/api/service";
import { duplicateProject } from "@/lib/repo/projects";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const id = await idParam(params);
  requireProject(id);
  return json({ project: projectSummary(duplicateProject(id)) }, { status: 201 });
});

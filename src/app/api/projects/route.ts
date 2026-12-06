import { body, handler, json } from "@/lib/api/http";
import { CreateProjectBody } from "@/lib/api/schemas";
import { createFromBody, listProjectSummaries } from "@/lib/api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handler(async () => json({ projects: listProjectSummaries() }));

export const POST = handler(async (req) => {
  const input = await body(req, CreateProjectBody, 400_000);
  return json({ project: createFromBody(input) }, { status: 201 });
});

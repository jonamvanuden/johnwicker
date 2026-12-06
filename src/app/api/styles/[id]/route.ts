import { body, handler, HttpError, idParam, json } from "@/lib/api/http";
import { getStyleVersion, updateStyle } from "@/lib/repo/styles";
import { StyleDefinitionSchema } from "@/lib/styles/schema";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Export: returns the current definition (add ?download=1 for a file). */
export const GET = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const s = getStyleVersion(id);
  if (!s) throw new HttpError(404, "Style not found");
  const download = new URL(req.url).searchParams.get("download");
  return json({ id, version: s.version, definition: s.definition }, download ? { headers: { "content-disposition": `attachment; filename="${id}.style.json"` } } : {});
});

/** Edits create a new style version; existing projects keep the version they were made with. */
export const PATCH = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  if (!getStyleVersion(id)) throw new HttpError(404, "Style not found");
  const patch = await body(req, StyleDefinitionSchema.partial(), 200_000);
  return json({ style: updateStyle(id, patch) });
});

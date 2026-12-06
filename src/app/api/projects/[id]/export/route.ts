import fs from "node:fs";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { handler, HttpError, idParam, json } from "@/lib/api/http";
import { requireProject } from "@/lib/api/service";
import { listFiles, streamZip } from "@/lib/export/formats";
import { latestRenderDir } from "@/lib/render/renderService";
import { fileResponse } from "@/lib/api/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * GET                 → list of exported files
 * GET ?file=final.mp4 → download one file (Range supported)
 * GET ?format=zip     → the whole export bundle as a ZIP stream
 */
export const GET = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  const project = requireProject(id);
  const url = new URL(req.url);
  const preset = url.searchParams.get("preset") === "preview" ? "preview" : "final";
  const dir = latestRenderDir(id, preset);
  if (!dir || !fs.existsSync(dir)) throw new HttpError(404, "Nothing has been rendered yet");
  const files = listFiles(dir);
  const file = url.searchParams.get("file");
  if (file) {
    // Only files that exist in the export listing can be served (prevents traversal).
    if (!files.includes(path.normalize(file))) throw new HttpError(404, "File not found");
    return fileResponse(req, path.join(dir, path.normalize(file)), { download: path.basename(file) });
  }
  if (url.searchParams.get("format") === "zip") {
    const pass = new PassThrough();
    streamZip(pass, dir, files).then(() => pass.end(), (err) => pass.destroy(err));
    const name = `${project.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "video"}.zip`;
    return new Response(Readable.toWeb(pass) as ReadableStream, { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"` } });
  }
  return json({ preset, files: files.map((f) => ({ name: f, bytes: fs.statSync(path.join(dir, f)).size, url: `/api/projects/${id}/export?preset=${preset}&file=${encodeURIComponent(f)}` })), zipUrl: `/api/projects/${id}/export?preset=${preset}&format=zip` });
});

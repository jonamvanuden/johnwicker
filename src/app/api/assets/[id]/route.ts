import { handler, HttpError, idParam } from "@/lib/api/http";
import { fileResponse } from "@/lib/api/files";
import { getAsset } from "@/lib/repo/assets";
import { getProject } from "@/lib/repo/projects";
import { getStorage } from "@/lib/storage/assetStorage";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Serves a stored asset to the studio preview (Range requests supported). */
export const GET = handler<Ctx>(async (req, { params }) => {
  const asset = getAsset(await idParam(params));
  if (!asset || asset.status !== "ready" || !asset.filePath || !getProject(asset.projectId)) throw new HttpError(404, "Asset not found");
  return fileResponse(req, getStorage().localPath(asset.filePath), { contentType: asset.mime ?? undefined, immutable: true });
});

import { z } from "zod";
import { handler, HttpError, idParam, json } from "@/lib/api/http";
import { assetUrl, requireProject } from "@/lib/api/service";
import { getConfig } from "@/lib/config";
import { createAssetVersion, listAssets, storeAssetData } from "@/lib/repo/assets";
import { emit } from "@/lib/repo/events";
import { sniffMime } from "@/lib/storage/assetStorage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const id = await idParam(params);
  requireProject(id);
  return json({ assets: listAssets(id).map((a) => ({ ...a, filePath: undefined, url: a.status === "ready" ? assetUrl(a.id) : null })) });
});

const Fields = z.object({
  kind: z.enum(["music", "image", "reference"]),
  /** For kind=image: the scene image key to replace, e.g. img_seg_012. */
  key: z.string().regex(/^img_seg_\d{3,4}$/).optional(),
  source: z.string().trim().min(2).max(300),
  license: z.string().trim().min(2).max(300),
});

const ALLOWED: Record<string, string[]> = { music: ["audio/wav", "audio/mpeg"], image: ["image/png", "image/jpeg", "image/webp"], reference: ["image/png", "image/jpeg", "image/webp"] };

/** Uploads user media (music bed, replacement scene image, style reference image). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  requireProject(id);
  const max = getConfig().limits.maxUploadBytes;
  if (Number(req.headers.get("content-length") ?? 0) > max + 64_000) throw new HttpError(413, "File too large");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Missing file");
  if (file.size > max) throw new HttpError(413, "File too large");
  const fields = Fields.parse({ kind: form.get("kind"), key: form.get("key") ?? undefined, source: form.get("source"), license: form.get("license") });
  if (fields.kind === "image" && !fields.key) throw new HttpError(400, "key is required for scene images");
  const data = Buffer.from(await file.arrayBuffer());
  const mime = sniffMime(data);
  if (!mime || !ALLOWED[fields.kind].includes(mime)) throw new HttpError(415, `Unsupported file type for ${fields.kind}`);
  const key = fields.kind === "music" ? "music" : fields.kind === "image" ? fields.key! : `ref_${Date.now()}`;
  const asset = createAssetVersion({ projectId: id, key, type: "upload", source: "upload", license: `${fields.license} (source: ${fields.source})`, params: { originalName: file.name.slice(0, 200) } });
  const stored = await storeAssetData(asset.id, data, mime);
  emit(id, "asset.uploaded", `Uploaded ${fields.kind}${fields.key ? ` for ${fields.key}` : ""}`, { assetId: stored.id, key });
  return json({ asset: { ...stored, filePath: undefined, url: assetUrl(stored.id) } }, { status: 201 });
});

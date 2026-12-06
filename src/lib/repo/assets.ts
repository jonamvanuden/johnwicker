import { getDb, json, now } from "../db";
import { newId } from "../ids";
import { extensionFor, getStorage } from "../storage/assetStorage";

export type AssetType = "image" | "audio_segment" | "narration" | "video" | "upload" | "thumbnail" | "export";
export type AssetStatus = "pending" | "generating" | "ready" | "failed";

export interface AssetRow {
  id: string;
  project_id: string;
  scene_id: string | null;
  logical_key: string;
  version: number;
  type: AssetType;
  status: AssetStatus;
  file_path: string | null;
  mime: string | null;
  bytes: number | null;
  model: string | null;
  prompt: string | null;
  reference_asset_ids: string;
  params_json: string;
  request_hash: string | null;
  content_hash: string | null;
  cost_usd: number;
  source: string;
  license: string;
  illustrative: number;
  error: string | null;
  created_at: string;
}

export interface Asset {
  id: string;
  projectId: string;
  sceneId: string | null;
  key: string;
  version: number;
  type: AssetType;
  status: AssetStatus;
  filePath: string | null;
  mime: string | null;
  bytes: number | null;
  model: string | null;
  prompt: string | null;
  referenceAssetIds: string[];
  params: Record<string, unknown>;
  requestHash: string | null;
  contentHash: string | null;
  costUsd: number;
  source: string;
  license: string;
  illustrative: boolean;
  error: string | null;
  createdAt: string;
}

export function toAsset(r: AssetRow): Asset {
  return {
    id: r.id,
    projectId: r.project_id,
    sceneId: r.scene_id,
    key: r.logical_key,
    version: r.version,
    type: r.type,
    status: r.status,
    filePath: r.file_path,
    mime: r.mime,
    bytes: r.bytes,
    model: r.model,
    prompt: r.prompt,
    referenceAssetIds: json(r.reference_asset_ids, []),
    params: json(r.params_json, {}),
    requestHash: r.request_hash,
    contentHash: r.content_hash,
    costUsd: r.cost_usd,
    source: r.source,
    license: r.license,
    illustrative: !!r.illustrative,
    error: r.error,
    createdAt: r.created_at,
  };
}

export interface NewAsset {
  projectId: string;
  sceneId?: string | null;
  key: string;
  type: AssetType;
  model?: string | null;
  prompt?: string | null;
  referenceAssetIds?: string[];
  params?: Record<string, unknown>;
  requestHash?: string | null;
  source: string;
  license: string;
  illustrative?: boolean;
}

/** Creates a new version of a logical asset in "pending" state. Older versions are kept. */
export function createAssetVersion(a: NewAsset): Asset {
  const db = getDb();
  return db.tx(() => {
    const max = db.get<{ v: number | null }>("SELECT MAX(version) AS v FROM assets WHERE project_id = ? AND logical_key = ?", a.projectId, a.key)?.v ?? 0;
    const id = newId("ast");
    db.run(
      `INSERT INTO assets (id, project_id, scene_id, logical_key, version, type, status, model, prompt, reference_asset_ids, params_json, request_hash, source, license, illustrative, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      a.projectId,
      a.sceneId ?? null,
      a.key,
      max + 1,
      a.type,
      a.model ?? null,
      a.prompt ?? null,
      JSON.stringify(a.referenceAssetIds ?? []),
      JSON.stringify(a.params ?? {}),
      a.requestHash ?? null,
      a.source,
      a.license,
      a.illustrative ? 1 : 0,
      now(),
    );
    return getAsset(id)!;
  });
}

/** Persists the bytes immediately and marks the asset ready. */
export async function storeAssetData(assetId: string, data: Buffer, mime: string, costUsd = 0): Promise<Asset> {
  const asset = getAsset(assetId);
  if (!asset) throw new Error(`Asset ${assetId} not found`);
  const key = `${asset.projectId}/${asset.type}/${asset.key.replace(/[^a-zA-Z0-9_-]/g, "_")}.v${asset.version}.${extensionFor(mime)}`;
  const stored = await getStorage().put(key, data);
  getDb().run("UPDATE assets SET status = 'ready', file_path = ?, mime = ?, bytes = ?, content_hash = ?, cost_usd = ?, error = NULL WHERE id = ?", stored.key, mime, stored.bytes, stored.contentHash, costUsd, assetId);
  return getAsset(assetId)!;
}

export function markAsset(assetId: string, status: AssetStatus, error?: string) {
  getDb().run("UPDATE assets SET status = ?, error = ? WHERE id = ?", status, error ?? null, assetId);
}

export function getAsset(id: string): Asset | undefined {
  const r = getDb().get<AssetRow>("SELECT * FROM assets WHERE id = ?", id);
  return r ? toAsset(r) : undefined;
}

/** Latest version of each logical key (optionally only ready ones). */
export function latestAssets(projectId: string, opts: { readyOnly?: boolean; type?: AssetType } = {}): Map<string, Asset> {
  const rows = getDb().all<AssetRow>(
    `SELECT a.* FROM assets a
       JOIN (SELECT logical_key, MAX(version) AS v FROM assets WHERE project_id = ? ${opts.readyOnly ? "AND status = 'ready'" : ""} GROUP BY logical_key) m
         ON a.logical_key = m.logical_key AND a.version = m.v
      WHERE a.project_id = ? ${opts.type ? "AND a.type = ?" : ""}`,
    ...(opts.type ? [projectId, projectId, opts.type] : [projectId, projectId]),
  );
  return new Map(rows.map((r) => [r.logical_key, toAsset(r)]));
}

export function listAssets(projectId: string): Asset[] {
  return getDb().all<AssetRow>("SELECT * FROM assets WHERE project_id = ? ORDER BY logical_key, version DESC", projectId).map(toAsset);
}

/** Cache lookup: an identical, successful request anywhere in the project. */
export function findByRequestHash(projectId: string, requestHash: string): Asset | undefined {
  const r = getDb().get<AssetRow>("SELECT * FROM assets WHERE project_id = ? AND request_hash = ? AND status = 'ready' ORDER BY created_at DESC LIMIT 1", projectId, requestHash);
  return r ? toAsset(r) : undefined;
}

/** Asset ids referenced by any stored manifest; these must never be deleted. */
export function referencedAssetIds(projectId: string): Set<string> {
  const ids = new Set<string>();
  for (const r of getDb().all<{ manifest_json: string }>("SELECT manifest_json FROM timeline_manifests WHERE project_id = ?", projectId)) {
    const m = JSON.parse(r.manifest_json) as { assets?: Record<string, unknown> };
    for (const id of Object.keys(m.assets ?? {})) ids.add(id);
  }
  return ids;
}

export async function deleteAssetIfUnreferenced(assetId: string): Promise<boolean> {
  const a = getAsset(assetId);
  if (!a) return false;
  if (referencedAssetIds(a.projectId).has(assetId)) return false;
  if (a.filePath) await getStorage().remove(a.filePath);
  getDb().run("DELETE FROM assets WHERE id = ?", assetId);
  return true;
}

import { getDb, json, now } from "../db";
import type { PipelineStage } from "../domain/states";
import { newId } from "../ids";
import type { Manifest } from "../manifest/schema";
import { RENDERER_VERSION } from "../manifest/schema";

// ---- Stage checkpoints ---------------------------------------------------

export interface Checkpoint<T = unknown> {
  stage: PipelineStage;
  inputHash: string;
  output: T;
  completedAt: string;
}

export function getCheckpoint<T>(projectId: string, stage: PipelineStage): Checkpoint<T> | undefined {
  const r = getDb().get<{ stage: PipelineStage; input_hash: string; output_json: string; completed_at: string }>("SELECT * FROM stage_checkpoints WHERE project_id = ? AND stage = ?", projectId, stage);
  return r ? { stage: r.stage, inputHash: r.input_hash, output: JSON.parse(r.output_json) as T, completedAt: r.completed_at } : undefined;
}

export function saveCheckpoint(projectId: string, stage: PipelineStage, inputHash: string, output: unknown) {
  getDb().run(
    `INSERT INTO stage_checkpoints (project_id, stage, input_hash, output_json, completed_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (project_id, stage) DO UPDATE SET input_hash = excluded.input_hash, output_json = excluded.output_json, completed_at = excluded.completed_at`,
    projectId,
    stage,
    inputHash,
    JSON.stringify(output),
    now(),
  );
}

export function clearCheckpoints(projectId: string, stages: PipelineStage[]) {
  for (const s of stages) getDb().run("DELETE FROM stage_checkpoints WHERE project_id = ? AND stage = ?", projectId, s);
}

export function listCheckpoints(projectId: string) {
  return getDb().all<{ stage: string; input_hash: string; completed_at: string }>("SELECT stage, input_hash, completed_at FROM stage_checkpoints WHERE project_id = ?", projectId);
}

// ---- Audio segments & word timestamps -------------------------------------

export interface AudioSegmentRecord {
  id: string;
  idx: number;
  text: string;
  inputHash: string;
  assetId: string | null;
  durationMs: number | null;
  startMs: number | null;
  status: "pending" | "ready" | "failed";
  error: string | null;
}

export function listAudioSegments(projectId: string): AudioSegmentRecord[] {
  return getDb()
    .all<{ id: string; idx: number; text: string; input_hash: string; asset_id: string | null; duration_ms: number | null; start_ms: number | null; status: AudioSegmentRecord["status"]; error: string | null }>(
      "SELECT * FROM audio_segments WHERE project_id = ? ORDER BY idx",
      projectId,
    )
    .map((r) => ({ id: r.id, idx: r.idx, text: r.text, inputHash: r.input_hash, assetId: r.asset_id, durationMs: r.duration_ms, startMs: r.start_ms, status: r.status, error: r.error }));
}

export function upsertAudioSegment(projectId: string, idx: number, text: string, inputHash: string): AudioSegmentRecord {
  const db = getDb();
  const existing = listAudioSegments(projectId).find((s) => s.idx === idx);
  if (existing && existing.inputHash === inputHash) return existing;
  if (existing) {
    db.run("UPDATE audio_segments SET text = ?, input_hash = ?, asset_id = NULL, duration_ms = NULL, start_ms = NULL, status = 'pending', error = NULL, updated_at = ? WHERE id = ?", text, inputHash, now(), existing.id);
  } else {
    db.run("INSERT INTO audio_segments (id, project_id, idx, text, input_hash, status, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)", newId("aud"), projectId, idx, text, inputHash, now());
  }
  return listAudioSegments(projectId).find((s) => s.idx === idx)!;
}

export function trimAudioSegments(projectId: string, count: number) {
  getDb().run("DELETE FROM audio_segments WHERE project_id = ? AND idx >= ?", projectId, count);
}

export function updateAudioSegment(id: string, patch: { assetId?: string; durationMs?: number; startMs?: number; status?: AudioSegmentRecord["status"]; error?: string | null }) {
  const db = getDb();
  const cur = db.get<{ asset_id: string | null; duration_ms: number | null; start_ms: number | null; status: string; error: string | null }>("SELECT * FROM audio_segments WHERE id = ?", id);
  if (!cur) throw new Error(`Audio segment ${id} not found`);
  db.run(
    "UPDATE audio_segments SET asset_id = ?, duration_ms = ?, start_ms = ?, status = ?, error = ?, updated_at = ? WHERE id = ?",
    patch.assetId ?? cur.asset_id,
    patch.durationMs ?? cur.duration_ms,
    patch.startMs ?? cur.start_ms,
    patch.status ?? cur.status,
    patch.error !== undefined ? patch.error : cur.error,
    now(),
    id,
  );
}

export interface WordTiming {
  idx: number;
  word: string;
  startMs: number;
  endMs: number;
  scriptWordIndex: number;
  confidence: number;
}

export function replaceWordTimestamps(projectId: string, words: WordTiming[]) {
  const db = getDb();
  db.tx(() => {
    db.run("DELETE FROM word_timestamps WHERE project_id = ?", projectId);
    const stmt = db.raw.prepare("INSERT INTO word_timestamps (project_id, idx, word, start_ms, end_ms, script_word_index, confidence) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const w of words) stmt.run(projectId, w.idx, w.word, w.startMs, w.endMs, w.scriptWordIndex, w.confidence);
  });
}

export function listWordTimestamps(projectId: string): WordTiming[] {
  return getDb()
    .all<{ idx: number; word: string; start_ms: number; end_ms: number; script_word_index: number; confidence: number }>("SELECT * FROM word_timestamps WHERE project_id = ? ORDER BY idx", projectId)
    .map((r) => ({ idx: r.idx, word: r.word, startMs: r.start_ms, endMs: r.end_ms, scriptWordIndex: r.script_word_index, confidence: r.confidence }));
}

// ---- Manifests -------------------------------------------------------------

export interface ManifestRecord {
  id: string;
  version: number;
  manifest: Manifest;
  createdAt: string;
}

export function saveManifest(projectId: string, manifest: Manifest): ManifestRecord {
  const db = getDb();
  return db.tx(() => {
    const max = db.get<{ v: number | null }>("SELECT MAX(version) AS v FROM timeline_manifests WHERE project_id = ?", projectId)?.v ?? 0;
    const id = newId("man");
    db.run("INSERT INTO timeline_manifests (id, project_id, version, schema_version, renderer_version, manifest_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, projectId, max + 1, manifest.schemaVersion, RENDERER_VERSION, JSON.stringify(manifest), now());
    return { id, version: max + 1, manifest, createdAt: now() };
  });
}

export function latestManifest(projectId: string): ManifestRecord | undefined {
  const r = getDb().get<{ id: string; version: number; manifest_json: string; created_at: string }>("SELECT * FROM timeline_manifests WHERE project_id = ? ORDER BY version DESC LIMIT 1", projectId);
  return r ? { id: r.id, version: r.version, manifest: JSON.parse(r.manifest_json), createdAt: r.created_at } : undefined;
}

export function getManifest(id: string): (ManifestRecord & { projectId: string }) | undefined {
  const r = getDb().get<{ id: string; project_id: string; version: number; manifest_json: string; created_at: string }>("SELECT * FROM timeline_manifests WHERE id = ?", id);
  return r ? { id: r.id, projectId: r.project_id, version: r.version, manifest: JSON.parse(r.manifest_json), createdAt: r.created_at } : undefined;
}

export function listManifests(projectId: string) {
  return getDb().all<{ id: string; version: number; created_at: string }>("SELECT id, version, created_at FROM timeline_manifests WHERE project_id = ? ORDER BY version DESC", projectId);
}

export { json };

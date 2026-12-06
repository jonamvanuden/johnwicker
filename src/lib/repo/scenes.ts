import { getDb, json, now } from "../db";
import type { DirectedSegment, StoryboardSegment } from "../domain/agentSchemas";
import { newId } from "../ids";

/**
 * A Scene is one storyboard segment plus its direction. Every change creates a
 * SceneVersion so users can return to previous storyboard states.
 */
export interface SceneRecord {
  id: string;
  projectId: string;
  idx: number;
  segment: StoryboardSegment;
  direction: DirectedSegment | null;
  locked: boolean;
  status: "planned" | "directed" | "ready" | "failed";
  version: number;
  error: string | null;
  updatedAt: string;
}

interface SceneRow {
  id: string;
  project_id: string;
  idx: number;
  segment_json: string;
  direction_json: string | null;
  locked: number;
  status: SceneRecord["status"];
  current_version: number;
  error: string | null;
  updated_at: string;
}

function toScene(r: SceneRow): SceneRecord {
  return {
    id: r.id,
    projectId: r.project_id,
    idx: r.idx,
    segment: JSON.parse(r.segment_json),
    direction: json(r.direction_json, null),
    locked: !!r.locked,
    status: r.status,
    version: r.current_version,
    error: r.error,
    updatedAt: r.updated_at,
  };
}

export function listScenes(projectId: string): SceneRecord[] {
  return getDb().all<SceneRow>("SELECT * FROM scenes WHERE project_id = ? ORDER BY idx", projectId).map(toScene);
}

export function getScene(id: string): SceneRecord | undefined {
  const r = getDb().get<SceneRow>("SELECT * FROM scenes WHERE id = ?", id);
  return r ? toScene(r) : undefined;
}

export function getSceneBySegment(projectId: string, segmentId: string): SceneRecord | undefined {
  return listScenes(projectId).find((s) => s.segment.id === segmentId);
}

function snapshot(sceneId: string, version: number, segment: StoryboardSegment, direction: DirectedSegment | null, reason: string) {
  getDb().run(
    "INSERT INTO scene_versions (id, scene_id, version, segment_json, direction_json, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    newId("scv"),
    sceneId,
    version,
    JSON.stringify(segment),
    direction ? JSON.stringify(direction) : null,
    reason,
    now(),
  );
}

/**
 * Replaces the storyboard. Locked scenes whose segment id still exists keep
 * their content; everything else is recreated.
 */
export function replaceStoryboard(projectId: string, segments: StoryboardSegment[]) {
  const db = getDb();
  db.tx(() => {
    const existing = new Map(listScenes(projectId).map((s) => [s.segment.id, s]));
    // Move existing rows out of the way of the (project_id, idx) unique constraint.
    db.run("UPDATE scenes SET idx = -idx - 1 WHERE project_id = ?", projectId);
    const keep = new Set<string>();
    segments.forEach((seg, idx) => {
      const prev = existing.get(seg.id);
      if (prev) {
        keep.add(prev.id);
        const segment = prev.locked ? prev.segment : seg;
        const changed = JSON.stringify(segment) !== JSON.stringify(prev.segment);
        const version = changed ? prev.version + 1 : prev.version;
        db.run("UPDATE scenes SET idx = ?, segment_json = ?, current_version = ?, direction_json = ?, status = ?, updated_at = ? WHERE id = ?", idx, JSON.stringify(segment), version, changed ? null : prev.direction ? JSON.stringify(prev.direction) : null, changed ? "planned" : prev.status, now(), prev.id);
        if (changed) snapshot(prev.id, version, segment, null, "storyboard regenerated");
      } else {
        const id = newId("scn");
        db.run("INSERT INTO scenes (id, project_id, idx, segment_json, status, current_version, updated_at) VALUES (?, ?, ?, ?, 'planned', 1, ?)", id, projectId, idx, JSON.stringify(seg), now());
        snapshot(id, 1, seg, null, "storyboard generated");
      }
    });
    for (const s of existing.values()) {
      if (!keep.has(s.id)) db.run("DELETE FROM scenes WHERE id = ?", s.id);
    }
  });
}

export function updateScene(id: string, patch: { segment?: StoryboardSegment; direction?: DirectedSegment | null; locked?: boolean; status?: SceneRecord["status"]; error?: string | null }, reason: string) {
  const db = getDb();
  db.tx(() => {
    const s = getScene(id);
    if (!s) throw new Error(`Scene ${id} not found`);
    const segment = patch.segment ?? s.segment;
    const direction = patch.direction !== undefined ? patch.direction : s.direction;
    const contentChanged = patch.segment !== undefined || patch.direction !== undefined;
    const version = contentChanged ? s.version + 1 : s.version;
    db.run(
      "UPDATE scenes SET segment_json = ?, direction_json = ?, locked = ?, status = ?, error = ?, current_version = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(segment),
      direction ? JSON.stringify(direction) : null,
      patch.locked !== undefined ? (patch.locked ? 1 : 0) : s.locked ? 1 : 0,
      patch.status ?? s.status,
      patch.error !== undefined ? patch.error : s.error,
      version,
      now(),
      id,
    );
    if (contentChanged) snapshot(id, version, segment, direction, reason);
  });
}

export function sceneHistory(id: string) {
  return getDb()
    .all<{ version: number; segment_json: string; direction_json: string | null; reason: string; created_at: string }>("SELECT * FROM scene_versions WHERE scene_id = ? ORDER BY version DESC", id)
    .map((r) => ({ version: r.version, segment: JSON.parse(r.segment_json) as StoryboardSegment, direction: json<DirectedSegment | null>(r.direction_json, null), reason: r.reason, createdAt: r.created_at }));
}

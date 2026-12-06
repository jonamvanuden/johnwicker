import { getDb, json, now } from "../db";

/**
 * Production events are persisted so the web server (SSE) can stream what the
 * separate worker process is doing, and so a reconnecting client can catch up.
 */
export interface ProjectEvent {
  id: number;
  projectId: string;
  type: string;
  message: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export function emit(projectId: string, type: string, message: string, data: Record<string, unknown> = {}) {
  getDb().run("INSERT INTO project_events (project_id, type, message, data_json, created_at) VALUES (?, ?, ?, ?, ?)", projectId, type, message, JSON.stringify(data), now());
}

export function eventsSince(projectId: string, afterId: number, limit = 500): ProjectEvent[] {
  return getDb()
    .all<{ id: number; project_id: string; type: string; message: string; data_json: string; created_at: string }>(
      "SELECT * FROM project_events WHERE project_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
      projectId,
      afterId,
      limit,
    )
    .map((r) => ({ id: r.id, projectId: r.project_id, type: r.type, message: r.message, data: json(r.data_json, {}), createdAt: r.created_at }));
}

export function latestEvents(projectId: string, limit = 200): ProjectEvent[] {
  const rows = getDb().all<{ id: number }>("SELECT id FROM project_events WHERE project_id = ? ORDER BY id DESC LIMIT ?", projectId, limit);
  const minId = rows.length ? rows[rows.length - 1].id - 1 : 0;
  return eventsSince(projectId, minId, limit);
}

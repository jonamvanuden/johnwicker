import { getDb, json, now } from "../db";
import type { ProjectStatus } from "../domain/states";
import { newId } from "../ids";
import { countWords } from "../timeline/script";
import { emit } from "./events";
import { getStyleVersion } from "./styles";

export interface ProjectSettings {
  approvals?: { storyboard?: boolean; assets?: boolean };
  narration?: { speed?: number; deliveryStyle?: string; emotionalIntensity?: number };
  allowScriptRewrite?: boolean;
  /** Target unique images per minute of narration. */
  imagesPerMinute?: number;
  imageResolution?: { width: number; height: number };
  seed?: number;
}

export interface ProjectRow {
  id: string;
  title: string;
  status: ProjectStatus;
  mode: "automatic" | "studio";
  language: string;
  style_id: string;
  style_version: number;
  voice: string;
  image_model: string;
  visual_density: "light" | "standard" | "dense";
  budget_usd: number;
  current_script_version: number;
  resume_stage: string | null;
  error: string | null;
  thumbnail_asset_id: string | null;
  duration_frames: number | null;
  estimated_cost_usd: number | null;
  settings_json: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Project {
  id: string;
  title: string;
  status: ProjectStatus;
  mode: "automatic" | "studio";
  language: string;
  styleId: string;
  styleVersion: number;
  voice: string;
  imageModel: string;
  visualDensity: "light" | "standard" | "dense";
  budgetUsd: number;
  scriptVersion: number;
  resumeStage: string | null;
  error: string | null;
  thumbnailAssetId: string | null;
  durationFrames: number | null;
  estimatedCostUsd: number | null;
  settings: ProjectSettings;
  createdAt: string;
  updatedAt: string;
}

export function toProject(r: ProjectRow): Project {
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    mode: r.mode,
    language: r.language,
    styleId: r.style_id,
    styleVersion: r.style_version,
    voice: r.voice,
    imageModel: r.image_model,
    visualDensity: r.visual_density,
    budgetUsd: r.budget_usd,
    scriptVersion: r.current_script_version,
    resumeStage: r.resume_stage,
    error: r.error,
    thumbnailAssetId: r.thumbnail_asset_id,
    durationFrames: r.duration_frames,
    estimatedCostUsd: r.estimated_cost_usd,
    settings: json<ProjectSettings>(r.settings_json, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export interface CreateProjectInput {
  title: string;
  script: string;
  mode: "automatic" | "studio";
  language: string;
  styleId: string;
  voice: string;
  imageModel: string;
  visualDensity: "light" | "standard" | "dense";
  budgetUsd: number;
  settings?: ProjectSettings;
}

export function createProject(input: CreateProjectInput): Project {
  const db = getDb();
  const style = getStyleVersion(input.styleId);
  if (!style) throw new Error(`Unknown style "${input.styleId}"`);
  const id = newId("prj");
  const ts = now();
  db.tx(() => {
    db.run(
      `INSERT INTO projects (id, title, status, mode, language, style_id, style_version, voice, image_model, visual_density, budget_usd, current_script_version, settings_json, created_at, updated_at)
       VALUES (?, ?, 'CREATED', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      id,
      input.title,
      input.mode,
      input.language,
      input.styleId,
      style.version,
      input.voice,
      input.imageModel,
      input.visualDensity,
      input.budgetUsd,
      JSON.stringify(input.settings ?? {}),
      ts,
      ts,
    );
    db.run("INSERT INTO script_versions (id, project_id, version, text, word_count, created_at) VALUES (?, ?, 1, ?, ?, ?)", newId("scr"), id, input.script, countWords(input.script), ts);
  });
  emit(id, "project.created", `Project "${input.title}" created`);
  return getProject(id)!;
}

export function getProject(id: string): Project | undefined {
  const r = getDb().get<ProjectRow>("SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL", id);
  return r ? toProject(r) : undefined;
}

export function listProjects(): Project[] {
  return getDb().all<ProjectRow>("SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC").map(toProject);
}

export function setStatus(id: string, status: ProjectStatus, extra: { error?: string | null; resumeStage?: string | null } = {}) {
  const db = getDb();
  const sets = ["status = ?", "updated_at = ?"];
  const params: (string | null)[] = [status, now()];
  if (extra.error !== undefined) {
    sets.push("error = ?");
    params.push(extra.error);
  }
  if (extra.resumeStage !== undefined) {
    sets.push("resume_stage = ?");
    params.push(extra.resumeStage);
  }
  db.run(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`, ...params, id);
  emit(id, "status", status, { status, ...extra });
}

export function updateProject(id: string, patch: Partial<Pick<Project, "title" | "mode" | "language" | "voice" | "imageModel" | "visualDensity" | "budgetUsd" | "styleId" | "thumbnailAssetId" | "durationFrames" | "estimatedCostUsd">> & { settings?: ProjectSettings }) {
  const db = getDb();
  const map: Record<string, string> = { title: "title", mode: "mode", language: "language", voice: "voice", imageModel: "image_model", visualDensity: "visual_density", budgetUsd: "budget_usd", thumbnailAssetId: "thumbnail_asset_id", durationFrames: "duration_frames", estimatedCostUsd: "estimated_cost_usd" };
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  for (const [k, col] of Object.entries(map)) {
    const v = (patch as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      params.push(v as string | number | null);
    }
  }
  if (patch.styleId) {
    const style = getStyleVersion(patch.styleId);
    if (!style) throw new Error(`Unknown style "${patch.styleId}"`);
    sets.push("style_id = ?", "style_version = ?");
    params.push(patch.styleId, style.version);
  }
  if (patch.settings) {
    const current = getProject(id)?.settings ?? {};
    sets.push("settings_json = ?");
    params.push(JSON.stringify({ ...current, ...patch.settings }));
  }
  if (!sets.length) return;
  sets.push("updated_at = ?");
  params.push(now());
  db.run(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`, ...params, id);
}

export function softDeleteProject(id: string) {
  getDb().run("UPDATE projects SET deleted_at = ?, updated_at = ? WHERE id = ?", now(), now(), id);
}

export function getScript(projectId: string, version?: number): { version: number; text: string; wordCount: number } | undefined {
  const db = getDb();
  const v = version ?? db.get<{ current_script_version: number }>("SELECT current_script_version FROM projects WHERE id = ?", projectId)?.current_script_version;
  const r = db.get<{ version: number; text: string; word_count: number }>("SELECT version, text, word_count FROM script_versions WHERE project_id = ? AND version = ?", projectId, v ?? 1);
  return r ? { version: r.version, text: r.text, wordCount: r.word_count } : undefined;
}

export function addScriptVersion(projectId: string, text: string): number {
  const db = getDb();
  return db.tx(() => {
    const max = db.get<{ v: number }>("SELECT MAX(version) AS v FROM script_versions WHERE project_id = ?", projectId)?.v ?? 0;
    const version = max + 1;
    db.run("INSERT INTO script_versions (id, project_id, version, text, word_count, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId("scr"), projectId, version, text, countWords(text), now());
    db.run("UPDATE projects SET current_script_version = ?, updated_at = ? WHERE id = ?", version, now(), projectId);
    return version;
  });
}

export function listScriptVersions(projectId: string) {
  return getDb().all<{ version: number; word_count: number; created_at: string }>("SELECT version, word_count, created_at FROM script_versions WHERE project_id = ? ORDER BY version DESC", projectId);
}

/** Duplicates a project's configuration and current script (not generated assets). */
export function duplicateProject(id: string): Project {
  const p = getProject(id);
  const script = getScript(id);
  if (!p || !script) throw new Error("Project not found");
  return createProject({ title: `${p.title} (copy)`, script: script.text, mode: p.mode, language: p.language, styleId: p.styleId, voice: p.voice, imageModel: p.imageModel, visualDensity: p.visualDensity, budgetUsd: p.budgetUsd, settings: { ...p.settings, approvals: {} } });
}

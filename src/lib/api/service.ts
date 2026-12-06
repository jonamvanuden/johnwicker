import { getConfig } from "../config";
import { getDb, now } from "../db";
import { costSummary, resolveUnknown, unresolvedRequests } from "../costs/ledger";
import { estimateProduction } from "../costs/estimate";
import type { ScriptAnalysis } from "../domain/agentSchemas";
import { APPROVAL_GATES, PIPELINE_STAGES, RESUMABLE, STAGE_LABELS, isActiveStage, type PipelineStage } from "../domain/states";
import { enqueueGenerationJob, enqueueRenderJob, hasActiveJob, listJobs, requestCancel } from "../jobs/queue";
import { getProviders, IMAGE_MODELS } from "../providers";
import { listAssets } from "../repo/assets";
import { emit, latestEvents } from "../repo/events";
import { addScriptVersion, createProject, getProject, getScript, listProjects, listScriptVersions, setStatus, softDeleteProject, updateProject, type Project } from "../repo/projects";
import { getScene, listScenes, sceneHistory, updateScene } from "../repo/scenes";
import { getStyleVersion } from "../repo/styles";
import { clearCheckpoints, getCheckpoint, latestManifest, listAudioSegments, listCheckpoints, listManifests } from "../repo/timeline";
import { countWords, estimateNarrationSeconds, tokenizeScript } from "../timeline/script";
import { DEFAULT_IMAGE_SIZE } from "../pipeline/stages/assets";
import { HttpError, notFound } from "./http";
import type { z } from "zod";
import type { CreateProjectBody, EstimateBody, PatchProjectBody, PatchSceneBody } from "./schemas";

export function assetUrl(assetId: string | null | undefined): string | null {
  return assetId ? `/api/assets/${assetId}` : null;
}

export function requireProject(id: string): Project {
  return getProject(id) ?? notFound("Project not found");
}

export function progressOf(p: Project) {
  const done = new Set(listCheckpoints(p.id).map((c) => c.stage));
  const completed = PIPELINE_STAGES.filter((s) => done.has(s)).length;
  const current = isActiveStage(p.status) ? p.status : (p.resumeStage as PipelineStage | null);
  return {
    completedStages: completed,
    totalStages: PIPELINE_STAGES.length,
    fraction: p.status === "COMPLETED" ? 1 : completed / PIPELINE_STAGES.length,
    currentStage: current,
    currentLabel: current && current in STAGE_LABELS ? STAGE_LABELS[current as PipelineStage] : p.status,
  };
}

export function projectSummary(p: Project) {
  const costs = costSummary(p.id);
  const script = getScript(p.id);
  return {
    ...p,
    wordCount: script?.wordCount ?? 0,
    durationSeconds: p.durationFrames ? p.durationFrames / 30 : estimateNarrationSeconds(script?.wordCount ?? 0),
    durationIsEstimate: !p.durationFrames,
    thumbnailUrl: assetUrl(p.thumbnailAssetId),
    progress: progressOf(p),
    costs: { estimatedUsd: p.estimatedCostUsd, actualUsd: costs.confirmedUsd + costs.unconfirmedUsd, confirmedUsd: costs.confirmedUsd, reservedUsd: costs.reservedUsd, budgetUsd: p.budgetUsd },
  };
}

export function listProjectSummaries() {
  return listProjects().map(projectSummary);
}

export function estimateFor(input: z.infer<typeof EstimateBody>) {
  const providers = getProviders();
  return estimateProduction({ scriptText: input.script, wordCount: countWords(input.script), density: input.visualDensity, imagesPerMinute: input.imagesPerMinute, imageModel: input.imageModel ?? getConfig().image.model, imageSize: DEFAULT_IMAGE_SIZE, providers });
}

export function createFromBody(input: z.infer<typeof CreateProjectBody>) {
  const style = getStyleVersion(input.styleId);
  if (!style) throw new HttpError(400, `Unknown style "${input.styleId}"`);
  const project = createProject({
    title: input.title,
    script: input.script,
    mode: input.mode,
    language: input.language,
    styleId: input.styleId,
    voice: input.voice ?? style.definition.narrator.voice,
    imageModel: input.imageModel ?? getConfig().image.model,
    visualDensity: input.visualDensity,
    budgetUsd: input.budgetUsd,
    settings: input.settings,
  });
  const est = estimateFor({ script: input.script, visualDensity: input.visualDensity, imageModel: project.imageModel, imagesPerMinute: input.settings.imagesPerMinute });
  updateProject(project.id, { estimatedCostUsd: est.totalUsd });
  return projectSummary(getProject(project.id)!);
}

export function projectDetail(id: string) {
  const p = requireProject(id);
  const script = getScript(id)!;
  return {
    project: projectSummary(p),
    script: { version: script.version, text: script.text, wordCount: script.wordCount },
    scriptVersions: listScriptVersions(id),
    checkpoints: listCheckpoints(id),
    jobs: listJobs(id, "generation_jobs", 20),
    renders: listJobs(id, "render_jobs", 10),
    manifests: listManifests(id),
  };
}

export function patchProject(id: string, input: z.infer<typeof PatchProjectBody>) {
  const p = requireProject(id);
  if (input.script !== undefined) {
    if (input.script.length > getConfig().limits.maxScriptChars) throw new HttpError(400, "Script too long");
    if (input.script !== getScript(id)?.text) {
      if (hasActiveJob(id)) throw new HttpError(409, "Pause the production before editing the script");
      addScriptVersion(id, input.script);
      emit(id, "script.updated", "Script updated; dependent stages will be regenerated where needed");
    }
  }
  if (input.styleId && !getStyleVersion(input.styleId)) throw new HttpError(400, "Unknown style");
  updateProject(id, { title: input.title, mode: input.mode, language: input.language, styleId: input.styleId, voice: input.voice, imageModel: input.imageModel, visualDensity: input.visualDensity, budgetUsd: input.budgetUsd, settings: input.settings ? { ...p.settings, ...input.settings } : undefined });
  if (input.budgetUsd !== undefined && input.budgetUsd > p.budgetUsd && p.status === "BUDGET_EXCEEDED") emit(id, "budget.raised", `Budget raised to $${input.budgetUsd.toFixed(2)}; resume to continue`);
  return projectSummary(getProject(id)!);
}

function checkConcurrency(projectId: string) {
  const max = Number(process.env.MAX_ACTIVE_PROJECTS ?? 3);
  const active = getDb().get<{ n: number }>("SELECT COUNT(DISTINCT project_id) AS n FROM generation_jobs WHERE status IN ('queued','running') AND project_id != ?", projectId)?.n ?? 0;
  if (active >= max) throw new HttpError(429, `At most ${max} productions can run at the same time`);
}

export function generate(id: string, fromStage?: PipelineStage) {
  const p = requireProject(id);
  if (p.status === "RENDERING") throw new HttpError(409, "A render is in progress");
  checkConcurrency(id);
  if (fromStage) clearCheckpoints(id, [fromStage]);
  getDb().run("UPDATE projects SET status = CASE WHEN status IN ('PAUSED','CANCELLED','FAILED','BUDGET_EXCEEDED','COMPLETED','PREVIEW_READY') THEN 'CREATED' ELSE status END, error = NULL, updated_at = ? WHERE id = ?", now(), id);
  const job = enqueueGenerationJob(id, "pipeline");
  emit(id, "job.queued", "Production queued", { jobId: job.id });
  return { job, project: projectSummary(getProject(id)!) };
}

export function pause(id: string) {
  const p = requireProject(id);
  if (!isActiveStage(p.status) && p.status !== "CREATED" && p.status !== "RENDERING") throw new HttpError(409, `Cannot pause a project in status ${p.status}`);
  setStatus(id, "PAUSED", { resumeStage: isActiveStage(p.status) ? p.status : p.status === "RENDERING" ? "RENDERING" : p.resumeStage });
  requestCancel(id, "generation_jobs");
  if (p.status === "RENDERING") requestCancel(id, "render_jobs");
  return projectSummary(getProject(id)!);
}

export function resume(id: string, approve: boolean) {
  const p = requireProject(id);
  if (!RESUMABLE.includes(p.status)) throw new HttpError(409, `Cannot resume a project in status ${p.status}`);
  if (p.status === "AWAITING_APPROVAL") {
    if (!approve) throw new HttpError(409, "This project is waiting for approval; resume with { approve: true }");
    const stage = p.resumeStage as PipelineStage | null;
    // The gate is the one of the stage that just completed (the stage before resumeStage), or resumeStage itself.
    const gates = Object.entries(APPROVAL_GATES) as [PipelineStage, "storyboard" | "assets"][];
    const idx = stage ? PIPELINE_STAGES.indexOf(stage) : -1;
    const gate = gates.find(([s]) => s === stage)?.[1] ?? gates.filter(([s]) => PIPELINE_STAGES.indexOf(s) < idx).pop()?.[1] ?? "storyboard";
    updateProject(id, { settings: { approvals: { ...p.settings.approvals, [gate]: true } } });
    emit(id, "approval.granted", `${gate === "storyboard" ? "Storyboard" : "Assets"} approved`);
  }
  if (p.resumeStage === "RENDERING") {
    const m = latestManifest(id);
    if (!m) throw new HttpError(409, "No timeline to render");
    setStatus(id, "PREVIEW_READY", { error: null });
    return { job: enqueueRenderJob(id, m.id, "final"), project: projectSummary(getProject(id)!) };
  }
  return generate(id);
}

export function cancel(id: string) {
  requireProject(id);
  setStatus(id, "CANCELLED");
  requestCancel(id, "generation_jobs");
  requestCancel(id, "render_jobs");
  return projectSummary(getProject(id)!);
}

export function deleteProject(id: string) {
  requireProject(id);
  requestCancel(id, "generation_jobs");
  requestCancel(id, "render_jobs");
  // Soft delete: assets referenced by stored manifests are never removed.
  softDeleteProject(id);
}

export function storyboard(id: string) {
  requireProject(id);
  const analysis = getCheckpoint<ScriptAnalysis>(id, "SCRIPT_ANALYSIS")?.output ?? null;
  const direction = getCheckpoint<{ timings: Record<string, { startMs: number; endMs: number }> }>(id, "DIRECTION")?.output;
  const script = tokenizeScript(getScript(id)!.text);
  const assets = listAssets(id);
  return {
    analysis,
    scenes: listScenes(id).map((s) => {
      const versions = assets.filter((a) => a.key === `img_${s.segment.id}`);
      const latestReady = versions.find((a) => a.status === "ready");
      return {
        ...s,
        narration: script.sentences.slice(s.segment.startSentence, s.segment.endSentence + 1).map((x) => x.text).join(" "),
        timing: direction?.timings[s.segment.id] ?? null,
        image: latestReady ? { id: latestReady.id, url: assetUrl(latestReady.id), version: latestReady.version, prompt: latestReady.prompt, illustrative: latestReady.illustrative } : null,
        imageStatus: versions[0]?.status ?? null,
        imageError: versions[0]?.status === "failed" ? versions[0].error : null,
      };
    }),
    narration: listAudioSegments(id).map((a) => ({ ...a, url: assetUrl(a.assetId) })),
  };
}

export function manifestFor(id: string, version?: number) {
  requireProject(id);
  const record = version ? listManifests(id).find((m) => m.version === version) : undefined;
  const m = record ? (getDb().get<{ manifest_json: string; id: string; version: number }>("SELECT * FROM timeline_manifests WHERE id = ?", record.id)) : undefined;
  const latest = m ? { id: m.id, version: m.version, manifest: JSON.parse(m.manifest_json) } : latestManifest(id);
  if (!latest) notFound("No timeline yet");
  const assetUrls = Object.fromEntries(Object.keys(latest.manifest.assets ?? {}).map((a: string) => [a, `/api/assets/${a}`]));
  return { id: latest.id, version: latest.version, manifest: latest.manifest, assetUrls };
}

export function costs(id: string) {
  const p = requireProject(id);
  const rows = getDb().all("SELECT id, scene_id, provider, model, request_type, status, estimated_cost_usd, actual_cost_usd, cost_confirmed, input_tokens, output_tokens, units, error, created_at FROM usage_records WHERE project_id = ? ORDER BY created_at DESC LIMIT 500", id);
  return { summary: costSummary(id), estimatedTotalUsd: p.estimatedCostUsd, ledger: rows, unresolved: unresolvedRequests(id) };
}

export function resolveUsage(projectId: string, usageId: string, outcome: "failed" | "succeeded", actualCostUsd?: number) {
  requireProject(projectId);
  resolveUnknown(usageId, outcome, actualCostUsd);
  emit(projectId, "ledger.resolved", `Unknown request marked ${outcome}`);
}

export function patchScene(sceneId: string, input: z.infer<typeof PatchSceneBody>) {
  const scene = getScene(sceneId) ?? notFound("Scene not found");
  if (scene.locked && (input.segment || input.direction) && input.locked !== false) throw new HttpError(409, "Scene is locked; unlock it first");
  updateScene(
    sceneId,
    {
      segment: input.segment ? { ...scene.segment, ...input.segment } : undefined,
      direction: input.direction ? { ...input.direction, segmentId: scene.segment.id } : undefined,
      locked: input.locked,
    },
    "edited in studio",
  );
  if (input.recompile && (input.segment || input.direction) && latestManifest(scene.projectId) && !hasActiveJob(scene.projectId)) {
    enqueueGenerationJob(scene.projectId, "recompile");
  }
  return getScene(sceneId)!;
}

export function sceneAction(sceneId: string, kind: "regenerate_image" | "redirect_scene", payload: Record<string, unknown>) {
  const scene = getScene(sceneId) ?? notFound("Scene not found");
  if (scene.locked) throw new HttpError(409, "Scene is locked; unlock it first");
  const project = requireProject(scene.projectId);
  if (project.status === "RENDERING") throw new HttpError(409, "A render is in progress");
  const job = enqueueGenerationJob(scene.projectId, kind, { sceneId, ...payload });
  emit(scene.projectId, "job.queued", kind === "regenerate_image" ? "Image regeneration queued" : "Scene redirection queued", { jobId: job.id, sceneId });
  return { job };
}

export function render(id: string, preset: "final" | "preview") {
  const p = requireProject(id);
  if (hasActiveJob(id, "generation_jobs")) throw new HttpError(409, "Production is still running");
  const m = latestManifest(id) ?? notFound("No validated timeline yet");
  if (!["PREVIEW_READY", "COMPLETED", "FAILED", "PAUSED"].includes(p.status)) throw new HttpError(409, `Cannot render in status ${p.status}`);
  const job = enqueueRenderJob(id, m.id, preset);
  emit(id, "render.queued", `${preset === "final" ? "Final" : "Preview"} render queued`, { jobId: job.id });
  return { job };
}

export function history(id: string) {
  requireProject(id);
  return {
    scriptVersions: listScriptVersions(id),
    manifests: listManifests(id),
    scenes: listScenes(id).map((s) => ({ id: s.id, segmentId: s.segment.id, versions: sceneHistory(s.id) })),
  };
}

export function recentEvents(id: string) {
  requireProject(id);
  return latestEvents(id, 300);
}

export function providersInfo() {
  const c = getConfig();
  const p = getProviders();
  return {
    llm: { provider: p.llm.id, model: p.models.llm, configured: c.providers.llm },
    image: { provider: p.image.id, defaultModel: c.image.model, models: IMAGE_MODELS.map((m) => ({ ...m, capabilities: p.image.capabilities(m.id), estimatedCostPerImageUsd: p.image.estimateCost({ model: m.id, ...DEFAULT_IMAGE_SIZE }) })) },
    speech: { provider: p.speech.id, model: p.models.speech, voices: p.speech.voices() },
    alignment: { provider: p.alignment.id, model: p.models.alignment },
    // Credentials are never returned; only whether they are present.
    credentials: { deepinfra: !!c.deepinfra.apiKey },
    limits: { maxScriptChars: c.limits.maxScriptChars, maxUploadBytes: c.limits.maxUploadBytes },
  };
}

export { getProject };

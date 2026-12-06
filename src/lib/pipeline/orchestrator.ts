import type { ScriptAnalysis } from "../domain/agentSchemas";
import { APPROVAL_GATES, PIPELINE_STAGES, STAGE_LABELS, downstreamOf, type PipelineStage } from "../domain/states";
import { BudgetExceededError } from "../costs/ledger";
import { getDb, now } from "../db";
import { stableHash } from "../ids";
import { enqueueRenderJob } from "../jobs/queue";
import { log } from "../log";
import { getProviders } from "../providers";
import { UnknownOutcomeError } from "../providers/types";
import { emit } from "../repo/events";
import { getProject, getScript, setStatus, updateProject, type Project } from "../repo/projects";
import { getScene, listScenes, updateScene } from "../repo/scenes";
import { getStyleVersion } from "../repo/styles";
import { clearCheckpoints, getCheckpoint, saveCheckpoint, updateAudioSegment, listAudioSegments } from "../repo/timeline";
import { latestAssets } from "../repo/assets";
import { tokenizeScript } from "../timeline/script";
import { CancelledError, type StageContext } from "./context";
import { runScriptAnalysis, runStoryboard } from "./stages/analysis";
import { generateImage, runAssetGeneration, imageSize } from "./stages/assets";
import { redirectScene, runDirection } from "./stages/direction";
import { runAlignment, runNarration, type NarrationOutput } from "./stages/narration";
import { compileAndValidate } from "./stages/timeline";

export interface JobRuntime {
  signal: AbortSignal;
  /** Extends the job lease; throws CancelledError if cancellation was requested. */
  heartbeat(): void;
}

/** Sets the status unless the user paused or cancelled in the meantime. */
function advance(projectId: string, status: Project["status"]) {
  const db = getDb();
  const res = db.run("UPDATE projects SET status = ?, error = NULL, updated_at = ? WHERE id = ? AND status NOT IN ('PAUSED','CANCELLED')", status, now(), projectId);
  if (Number(res.changes) === 0) throw new CancelledError("Project was paused or cancelled");
  emit(projectId, "status", status, { status });
}

export function buildContext(projectId: string, rt: JobRuntime): StageContext {
  const project = getProject(projectId);
  if (!project) throw new Error(`Project ${projectId} not found`);
  const style = getStyleVersion(project.styleId, project.styleVersion);
  if (!style) throw new Error(`Style ${project.styleId} v${project.styleVersion} not found`);
  const script = getScript(projectId);
  if (!script) throw new Error("Script not found");
  return {
    project,
    style: style.definition,
    scriptText: script.text,
    script: tokenizeScript(script.text),
    providers: getProviders(),
    signal: rt.signal,
    checkpoint: () => {
      rt.heartbeat();
      if (rt.signal.aborted) throw new CancelledError();
    },
    emit: (type, message, data) => emit(projectId, type, message, data),
  };
}

function digest(stage: PipelineStage, projectId: string): string {
  const cp = getCheckpoint(projectId, stage);
  return cp ? stableHash([cp.inputHash, cp.output]) : "none";
}

function scenesDigest(projectId: string, opts: { excludePrompt?: boolean } = {}): string {
  return stableHash(listScenes(projectId).map((s) => [s.id, opts.excludePrompt ? { ...s.segment, promptOverride: null } : s.segment, s.locked, opts.excludePrompt ? null : s.direction]));
}

/** Explicit dependency graph: each stage hashes exactly what it consumes. */
function stageInputHash(stage: PipelineStage, ctx: StageContext): string {
  const p = ctx.project;
  const m = ctx.providers.models;
  switch (stage) {
    case "SCRIPT_ANALYSIS":
      return stableHash({ stage, script: ctx.scriptText, title: p.title, llm: m.llm });
    case "STORYBOARD_GENERATION":
      return stableHash({ stage, analysis: digest("SCRIPT_ANALYSIS", p.id), density: p.visualDensity, ipm: p.settings.imagesPerMinute, style: [p.styleId, p.styleVersion], llm: m.llm });
    case "NARRATION_GENERATION":
      return stableHash({ stage, script: ctx.scriptText, voice: p.voice, narration: p.settings.narration, narrator: ctx.style.narrator, speech: m.speech, language: p.language });
    case "AUDIO_ALIGNMENT":
      return stableHash({ stage, narration: digest("NARRATION_GENERATION", p.id), alignment: m.alignment });
    case "DIRECTION":
      return stableHash({ stage, storyboard: digest("STORYBOARD_GENERATION", p.id), alignment: digest("AUDIO_ALIGNMENT", p.id), scenes: scenesDigest(p.id, { excludePrompt: true }), style: [p.styleId, p.styleVersion], llm: m.llm });
    case "ASSET_GENERATION":
      return stableHash({ stage, direction: digest("DIRECTION", p.id), scenes: scenesDigest(p.id), model: p.imageModel, size: imageSize(ctx), seed: p.settings.seed, style: [p.styleId, p.styleVersion], image: m.image });
    case "TIMELINE_VALIDATION":
      return stableHash({ stage, assets: digest("ASSET_GENERATION", p.id), direction: digest("DIRECTION", p.id), scenes: scenesDigest(p.id), music: latestAssets(p.id, { readyOnly: true }).get("music")?.id ?? null, style: [p.styleId, p.styleVersion] });
  }
}

async function runStage(stage: PipelineStage, ctx: StageContext): Promise<unknown> {
  const pid = ctx.project.id;
  const analysis = () => getCheckpoint<ScriptAnalysis>(pid, "SCRIPT_ANALYSIS")!.output;
  const narration = () => getCheckpoint<NarrationOutput>(pid, "NARRATION_GENERATION")!.output;
  switch (stage) {
    case "SCRIPT_ANALYSIS":
      return runScriptAnalysis(ctx);
    case "STORYBOARD_GENERATION":
      return runStoryboard(ctx, analysis());
    case "NARRATION_GENERATION":
      return runNarration(ctx);
    case "AUDIO_ALIGNMENT":
      return runAlignment(ctx, narration());
    case "DIRECTION":
      return runDirection(ctx, analysis(), narration().durationMs);
    case "ASSET_GENERATION":
      return runAssetGeneration(ctx, analysis());
    case "TIMELINE_VALIDATION":
      return compileAndValidate(ctx, narration());
  }
}

/**
 * Runs the persistent production workflow. Each stage persists its result as
 * a checkpoint keyed by an input hash; on resume (or after a crash) stages
 * whose inputs did not change are skipped, so successful work is never
 * regenerated unless its dependencies changed.
 */
export async function runPipeline(projectId: string, rt: JobRuntime): Promise<void> {
  let ctx = buildContext(projectId, rt);
  let stage: PipelineStage | undefined;
  try {
    for (stage of PIPELINE_STAGES) {
      ctx.checkpoint();
      ctx = { ...ctx, project: getProject(projectId)! };
      const inputHash = stageInputHash(stage, ctx);
      const cp = getCheckpoint(projectId, stage);
      const gate = APPROVAL_GATES[stage];
      if (cp && cp.inputHash === inputHash) {
        if (gate && ctx.project.mode === "studio" && !ctx.project.settings.approvals?.[gate]) {
          setStatus(projectId, "AWAITING_APPROVAL", { resumeStage: stage });
          emit(projectId, "approval.required", `Review the ${gate} and approve to continue`, { gate });
          return;
        }
        continue;
      }
      advance(projectId, stage);
      emit(projectId, "stage.start", STAGE_LABELS[stage], { stage });
      const started = Date.now();
      const previousOutput = cp ? stableHash(cp.output) : undefined;
      const output = await runStage(stage, ctx);
      // Hash again: stages may legitimately change their own inputs (e.g. storyboard writes scenes).
      saveCheckpoint(projectId, stage, stageInputHash(stage, { ...ctx, project: getProject(projectId)! }), output);
      emit(projectId, "stage.complete", `${STAGE_LABELS[stage]} complete`, { stage, ms: Date.now() - started });
      // Studio mode asks for approval again only when there is something new to review.
      const unchanged = previousOutput !== undefined && previousOutput === stableHash(output) && ctx.project.settings.approvals?.[gate ?? "storyboard"];
      if (gate && ctx.project.mode === "studio" && !unchanged) {
        updateProject(projectId, { settings: { approvals: { ...getProject(projectId)!.settings.approvals, [gate]: false } } });
        setStatus(projectId, "AWAITING_APPROVAL", { resumeStage: downstreamOf(stage)[0] ?? stage });
        emit(projectId, "approval.required", `Review the ${gate} and approve to continue`, { gate });
        return;
      }
    }
    advance(projectId, "PREVIEW_READY");
    getDb().run("UPDATE projects SET resume_stage = NULL WHERE id = ?", projectId);
    const project = getProject(projectId)!;
    const tl = getCheckpoint<{ manifestId: string }>(projectId, "TIMELINE_VALIDATION")!.output;
    if (project.mode === "automatic") {
      enqueueRenderJob(projectId, tl.manifestId, "final");
      emit(projectId, "render.queued", "Final render queued");
    }
  } catch (err) {
    // On worker shutdown the job is handed back untouched; the project status stays as is.
    if ((rt.signal.reason as Error | undefined)?.message === "shutdown") throw err;
    handlePipelineError(projectId, stage, err);
    // Budget stops are an expected, recorded state rather than a job failure.
    if (!(err instanceof CancelledError) && !(err instanceof BudgetExceededError)) throw err;
  }
}

export function handlePipelineError(projectId: string, stage: string | undefined, err: unknown) {
  const e = err as Error;
  if (err instanceof CancelledError || (e?.name === "AbortError")) {
    const p = getProject(projectId);
    if (p && p.status !== "PAUSED" && p.status !== "CANCELLED") setStatus(projectId, "PAUSED", { resumeStage: stage ?? null });
    else getDb().run("UPDATE projects SET resume_stage = ? WHERE id = ?", stage ?? null, projectId);
    emit(projectId, "stage.stopped", `Stopped during ${stage ?? "startup"}`, { stage });
    return;
  }
  if (err instanceof BudgetExceededError) {
    setStatus(projectId, "BUDGET_EXCEEDED", { error: e.message, resumeStage: stage ?? null });
    emit(projectId, "budget.exceeded", e.message, { committedUsd: err.committedUsd, requestedUsd: err.requestedUsd, budgetUsd: err.budgetUsd });
    return;
  }
  const message = err instanceof UnknownOutcomeError ? `${e.message}. The request may have been billed; it was not resubmitted.` : (e?.message ?? String(err));
  log.error("pipeline.failed", { projectId, stage, error: message, stack: e?.stack?.split("\n").slice(0, 6).join(" | ") });
  setStatus(projectId, "FAILED", { error: message.slice(0, 2000), resumeStage: stage ?? null });
  emit(projectId, "error", `Failed during ${stage ?? "startup"}: ${message.slice(0, 500)}`, { stage });
}

/** Single-scene image regeneration followed by a timeline refresh. */
export async function regenerateSceneImage(projectId: string, sceneId: string, rt: JobRuntime, prompt?: string | null) {
  const ctx = buildContext(projectId, rt);
  const scene = getScene(sceneId);
  if (!scene || scene.projectId !== projectId) throw new Error("Scene not found");
  if (prompt !== undefined) updateScene(sceneId, { segment: { ...scene.segment, promptOverride: prompt } }, "image prompt edited");
  const segment = getScene(sceneId)!.segment;
  const analysis = getCheckpoint<ScriptAnalysis>(projectId, "SCRIPT_ANALYSIS")?.output;
  if (!analysis) throw new Error("Run script analysis first");
  emit(projectId, "progress.image", `Regenerating image for ${segment.id}`, { sceneId });
  const asset = await generateImage(ctx, segment, analysis, { force: true, sceneId });
  updateScene(sceneId, { status: "directed", error: null }, "image regenerated");
  emit(projectId, "image.regenerated", `New image for ${segment.id}`, { sceneId, assetId: asset.id });
  await refreshTail(projectId, rt, ["ASSET_GENERATION"]);
}

export async function redirect(projectId: string, sceneId: string, instruction: string, rt: JobRuntime) {
  const ctx = buildContext(projectId, rt);
  const analysis = getCheckpoint<ScriptAnalysis>(projectId, "SCRIPT_ANALYSIS")?.output;
  const narration = getCheckpoint<NarrationOutput>(projectId, "NARRATION_GENERATION")?.output;
  if (!analysis || !narration) throw new Error("The project must be narrated before scenes can be redirected");
  emit(projectId, "progress.direction", `Redirecting scene: ${instruction.slice(0, 80)}`, { sceneId });
  await redirectScene(ctx, analysis, sceneId, instruction, narration.durationMs);
  // The changed direction alters the asset and timeline inputs; both re-run with caches.
  await refreshTail(projectId, rt, []);
}

export async function regenerateNarrationSection(projectId: string, sectionIdx: number, rt: JobRuntime) {
  const seg = listAudioSegments(projectId).find((s) => s.idx === sectionIdx);
  if (!seg) throw new Error("Narration section not found");
  updateAudioSegment(seg.id, { status: "pending" });
  await refreshTail(projectId, rt, ["NARRATION_GENERATION"]);
}

/**
 * Invalidates the given stages (and everything downstream) and re-runs the
 * pipeline. Unchanged work is reused through per-item caches.
 */
export async function refreshTail(projectId: string, rt: JobRuntime, from: PipelineStage[]) {
  // Downstream stages re-run automatically because their input hashes include
  // upstream digests; keeping their checkpoints preserves per-item caches.
  clearCheckpoints(projectId, from);
  const p = getProject(projectId)!;
  if (p.status === "PREVIEW_READY" || p.status === "COMPLETED" || p.status === "FAILED" || p.status === "AWAITING_APPROVAL") {
    getDb().run("UPDATE projects SET status = 'CREATED', updated_at = ? WHERE id = ?", now(), projectId);
  }
  await runPipeline(projectId, rt);
}


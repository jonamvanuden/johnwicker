import { DirectionChunkSchema, type DirectedSegment, type ScriptAnalysis, type StoryboardSegment } from "../../domain/agentSchemas";
import { billed } from "../../costs/ledger";
import { estimateTokens } from "../../costs/estimate";
import { getEffect } from "../../effects/registry";
import { stableHash } from "../../ids";
import { getCheckpoint, listWordTimestamps } from "../../repo/timeline";
import { listScenes, updateScene, type SceneRecord } from "../../repo/scenes";
import { segmentTimings } from "../../timeline/compile";
import { runPool, type StageContext } from "../context";
import type { DirectionContext, DirectionSegmentInput, RedirectContext } from "../agents/contexts";
import { heuristicDirection } from "../agents/heuristics";
import { directionSystem, directionUser, redirectUser } from "../agents/prompts";

export interface DirectionOutput {
  /** Per-segment input hash; unchanged segments keep their direction. */
  hashes: Record<string, string>;
  timings: Record<string, { startMs: number; endMs: number }>;
}

export function imageKeysFor(segments: StoryboardSegment[]): string[] {
  return segments.filter((s) => s.visualKind === "generated_image" || s.visualKind === "split_screen").map((s) => `img_${s.id}`);
}

function segmentText(ctx: StageContext, seg: StoryboardSegment): string {
  return ctx.script.sentences.slice(seg.startSentence, seg.endSentence + 1).map((s) => s.text).join(" ");
}

/** Cleans a directed segment so it only references things that exist. */
export function sanitizeDirection(d: DirectedSegment, seg: StoryboardSegment, available: Set<string>, durationMs: number, minSceneSeconds: number): DirectedSegment {
  const own = `img_${seg.id}`;
  const fallbackImage = available.has(own) ? own : seg.reuseOf && available.has(`img_${seg.reuseOf}`) ? `img_${seg.reuseOf}` : null;
  const maxBeats = Math.max(1, Math.floor(durationMs / (minSceneSeconds * 1000)));
  const beats = d.beats.slice(0, maxBeats).map((b, i) => ({
    ...b,
    anchorText: i === 0 ? null : b.anchorText,
    image: b.image && available.has(b.image) ? b.image : b.image ? fallbackImage : b.image,
    secondaryImage: b.secondaryImage && available.has(b.secondaryImage) ? b.secondaryImage : null,
    camera: b.camera && getEffect(b.camera.type)?.category === "camera" ? b.camera : null,
    imageEffects: b.imageEffects.filter((e) => getEffect(e.type)?.category === "image"),
    graphic: b.graphic && getEffect(b.graphic.type)?.category === "graphic" ? b.graphic : null,
    transition: getEffect(b.transition.type)?.category === "transition" ? b.transition : { type: "hard_cut", durationMs: 0, parameters: {} },
  }));
  return { ...d, segmentId: seg.id, beats };
}

function directionHash(ctx: StageContext, seg: StoryboardSegment, durationMs: number, available: string[]): string {
  return stableHash({ seg, bucket: Math.round(durationMs / 250), style: ctx.project.styleId, styleVersion: ctx.project.styleVersion, available: available.filter((k) => k === `img_${seg.id}` || k === `img_${seg.reuseOf}`), model: ctx.providers.llm.model });
}

function baseContext(ctx: StageContext, available: string[], inputs: DirectionSegmentInput[], previousCamera?: string): DirectionContext {
  return {
    styleId: ctx.project.styleId,
    preferredEffects: ctx.style.preferredEffects,
    preferredTransitions: ctx.style.preferredTransitions,
    prohibitedEffects: ctx.style.prohibitedEffects,
    animationIntensity: ctx.style.animationIntensity,
    segments: inputs,
    availableImages: available,
    previousCamera,
    defaultSceneSeconds: ctx.style.pacing.defaultSceneSeconds,
  };
}

export async function runDirection(ctx: StageContext, analysis: ScriptAnalysis, durationMs: number): Promise<DirectionOutput> {
  const { llm } = ctx.providers;
  const p = ctx.project;
  const scenes = listScenes(p.id);
  const segments = scenes.map((s) => s.segment);
  const words = listWordTimestamps(p.id);
  const timings = segmentTimings(ctx.script, words, segments, durationMs);
  const available = imageKeysFor(segments);
  const availableSet = new Set(available);
  const previous = getCheckpoint<DirectionOutput>(p.id, "DIRECTION")?.output;

  const hashes: Record<string, string> = {};
  const todo: SceneRecord[] = [];
  for (const scene of scenes) {
    const t = timings[scene.segment.id];
    const h = directionHash(ctx, scene.segment, t.endMs - t.startMs, available);
    hashes[scene.segment.id] = h;
    // Without a previous checkpoint this stage was interrupted mid-run (restart, pause): keep what it
    // already directed. Storyboard changes clear a scene's direction, so stale ones aren't reused.
    const reusable = scene.direction && (scene.locked || previous?.hashes[scene.segment.id] === h || (!previous && scene.status === "directed"));
    if (!reusable) todo.push(scene);
  }
  ctx.emit("stage.progress", `Directing ${todo.length} of ${scenes.length} scenes`, { done: scenes.length - todo.length, total: scenes.length });

  // Smaller calls in parallel: one long call of 12+ scenes takes minutes and risks the timeout.
  const CHUNK = Number(process.env.DIRECTION_CHUNK ?? 8);
  const PARALLEL = Number(process.env.DIRECTION_CONCURRENCY ?? 4);
  let done = scenes.length - todo.length;
  const chunks: SceneRecord[][] = [];
  for (let c = 0; c < todo.length; c += CHUNK) chunks.push(todo.slice(c, c + CHUNK));
  await runPool(chunks, PARALLEL, async (chunk) => {
    ctx.checkpoint();
    const inputs: DirectionSegmentInput[] = chunk.map((s) => ({ segment: s.segment, text: segmentText(ctx, s.segment), durationMs: timings[s.segment.id].endMs - timings[s.segment.id].startMs, position: timings[s.segment.id].startMs / Math.max(1, durationMs) }));
    const prevScene = scenes[scenes.indexOf(chunk[0]) - 1];
    const dctx = baseContext(ctx, available, inputs, prevScene?.direction?.beats.at(-1)?.camera?.type);
    const system = directionSystem(ctx.style);
    const user = directionUser(dctx, analysis);
    ctx.emit("progress.direction", `Directing scenes ${scenes.indexOf(chunk[0]) + 1}–${scenes.indexOf(chunk[chunk.length - 1]) + 1} (${chunks.length} calls, ${Math.min(PARALLEL, chunks.length)} in parallel)`, { done, total: scenes.length });
    let directed: DirectedSegment[];
    try {
      const { data } = await billed(
        { projectId: p.id, provider: llm.id, model: llm.model, requestType: "llm", estimateUsd: llm.estimateCost(estimateTokens(system + user), chunk.length * 420), logicalKey: `${p.id}:direction:${stableHash(chunk.map((s) => hashes[s.segment.id])).slice(0, 20)}` },
        (key) => llm.generateJson({ task: "direction", system, user, schema: DirectionChunkSchema, maxOutputTokens: Math.min(16000, 800 + chunk.length * 700), temperature: 0.6, context: dctx }, { signal: ctx.signal, idempotencyKey: key }),
        (r) => llm.estimateCost(r.usage.inputTokens ?? 0, r.usage.outputTokens ?? 0),
      );
      directed = data.segments;
    } catch (err) {
      if ((err as Error).name === "BudgetExceededError" || (err as Error).name === "CancelledError" || (err as Error).name === "UnknownOutcomeError") throw err;
      if (ctx.signal.aborted) throw err;
      // The LLM failed for this chunk; keep production going with rule-based direction and say so.
      ctx.emit("warning", `Director LLM failed for scenes ${scenes.indexOf(chunk[0]) + 1}–${scenes.indexOf(chunk[chunk.length - 1]) + 1}; used rule-based direction (${(err as Error).message.slice(0, 160)})`);
      directed = heuristicDirection(dctx);
    }
    const byId = new Map(directed.map((d) => [d.segmentId, d]));
    const fallback = new Map(heuristicDirection(dctx).map((d) => [d.segmentId, d]));
    for (const s of chunk) {
      let d = byId.get(s.segment.id);
      if (!d) {
        ctx.emit("warning", `Director omitted ${s.segment.id}; used rule-based direction`);
        d = fallback.get(s.segment.id)!;
      }
      const t = timings[s.segment.id];
      updateScene(s.id, { direction: sanitizeDirection(d, s.segment, availableSet, t.endMs - t.startMs, ctx.style.limits.minSceneSeconds), status: "directed", error: null }, "directed");
      done++;
    }
    ctx.emit("progress.direction", `Directed ${done} of ${scenes.length} scenes`, { done, total: scenes.length });
  });
  return { hashes, timings };
}

/** Re-directs a single scene following a user instruction. */
export async function redirectScene(ctx: StageContext, analysis: ScriptAnalysis, sceneId: string, instruction: string, durationMs: number): Promise<DirectedSegment> {
  const { llm } = ctx.providers;
  const scenes = listScenes(ctx.project.id);
  const scene = scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error("Scene not found");
  const words = listWordTimestamps(ctx.project.id);
  const timings = segmentTimings(ctx.script, words, scenes.map((s) => s.segment), durationMs);
  const available = imageKeysFor(scenes.map((s) => s.segment));
  const t = timings[scene.segment.id];
  const input: DirectionSegmentInput = { segment: scene.segment, text: segmentText(ctx, scene.segment), durationMs: t.endMs - t.startMs, position: t.startMs / Math.max(1, durationMs) };
  const rctx: RedirectContext = { ...baseContext(ctx, available, [input]), instruction, current: scene.direction };
  const system = directionSystem(ctx.style);
  const user = redirectUser(directionUser(rctx, analysis), instruction, scene.direction);
  const { data } = await billed(
    { projectId: ctx.project.id, sceneId, provider: llm.id, model: llm.model, requestType: "llm", estimateUsd: llm.estimateCost(estimateTokens(system + user), 700), logicalKey: `${ctx.project.id}:redirect:${sceneId}:${stableHash([instruction, scene.version]).slice(0, 16)}` },
    (key) => llm.generateJson({ task: "redirect", system, user, schema: DirectionChunkSchema, maxOutputTokens: 2500, temperature: 0.7, context: rctx }, { signal: ctx.signal, idempotencyKey: key }),
    (r) => llm.estimateCost(r.usage.inputTokens ?? 0, r.usage.outputTokens ?? 0),
  );
  const d = data.segments.find((x) => x.segmentId === scene.segment.id) ?? data.segments[0];
  const clean = sanitizeDirection(d, scene.segment, new Set(available), t.endMs - t.startMs, ctx.style.limits.minSceneSeconds);
  updateScene(sceneId, { direction: clean, status: "directed" }, `redirected: ${instruction.slice(0, 120)}`);
  return clean;
}

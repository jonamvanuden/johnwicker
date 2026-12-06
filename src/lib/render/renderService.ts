import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { getConfig } from "../config";
import { billed } from "../costs/ledger";
import { getDb, now } from "../db";
import type { ScriptAnalysis } from "../domain/agentSchemas";
import { toSrt, youtubeTimestamp } from "../export/formats";
import type { JobRecord } from "../jobs/queue";
import { log } from "../log";
import { validateManifest } from "../manifest/validate";
import { CancelledError } from "../pipeline/context";
import type { JobRuntime } from "../pipeline/orchestrator";
import { getProviders } from "../providers";
import { getAsset } from "../repo/assets";
import { emit } from "../repo/events";
import { getProject, setStatus } from "../repo/projects";
import { listScenes } from "../repo/scenes";
import { costSummary } from "../costs/ledger";
import { getCheckpoint, getManifest, listWordTimestamps } from "../repo/timeline";
import { getStorage } from "../storage/assetStorage";
import { getStyleVersion } from "../repo/styles";
import { startAssetServer } from "./assetServer";

export const COMPOSITION_ID = "StopSlopVideo";

let bundlePromise: Promise<string> | undefined;

/** Bundles the Remotion project once per worker process. */
async function getBundle(): Promise<string> {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      const { bundle } = await import("@remotion/bundler");
      const entryPoint = path.resolve(process.cwd(), "src/remotion/index.ts");
      log.info("render.bundle", { entryPoint });
      return bundle({ entryPoint, outDir: path.join(os.tmpdir(), "stopslop-remotion-bundle") });
    })().catch((err) => {
      bundlePromise = undefined;
      throw err;
    });
  }
  return bundlePromise;
}

const MetadataSchema = z.object({
  titles: z.array(z.string().max(100)).min(1).max(6),
  description: z.string().max(5000),
});

async function writeMetadata(projectId: string, outDir: string, fps: number) {
  const project = getProject(projectId)!;
  const analysis = getCheckpoint<ScriptAnalysis>(projectId, "SCRIPT_ANALYSIS")?.output;
  const words = listWordTimestamps(projectId);
  const { tokenizeScript } = await import("../timeline/script");
  const { getScript } = await import("../repo/projects");
  const script = tokenizeScript(getScript(projectId)!.text);
  const chapters = (analysis?.chapters ?? []).map((c) => {
    const w = words.find((x) => x.scriptWordIndex === script.sentences[c.startSentence]?.startWord);
    return { title: c.title, startMs: c.startSentence === 0 ? 0 : (w?.startMs ?? 0) };
  });
  // YouTube requires the first chapter at 0:00 and chapters of at least 10 s.
  const ytChapters = chapters.filter((c, i) => i === 0 || c.startMs - chapters[i - 1].startMs >= 10_000);
  const chapterText = ytChapters.map((c) => `${youtubeTimestamp(c.startMs)} ${c.title}`).join("\n");
  const fallback = {
    titles: [project.title, analysis ? `${analysis.mainSubject}: what really happened` : project.title].slice(0, 2),
    description: `${analysis?.openingHook.summary ?? project.title}\n\nChapters:\n${chapterText}`,
  };
  let meta = fallback;
  try {
    const { llm } = getProviders();
    const user = `Title: ${project.title}\nSubject: ${analysis?.mainSubject}\nHook: ${analysis?.openingHook.summary}\nKey arguments:\n- ${(analysis?.keyArguments ?? []).slice(0, 8).join("\n- ")}\nChapters:\n${chapterText}`;
    const res = await billed(
      { projectId, provider: llm.id, model: llm.model, requestType: "llm", estimateUsd: llm.estimateCost(1200, 900), logicalKey: `${projectId}:metadata:${Date.now()}` },
      (key) => llm.generateJson({ task: "metadata", system: "You write YouTube metadata for a documentary channel. Return JSON {titles: string[] (5 options, max 70 chars, no clickbait lies), description: string (2 short paragraphs, then the chapter list exactly as given)}.", user, schema: MetadataSchema, maxOutputTokens: 1200, context: fallback }, { idempotencyKey: key }),
    );
    meta = res.data;
  } catch (err) {
    log.warn("render.metadata_failed", { error: (err as Error).message });
  }
  fs.writeFileSync(path.join(outDir, "youtube-metadata.json"), JSON.stringify({ ...meta, chapters: ytChapters.map((c) => ({ timestamp: youtubeTimestamp(c.startMs), title: c.title })) }, null, 2));
  fs.writeFileSync(path.join(outDir, "chapters.txt"), chapterText + "\n");
  void fps;
}

/** Renders a manifest to MP4 plus the export bundle. Runs inside the worker process. */
export async function renderJob(job: JobRecord, rt: JobRuntime & { progress(p: number): void }): Promise<void> {
  const record = getManifest(job.manifestId!);
  if (!record) throw new Error(`Manifest ${job.manifestId} not found`);
  const project = getProject(job.projectId);
  if (!project) throw new Error("Project not found");
  const style = getStyleVersion(project.styleId, project.styleVersion)?.definition;
  const storage = getStorage();
  const check = validateManifest(record.manifest, {
    assetExists: (id) => {
      const a = getAsset(id);
      return !!a && a.status === "ready" && !!a.filePath && storage.exists(a.filePath);
    },
    limits: style?.limits,
    prohibitedEffects: style?.prohibitedEffects,
  });
  if (!check.ok || !check.manifest) throw new Error(`Manifest invalid: ${check.errors.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  const manifest = check.manifest;
  const preset = job.preset ?? "final";

  if (preset === "final") setStatus(project.id, "RENDERING");
  emit(project.id, "render.start", `Rendering ${preset} (${manifest.scenes.length} scenes, ${(manifest.durationFrames / manifest.fps).toFixed(0)}s)`, { preset, jobId: job.id });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(getConfig().rendersDir, project.id, `${stamp}-${preset}`);
  fs.mkdirSync(outDir, { recursive: true });

  const server = await startAssetServer(Object.keys(manifest.assets));
  const { renderMedia, selectComposition, renderStill, makeCancelSignal } = await import("@remotion/renderer");
  const { cancelSignal, cancel } = makeCancelSignal();
  const onAbort = () => cancel();
  rt.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const serveUrl = await getBundle();
    const inputProps = { manifest, assetUrls: Object.fromEntries(Object.keys(manifest.assets).map((id) => [id, server.urlFor(id)])), sceneId: null };
    const composition = await selectComposition({ serveUrl, id: COMPOSITION_ID, inputProps });
    const fileName = preset === "final" ? "final.mp4" : "preview.mp4";
    let lastEmit = 0;
    await renderMedia({
      composition,
      serveUrl,
      codec: "h264",
      audioCodec: "aac",
      pixelFormat: "yuv420p",
      crf: preset === "final" ? 18 : 30,
      scale: preset === "final" ? 1 : 0.5,
      outputLocation: path.join(outDir, fileName),
      inputProps,
      concurrency: Math.max(1, Math.floor(os.cpus().length / Math.max(1, getConfig().limits.renderConcurrency)) - 1) || 1,
      cancelSignal,
      onProgress: ({ progress, renderedFrames }: { progress: number; renderedFrames: number }) => {
        rt.progress(progress);
        if (Date.now() - lastEmit > 2000) {
          lastEmit = Date.now();
          emit(project.id, "progress.render", `Rendering frames ${renderedFrames} of ${manifest.durationFrames}`, { done: renderedFrames, total: manifest.durationFrames, progress });
        }
      },
    });
    rt.heartbeat();

    if (preset === "final") {
      emit(project.id, "progress.render", "Writing export bundle");
      // Thumbnail: a still from the thumbnail scene.
      const thumbScene = manifest.scenes.find((s) => s.layers.some((l) => l.type === "image" && l.assetId === project.thumbnailAssetId)) ?? manifest.scenes[0];
      await renderStill({ composition, serveUrl, inputProps, output: path.join(outDir, "thumbnail.png"), frame: thumbScene.startFrame + Math.floor(thumbScene.durationFrames / 2), imageFormat: "png" });

      const narration = manifest.tracks.find((t) => t.role === "narration");
      const narrationAsset = narration ? getAsset(narration.assetId) : undefined;
      if (narrationAsset?.filePath) fs.copyFileSync(storage.localPath(narrationAsset.filePath), path.join(outDir, "narration.wav"));
      fs.writeFileSync(path.join(outDir, "subtitles.srt"), toSrt(manifest.captions, manifest.fps));
      fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
      fs.writeFileSync(path.join(outDir, "storyboard.json"), JSON.stringify(listScenes(project.id).map((s) => ({ id: s.id, locked: s.locked, segment: s.segment, direction: s.direction })), null, 2));
      fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });
      const assetIndex: unknown[] = [];
      for (const id of Object.keys(manifest.assets)) {
        const a = getAsset(id);
        if (!a?.filePath) continue;
        const name = `${a.key}.v${a.version}${path.extname(a.filePath)}`;
        fs.copyFileSync(storage.localPath(a.filePath), path.join(outDir, "assets", name));
        assetIndex.push({ file: `assets/${name}`, id: a.id, type: a.type, model: a.model, prompt: a.prompt, source: a.source, license: a.license, illustrative: a.illustrative, contentHash: a.contentHash, costUsd: a.costUsd });
      }
      fs.writeFileSync(path.join(outDir, "assets", "index.json"), JSON.stringify(assetIndex, null, 2));
      const alignment = getCheckpoint<{ matchRatio: number; deviations: unknown[] }>(project.id, "AUDIO_ALIGNMENT")?.output;
      fs.writeFileSync(
        path.join(outDir, "production-report.json"),
        JSON.stringify(
          {
            project: { id: project.id, title: project.title, style: `${project.styleId}@${project.styleVersion}`, voice: project.voice, imageModel: project.imageModel, mode: project.mode },
            renderedAt: now(),
            rendererVersion: manifest.rendererVersion,
            manifestVersion: record.version,
            video: { fps: manifest.fps, width: manifest.width, height: manifest.height, durationSeconds: manifest.durationFrames / manifest.fps, scenes: manifest.scenes.length, uniqueImages: Object.values(manifest.assets).filter((a) => a.type === "image").length, illustrativeScenes: manifest.scenes.filter((s) => s.illustrative).length },
            alignment: alignment ? { matchRatio: alignment.matchRatio, deviations: alignment.deviations.length } : null,
            costs: costSummary(project.id),
            validationWarnings: check.warnings,
          },
          null,
          2,
        ),
      );
      await writeMetadata(project.id, outDir, manifest.fps);
    }

    getDb().run("UPDATE render_jobs SET output_dir = ?, progress = 1 WHERE id = ?", outDir, job.id);
    if (preset === "final") setStatus(project.id, "COMPLETED", { error: null, resumeStage: null });
    emit(project.id, "render.complete", `${preset === "final" ? "Final video" : "Preview"} rendered`, { preset, outputDir: path.relative(getConfig().rendersDir, outDir), jobId: job.id });
  } catch (err) {
    const cancelled = rt.signal.aborted || err instanceof CancelledError;
    if ((rt.signal.reason as Error | undefined)?.message === "shutdown") throw err;
    if (preset === "final") setStatus(project.id, cancelled ? "PAUSED" : "FAILED", { error: cancelled ? null : (err as Error).message.slice(0, 2000), resumeStage: "RENDERING" });
    emit(project.id, cancelled ? "render.cancelled" : "error", cancelled ? "Render cancelled" : `Render failed: ${(err as Error).message.slice(0, 400)}`, { preset });
    throw err;
  } finally {
    rt.signal.removeEventListener("abort", onAbort);
    await server.close();
  }
}

/** Latest completed render directory for a project. */
export function latestRenderDir(projectId: string, preset: "final" | "preview" = "final"): string | undefined {
  const r = getDb().get<{ output_dir: string | null }>("SELECT output_dir FROM render_jobs WHERE project_id = ? AND preset = ? AND status = 'completed' AND output_dir IS NOT NULL ORDER BY updated_at DESC LIMIT 1", projectId, preset);
  return r?.output_dir ?? undefined;
}

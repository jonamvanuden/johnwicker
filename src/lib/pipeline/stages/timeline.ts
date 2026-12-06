import { synthSfx } from "../../audio/pcm";
import { createAssetVersion, getAsset, latestAssets, storeAssetData } from "../../repo/assets";
import { updateProject } from "../../repo/projects";
import { listScenes } from "../../repo/scenes";
import { listWordTimestamps, saveManifest } from "../../repo/timeline";
import { getStorage } from "../../storage/assetStorage";
import { validateManifest } from "../../manifest/validate";
import { compileTimeline } from "../../timeline/compile";
import type { StageContext } from "../context";
import type { NarrationOutput } from "./narration";

export interface TimelineOutput {
  manifestId: string;
  manifestVersion: number;
  durationFrames: number;
  scenes: number;
  warnings: string[];
}

export const VIDEO = { fps: 30, width: 1920, height: 1080 };

const SFX_KINDS = ["whoosh", "impact", "riser", "click"] as const;

async function ensureSfx(projectId: string) {
  const existing = latestAssets(projectId, { readyOnly: true });
  const out: Partial<Record<(typeof SFX_KINDS)[number], { assetId: string; mime: string }>> = {};
  for (const kind of SFX_KINDS) {
    let a = existing.get(`sfx_${kind}`);
    if (!a) {
      a = createAssetVersion({ projectId, key: `sfx_${kind}`, type: "audio_segment", source: "synthesized", license: "generated (no rights reserved)" });
      a = await storeAssetData(a.id, synthSfx(kind), "audio/wav");
    }
    out[kind] = { assetId: a.id, mime: "audio/wav" };
  }
  return out;
}

export async function compileAndValidate(ctx: StageContext, narration: NarrationOutput): Promise<TimelineOutput> {
  const p = ctx.project;
  const scenes = listScenes(p.id);
  const ready = latestAssets(p.id, { readyOnly: true });
  const images: Record<string, { assetId: string; mime: string; illustrative: boolean }> = {};
  for (const [key, a] of ready) if (a.type === "image" || a.type === "upload") if (a.mime?.startsWith("image/")) images[key] = { assetId: a.id, mime: a.mime, illustrative: a.illustrative };

  const narrationAsset = getAsset(narration.narrationAssetId);
  if (!narrationAsset?.mime) throw new Error("Narration asset missing");
  const music = ready.get("music");

  const { manifest, warnings } = compileTimeline({
    projectId: p.id,
    ...VIDEO,
    styleId: p.styleId,
    styleVersion: p.styleVersion,
    style: ctx.style,
    script: ctx.script,
    words: listWordTimestamps(p.id),
    durationMs: narration.durationMs,
    narration: { assetId: narrationAsset.id, mime: narrationAsset.mime },
    scenes: scenes.map((s) => ({ segment: s.segment, direction: s.direction })),
    images,
    sfx: ctx.style.sound.sfx ? await ensureSfx(p.id) : undefined,
    music: music?.mime?.startsWith("audio/") ? { assetId: music.id, mime: music.mime } : undefined,
  });

  const storage = getStorage();
  const result = validateManifest(manifest, {
    assetExists: (id) => {
      const a = getAsset(id);
      return !!a && a.status === "ready" && !!a.filePath && storage.exists(a.filePath);
    },
    limits: ctx.style.limits,
    prohibitedEffects: ctx.style.prohibitedEffects,
  });
  const allWarnings = [...warnings, ...result.warnings.map((w) => `${w.path}: ${w.message}`)];
  if (!result.ok || !result.manifest) {
    const msg = result.errors.slice(0, 10).map((e) => `${e.path}: ${e.message}`).join("; ");
    ctx.emit("error.validation", `Timeline validation failed: ${msg}`, { errors: result.errors.slice(0, 100) });
    throw new Error(`Timeline validation failed: ${msg}`);
  }
  const saved = saveManifest(p.id, result.manifest);

  // Thumbnail: the first illustrated scene of high importance, else the first image.
  const important = scenes.find((s) => s.segment.importance >= 0.7 && images[`img_${s.segment.id}`]) ?? scenes.find((s) => images[`img_${s.segment.id}`]);
  updateProject(p.id, { durationFrames: result.manifest.durationFrames, thumbnailAssetId: important ? images[`img_${important.segment.id}`].assetId : null });

  if (allWarnings.length) ctx.emit("timeline.warnings", `${allWarnings.length} timeline warnings`, { warnings: allWarnings.slice(0, 100) });
  ctx.emit("stage.detail", `Timeline v${saved.version}: ${result.manifest.scenes.length} scenes, ${(result.manifest.durationFrames / result.manifest.fps).toFixed(1)}s`, { manifestId: saved.id });
  return { manifestId: saved.id, manifestVersion: saved.version, durationFrames: result.manifest.durationFrames, scenes: result.manifest.scenes.length, warnings: allWarnings };
}

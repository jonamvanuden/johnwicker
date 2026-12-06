import { findIncompatibilities, getEffect, parseEffectParams, type LayerType } from "../effects/registry";
import type { StyleLimits } from "../styles/schema";
import { ManifestSchema, type Layer, type Manifest } from "./schema";

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ManifestValidationResult {
  ok: boolean;
  manifest?: Manifest;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ValidateOptions {
  /** Returns true if the asset exists and is ready. */
  assetExists?: (assetId: string) => boolean;
  limits?: Partial<StyleLimits>;
  prohibitedEffects?: string[];
}

/**
 * Validates a manifest before preview or rendering. Rejects missing assets,
 * invalid durations, unknown effects and unsupported parameters. Effect
 * parameters are replaced by their parsed (defaulted) values.
 */
export function validateManifest(input: unknown, opts: ValidateOptions = {}): ManifestValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const parsed = ManifestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      warnings,
    };
  }
  const m = structuredClone(parsed.data);
  const prohibited = new Set(opts.prohibitedEffects ?? []);
  const limits = opts.limits ?? {};

  const checkAsset = (assetId: string, path: string) => {
    if (!m.assets[assetId]) errors.push({ path, message: `Asset "${assetId}" is not declared in manifest.assets` });
    else if (opts.assetExists && !opts.assetExists(assetId)) errors.push({ path, message: `Asset "${assetId}" is missing or not ready` });
  };

  const checkEffect = (ref: { type: string; parameters: Record<string, unknown> }, layerType: LayerType, path: string) => {
    const def = getEffect(ref.type);
    if (!def) {
      errors.push({ path, message: `Unknown effect "${ref.type}"` });
      return;
    }
    if (!def.layerTypes.includes(layerType)) errors.push({ path, message: `Effect "${ref.type}" is not supported on ${layerType} layers` });
    if (prohibited.has(ref.type)) errors.push({ path, message: `Effect "${ref.type}" is prohibited by the style profile` });
    const p = parseEffectParams(ref.type, ref.parameters);
    if (!p.ok) errors.push({ path, message: p.error });
    else ref.parameters = p.value;
  };

  // Tracks
  m.tracks.forEach((t, i) => {
    checkAsset(t.assetId, `tracks.${i}.assetId`);
    if (t.startFrame >= m.durationFrames) errors.push({ path: `tracks.${i}.startFrame`, message: "Track starts after the end of the video" });
  });
  if (!m.tracks.some((t) => t.role === "narration")) warnings.push({ path: "tracks", message: "No narration track" });

  // Scenes: sorted, contiguous, covering [0, durationFrames)
  let cursor = 0;
  let flashes = 0;
  let sameCameraRun = 0;
  let lastCamera: string | undefined;

  m.scenes.forEach((scene, si) => {
    const sp = `scenes.${si}`;
    if (scene.startFrame !== cursor) {
      errors.push({ path: `${sp}.startFrame`, message: `Scene must start at frame ${cursor} (scenes must be contiguous), got ${scene.startFrame}` });
    }
    cursor = scene.startFrame + scene.durationFrames;

    // Layout
    const layout = getEffect(scene.layout);
    if (!layout || layout.category !== "layout") errors.push({ path: `${sp}.layout`, message: `Unknown layout "${scene.layout}"` });

    // Transition
    const tr = getEffect(scene.transition.type);
    if (!tr || tr.category !== "transition") errors.push({ path: `${sp}.transition.type`, message: `Unknown transition "${scene.transition.type}"` });
    else {
      if (prohibited.has(tr.id)) errors.push({ path: `${sp}.transition.type`, message: `Transition "${tr.id}" is prohibited by the style profile` });
      const p = parseEffectParams(tr.id, scene.transition.parameters);
      if (!p.ok) errors.push({ path: `${sp}.transition.parameters`, message: p.error });
      else scene.transition.parameters = p.value;
      if (tr.id === "flash_cut") flashes++;
    }
    if (scene.transition.durationFrames >= scene.durationFrames) {
      errors.push({ path: `${sp}.transition.durationFrames`, message: "Transition must be shorter than its scene" });
    }
    if (si === 0 && scene.transition.durationFrames > 0 && !["fade_from_black"].includes(scene.transition.type)) {
      warnings.push({ path: `${sp}.transition`, message: "First scene has a transition but no previous scene" });
    }
    if (limits.transitionMs && scene.transition.durationFrames > 0) {
      const ms = (scene.transition.durationFrames / m.fps) * 1000;
      const [lo, hi] = limits.transitionMs;
      if (ms < lo - 1 || ms > hi + 1) warnings.push({ path: `${sp}.transition.durationFrames`, message: `Transition ${Math.round(ms)}ms outside ${lo}-${hi}ms` });
    }
    if (limits.maxSceneSeconds && scene.durationFrames / m.fps > limits.maxSceneSeconds * 1.5) {
      warnings.push({ path: `${sp}.durationFrames`, message: `Scene is ${(scene.durationFrames / m.fps).toFixed(1)}s long` });
    }

    scene.effects.forEach((e, ei) => checkEffect(e, "scene", `${sp}.effects.${ei}`));
    for (const [a, b] of findIncompatibilities(scene.effects.map((e) => e.type))) {
      errors.push({ path: `${sp}.effects`, message: `Incompatible scene effects: ${a} + ${b}` });
    }

    let animated = 0;
    let sceneCamera: string | undefined;
    scene.layers.forEach((layer, li) => {
      const lp = `${sp}.layers.${li}`;
      if (layer.startFrame + layer.durationFrames > scene.durationFrames) {
        errors.push({ path: lp, message: `Layer ends at ${layer.startFrame + layer.durationFrames} beyond scene duration ${scene.durationFrames}` });
      }
      animated += countAnimations(layer);
      switch (layer.type) {
        case "image":
        case "video": {
          checkAsset(layer.assetId, `${lp}.assetId`);
          layer.effects.forEach((e, ei) => checkEffect(e, layer.type, `${lp}.effects.${ei}`));
          for (const [a, b] of findIncompatibilities(layer.effects.map((e) => e.type))) {
            errors.push({ path: `${lp}.effects`, message: `Incompatible effects: ${a} + ${b}` });
          }
          const cam = layer.effects.find((e) => getEffect(e.type)?.category === "camera");
          if (cam && !sceneCamera) sceneCamera = cam.type;
          for (const e of layer.effects) {
            if (["slow_zoom_in", "slow_zoom_out", "fast_zoom_in"].includes(e.type) && limits.zoomRange) {
              const from = Number(e.parameters.from ?? 1);
              const to = Number(e.parameters.to ?? 1);
              const delta = Math.abs(to - from) / Math.min(from, to);
              if (delta > limits.zoomRange[1] + 0.001) warnings.push({ path: `${lp}.effects`, message: `Zoom of ${(delta * 100).toFixed(0)}% exceeds ${(limits.zoomRange[1] * 100).toFixed(0)}%` });
            }
            if (e.type === "camera_shake" && limits.maxShakeAmplitude !== undefined && Number(e.parameters.amplitude ?? 0) > limits.maxShakeAmplitude) {
              errors.push({ path: `${lp}.effects`, message: `camera_shake amplitude exceeds style limit ${limits.maxShakeAmplitude}` });
            }
          }
          break;
        }
        case "text": {
          const anim = getEffect(layer.animation);
          if (!anim || anim.category !== "typography") errors.push({ path: `${lp}.animation`, message: `Unknown text animation "${layer.animation}"` });
          else {
            if (prohibited.has(anim.id)) errors.push({ path: `${lp}.animation`, message: `Animation "${anim.id}" is prohibited by the style profile` });
            const p = parseEffectParams(anim.id, layer.animationParams);
            if (!p.ok) errors.push({ path: `${lp}.animationParams`, message: p.error });
            else layer.animationParams = p.value;
          }
          const wps = limits.readingWordsPerSecond ?? 3;
          const words = layer.content.trim().split(/\s+/).length;
          const minFrames = Math.ceil((words / wps) * m.fps * 0.75);
          if (layer.durationFrames < Math.min(minFrames, scene.durationFrames)) {
            warnings.push({ path: lp, message: `Text "${layer.content.slice(0, 40)}" visible for ${(layer.durationFrames / m.fps).toFixed(1)}s, may be too short to read` });
          }
          break;
        }
        case "graphic": {
          const g = getEffect(layer.graphic);
          if (!g || g.category !== "graphic") errors.push({ path: `${lp}.graphic`, message: `Unknown graphic "${layer.graphic}"` });
          else {
            if (prohibited.has(g.id)) errors.push({ path: `${lp}.graphic`, message: `Graphic "${g.id}" is prohibited by the style profile` });
            const p = parseEffectParams(g.id, layer.parameters);
            if (!p.ok) errors.push({ path: `${lp}.parameters`, message: p.error });
            else layer.parameters = p.value;
          }
          break;
        }
      }
    });

    if (limits.maxSimultaneousAnimations && animated > limits.maxSimultaneousAnimations + 1) {
      warnings.push({ path: sp, message: `${animated} simultaneous animations (limit ${limits.maxSimultaneousAnimations})` });
    }
    if (sceneCamera && sceneCamera === lastCamera && sceneCamera !== "static_hold") sameCameraRun++;
    else sameCameraRun = 1;
    lastCamera = sceneCamera;
    if (limits.maxConsecutiveSameCamera && sameCameraRun > limits.maxConsecutiveSameCamera + 1) {
      warnings.push({ path: sp, message: `Camera "${sceneCamera}" repeated ${sameCameraRun} times in a row` });
    }
  });

  if (cursor !== m.durationFrames) {
    errors.push({ path: "durationFrames", message: `Scenes cover ${cursor} frames but durationFrames is ${m.durationFrames}` });
  }
  const minutes = m.durationFrames / m.fps / 60;
  if (limits.maxFlashesPerMinute !== undefined && flashes > Math.max(1, limits.maxFlashesPerMinute * minutes)) {
    errors.push({ path: "scenes", message: `${flashes} flash cuts exceed ${limits.maxFlashesPerMinute}/minute` });
  }

  m.captions.forEach((c, i) => {
    if (c.endFrame <= c.startFrame) errors.push({ path: `captions.${i}`, message: "Caption must end after it starts" });
  });

  return { ok: errors.length === 0, manifest: errors.length === 0 ? m : undefined, errors, warnings };
}

function countAnimations(layer: Layer): number {
  switch (layer.type) {
    case "image":
    case "video":
      return layer.effects.filter((e) => ["camera"].includes(getEffect(e.type)?.category ?? "")).length;
    case "text":
      return layer.animation === "static_hold" ? 0 : 1;
    case "graphic":
      return 1;
  }
}

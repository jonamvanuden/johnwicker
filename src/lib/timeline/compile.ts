import type { DirectedBeat, DirectedSegment, StoryboardSegment } from "../domain/agentSchemas";
import { CAMERA_EFFECTS, findIncompatibilities, getEffect, parseEffectParams } from "../effects/registry";
import { MANIFEST_SCHEMA_VERSION, RENDERER_VERSION, type AudioTrack, type EffectRef, type Layer, type ManifestInput, type Scene } from "../manifest/schema";
import type { StyleDefinition } from "../styles/schema";
import { findPhrase, type TokenizedScript } from "./script";

/**
 * Compiles storyboard + direction + narration timing into a render manifest.
 * Pure and deterministic. Narration timing is authoritative: every cut lands
 * on real word timestamps; the LLM never decides durations directly.
 */

export interface WordTime {
  scriptWordIndex: number;
  startMs: number;
  endMs: number;
}

export interface CompileInput {
  projectId: string;
  fps: number;
  width: number;
  height: number;
  styleId: string;
  styleVersion: number;
  style: StyleDefinition;
  script: TokenizedScript;
  words: WordTime[];
  durationMs: number;
  narration: { assetId: string; mime: string };
  scenes: { segment: StoryboardSegment; direction: DirectedSegment | null }[];
  images: Record<string, { assetId: string; mime: string; illustrative: boolean } | undefined>;
  sfx?: Partial<Record<"whoosh" | "impact" | "riser" | "click", { assetId: string; mime: string }>>;
  music?: { assetId: string; mime: string };
}

export interface CompileResult {
  manifest: ManifestInput;
  warnings: string[];
  segmentTimings: Record<string, { startMs: number; endMs: number }>;
}

const LEAD_MS = 90;

/** Segment boundaries from word timestamps: a cut lands just before the segment's first spoken word. */
export function segmentTimings(script: TokenizedScript, words: WordTime[], segments: StoryboardSegment[], durationMs: number): Record<string, { startMs: number; endMs: number }> {
  const byIndex = new Map(words.map((w) => [w.scriptWordIndex, w]));
  const starts = segments.map((seg, i) => {
    if (i === 0) return 0;
    const firstWord = script.sentences[seg.startSentence]?.startWord;
    const w = firstWord !== undefined ? byIndex.get(firstWord) : undefined;
    return w ? Math.max(0, w.startMs - LEAD_MS) : NaN;
  });
  // Fill unknowns by interpolation and enforce monotonicity.
  for (let i = 0; i < starts.length; i++) {
    if (!Number.isNaN(starts[i])) continue;
    let j = i;
    while (j < starts.length && Number.isNaN(starts[j])) j++;
    const left = starts[i - 1];
    const right = j < starts.length ? starts[j] : durationMs;
    for (let k = i; k < j; k++) starts[k] = left + ((right - left) * (k - i + 1)) / (j - i + 1);
    i = j - 1;
  }
  for (let i = 1; i < starts.length; i++) if (starts[i] < starts[i - 1]) starts[i] = starts[i - 1];
  const out: Record<string, { startMs: number; endMs: number }> = {};
  segments.forEach((seg, i) => (out[seg.id] = { startMs: Math.round(starts[i]), endMs: Math.round(i + 1 < starts.length ? starts[i + 1] : durationMs) }));
  return out;
}

const INTENSITY_ZOOM = { restrained: 0.08, balanced: 0.12, energetic: 0.16 } as const;

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

export function compileTimeline(input: CompileInput): CompileResult {
  const { style, fps } = input;
  const warnings: string[] = [];
  const prohibited = new Set(style.prohibitedEffects);
  const allowed = (id: string) => !!getEffect(id) && !prohibited.has(id);
  const toFrame = (ms: number) => Math.round((ms * fps) / 1000);
  const durationFrames = Math.max(1, Math.ceil((input.durationMs * fps) / 1000));
  const minBeatMs = style.limits.minSceneSeconds * 1000;
  const byWord = new Map(input.words.map((w) => [w.scriptWordIndex, w]));
  const timings = segmentTimings(input.script, input.words, input.scenes.map((s) => s.segment), input.durationMs);

  const assets: ManifestInput["assets"] = {};
  const useAsset = (assetId: string, type: "image" | "audio" | "video", mime: string, illustrative = false) => {
    assets[assetId] = { type, mime, illustrative };
    return assetId;
  };

  const resolveImage = (key: string | null | undefined, segment: StoryboardSegment) => {
    if (!key) return undefined;
    const img = input.images[key];
    if (img) return img;
    const own = input.images[`img_${segment.id}`] ?? (segment.reuseOf ? input.images[`img_${segment.reuseOf}`] : undefined);
    if (own) {
      warnings.push(`${segment.id}: image "${key}" unavailable, used ${own.assetId}`);
      return own;
    }
    warnings.push(`${segment.id}: image "${key}" unavailable (generation failed or pending); typographic fallback used`);
    return undefined;
  };

  // ---- Beats → absolute times
  type PlannedBeat = { segment: StoryboardSegment; direction: DirectedSegment | null; beat: DirectedBeat | null; startMs: number; segWordFrom: number; segWordTo: number; first: boolean };
  const planned: PlannedBeat[] = [];
  for (const { segment, direction } of input.scenes) {
    const t = timings[segment.id];
    const from = input.script.sentences[segment.startSentence]?.startWord ?? 0;
    const to = input.script.sentences[segment.endSentence]?.endWord ?? from;
    const beats: (DirectedBeat | null)[] = direction?.beats.length ? direction.beats : [null];
    const starts: number[] = [];
    beats.forEach((b, i) => {
      if (i === 0) return starts.push(t.startMs);
      const at = b?.anchorText ? findPhrase(input.script, b.anchorText, from, to) : undefined;
      const w = at !== undefined ? byWord.get(at) : undefined;
      starts.push(w ? w.startMs - LEAD_MS : t.startMs + ((t.endMs - t.startMs) * i) / beats.length);
    });
    let lastStart = -Infinity;
    beats.forEach((b, i) => {
      const s = clamp(starts[i], t.startMs, t.endMs);
      const nextStart = i + 1 < beats.length ? clamp(starts[i + 1], t.startMs, t.endMs) : t.endMs;
      if (i > 0 && (s - lastStart < minBeatMs * 0.8 || nextStart - s < minBeatMs * 0.8)) {
        warnings.push(`${segment.id}: beat ${i + 1} dropped (too short)`);
        return;
      }
      lastStart = s;
      planned.push({ segment, direction, beat: b, startMs: s, segWordFrom: from, segWordTo: to, first: i === 0 });
    });
  }

  // ---- Beats → scenes
  const scenes: Scene[] = [];
  let lastCamera: string | undefined;
  let cameraRun = 0;
  let flashes = 0;
  const preferredCameras = style.preferredEffects.filter((e) => CAMERA_EFFECTS.includes(e) && allowed(e));
  const cameraPool = preferredCameras.length ? preferredCameras : CAMERA_EFFECTS.filter((c) => allowed(c) && !["camera_shake", "fast_zoom_in", "static_hold", "focus_reveal"].includes(c));
  const fallbackTransition = style.preferredTransitions.find(allowed) ?? "hard_cut";
  const zoomDefault = INTENSITY_ZOOM[style.animationIntensity];

  planned.forEach((pb, i) => {
    const startFrame = toFrame(pb.startMs);
    const endFrame = i + 1 < planned.length ? toFrame(planned[i + 1].startMs) : durationFrames;
    const sceneFrames = endFrame - startFrame;
    if (sceneFrames < 1) {
      warnings.push(`${pb.segment.id}: zero-length beat skipped`);
      return;
    }
    const sceneId = `scene_${String(scenes.length + 1).padStart(4, "0")}`;
    const beat = pb.beat;
    const layers: Layer[] = [];
    let illustrative = false;
    let layout = beat?.layout && getEffect(beat.layout)?.category === "layout" ? beat.layout : "fullscreen";
    const gDef = beat?.graphic ? getEffect(beat.graphic.type) : undefined;
    const gParams = beat?.graphic && gDef && gDef.category === "graphic" && allowed(gDef.id) ? parseEffectParams(gDef.id, beat.graphic.parameters) : undefined;
    const hasGraphic = !!gParams?.ok;
    if ((layout === "statistic_card" || layout === "document_view") && !hasGraphic) layout = "fullscreen";
    if (hasGraphic && ["animated_counter", "comparison_reveal", "progress_indicator"].includes(gDef!.id) && layout === "fullscreen") layout = "statistic_card";

    // Image layers
    const main = resolveImage(beat ? beat.image : pb.first ? `img_${pb.segment.id}` : null, pb.segment) ?? (!beat ? resolveImage(pb.segment.reuseOf ? `img_${pb.segment.reuseOf}` : null, pb.segment) : undefined);
    const secondary = resolveImage(beat?.secondaryImage, pb.segment);

    const imageEffects = (): EffectRef[] => {
      const effects: EffectRef[] = [];
      // Camera
      let cam = beat?.camera?.type;
      if (cam && !(allowed(cam) && getEffect(cam)?.category === "camera")) {
        warnings.push(`${sceneId}: camera "${cam}" not allowed, replaced`);
        cam = undefined;
      }
      if (!cam) cam = cameraPool[(scenes.length * 7) % Math.max(1, cameraPool.length)] ?? "static_hold";
      if (cam === lastCamera && cam !== "static_hold") {
        cameraRun++;
        if (cameraRun >= style.limits.maxConsecutiveSameCamera) {
          const alt = cameraPool.find((c) => c !== cam);
          if (alt) cam = alt;
          cameraRun = 1;
        }
      } else cameraRun = 1;
      lastCamera = cam;
      const params: Record<string, unknown> = { ...(beat?.camera?.type === cam ? beat.camera.parameters : {}) };
      if (cam === "slow_zoom_in" || cam === "slow_zoom_out" || cam === "fast_zoom_in") {
        const from = Number(params.from ?? (cam === "slow_zoom_out" ? 1 + zoomDefault : 1));
        const to = Number(params.to ?? (cam === "slow_zoom_out" ? 1 : 1 + zoomDefault));
        const lo = Math.min(from, to);
        const delta = clamp(Math.abs(to - from) / lo, style.limits.zoomRange[0], style.limits.zoomRange[1]);
        const [f, t] = cam === "slow_zoom_out" ? [1 + delta, 1] : [1, 1 + delta];
        Object.assign(params, { from: f, to: t });
      }
      if (cam.startsWith("pan_")) params.distance = clamp(Number(params.distance ?? zoomDefault * 0.6), 0.01, style.limits.zoomRange[1] * 0.7);
      if (cam === "camera_shake") params.amplitude = clamp(Number(params.amplitude ?? 6), 0, style.limits.maxShakeAmplitude);
      const ref: EffectRef = { type: cam, parameters: params };
      if (cam === "fast_zoom_in") ref.durationFrames = Math.min(sceneFrames, Math.round(fps * 0.7));
      if (cam === "camera_shake") ref.durationFrames = Math.min(sceneFrames, Math.round(fps * 0.5));
      effects.push(ref);
      // Director image effects (max 2), then style post-processing
      for (const e of (beat?.imageEffects ?? []).slice(0, 2)) {
        if (!allowed(e.type) || getEffect(e.type)?.category !== "image") {
          warnings.push(`${sceneId}: image effect "${e.type}" dropped`);
          continue;
        }
        effects.push({ type: e.type, parameters: e.parameters });
      }
      if (pb.segment.visualKind === "typography" || layout === "statistic_card") {
        if (!effects.some((e) => e.type === "gaussian_blur") && allowed("gaussian_blur") && !effects.some((e) => e.type === "focus_reveal")) effects.push({ type: "gaussian_blur", parameters: { radius: 10 } });
      }
      if (allowed("color_grade")) effects.push({ type: "color_grade", parameters: { ...style.colorGrading } });
      if (style.filmGrain > 0 && allowed("film_grain")) effects.push({ type: "film_grain", parameters: { amount: style.filmGrain } });
      // Remove incompatible combinations, keeping the earlier (higher-priority) effect.
      const kept: EffectRef[] = [];
      for (const e of effects) {
        if (findIncompatibilities([...kept.map((k) => k.type), e.type]).length) {
          warnings.push(`${sceneId}: dropped incompatible effect "${e.type}"`);
          continue;
        }
        const p = parseEffectParams(e.type, e.parameters);
        if (!p.ok) {
          warnings.push(`${sceneId}: ${p.error}`);
          continue;
        }
        kept.push({ ...e, parameters: p.value });
      }
      return kept;
    };

    if (main) {
      illustrative ||= main.illustrative;
      const isSplit = layout === "split_screen" && secondary;
      const isPip = layout === "picture_in_picture" && secondary;
      const crop = beat?.crop ?? undefined;
      layers.push({ id: `${sceneId}_img`, type: "image", assetId: useAsset(main.assetId, "image", main.mime, main.illustrative), startFrame: 0, durationFrames: sceneFrames, slot: isSplit ? "left" : isPip ? "background" : layout === "statistic_card" || pb.segment.visualKind === "typography" ? "background" : "main", crop, effects: imageEffects() });
      if (secondary && (isSplit || isPip)) {
        illustrative ||= secondary.illustrative;
        layers.push({ id: `${sceneId}_img2`, type: "image", assetId: useAsset(secondary.assetId, "image", secondary.mime, secondary.illustrative), startFrame: 0, durationFrames: sceneFrames, slot: isSplit ? "right" : "inset", effects: [] });
      } else if (layout === "split_screen" || layout === "picture_in_picture") layout = "fullscreen";
    } else if (layout === "split_screen" || layout === "picture_in_picture" || layout === "image_collage") layout = "fullscreen";

    const anchorFrame = (anchor: string | null | undefined): number => {
      if (!anchor) return 0;
      const at = findPhrase(input.script, anchor, pb.segWordFrom, pb.segWordTo);
      const w = at !== undefined ? byWord.get(at) : undefined;
      if (!w) return 0;
      return clamp(toFrame(w.startMs - LEAD_MS) - startFrame, 0, Math.max(0, sceneFrames - 1));
    };

    // Graphic layer
    if (beat?.graphic) {
      if (gDef && gParams?.ok) layers.push({ id: `${sceneId}_gfx`, type: "graphic", graphic: gDef.id, parameters: gParams.value, startFrame: 0, durationFrames: sceneFrames, slot: "main" });
      else warnings.push(`${sceneId}: graphic "${beat.graphic.type}" dropped (${gParams && !gParams.ok ? gParams.error : "unknown or prohibited"})`);
    }

    // Text layer
    const text = beat?.text ?? (!main && !layers.some((l) => l.type === "graphic") ? fallbackText(pb, input.script) : null);
    if (text) {
      let animation = allowed(text.animation) && getEffect(text.animation)?.category === "typography" ? text.animation : allowed("fade_in") ? "fade_in" : "word_reveal";
      let position = text.position;
      const fullScreenType = !main || pb.segment.visualKind === "typography" || text.styleToken === "chapter" || animation === "chapter_title";
      if (main && position === "center" && !fullScreenType) position = "lower_third"; // keep the subject visible
      if (animation === "chapter_title" && !text.content) animation = "fade_in";
      let start = anchorFrame(text.anchorText);
      const words = text.content.trim().split(/\s+/).length;
      const minFrames = Math.ceil((words / style.limits.readingWordsPerSecond + 0.6) * fps);
      if (sceneFrames - start < minFrames) start = Math.max(0, sceneFrames - minFrames);
      const emphasize = text.emphasize.filter((w) => text.content.toLowerCase().includes(w.toLowerCase()));
      layers.push({ id: `${sceneId}_txt`, type: "text", content: text.content, position, animation, animationParams: {}, styleToken: text.styleToken, emphasize, startFrame: start, durationFrames: sceneFrames - start, slot: "main" });
    }

    // Transition into this scene
    let tType = beat?.transition.type ?? (pb.first ? fallbackTransition : "hard_cut");
    let tMs = beat?.transition.durationMs ?? 0;
    if (!allowed(tType) || getEffect(tType)?.category !== "transition") {
      warnings.push(`${sceneId}: transition "${tType}" replaced`);
      tType = fallbackTransition;
    }
    if (scenes.length === 0 && tType !== "fade_from_black") tType = "hard_cut";
    if (tType === "flash_cut") {
      flashes++;
      const allowedFlashes = Math.max(1, Math.floor(style.limits.maxFlashesPerMinute * (input.durationMs / 60000)));
      if (flashes > allowedFlashes) tType = "hard_cut";
    }
    if (tType === "hard_cut") tMs = 0;
    else tMs = clamp(tMs || (style.limits.transitionMs[0] + style.limits.transitionMs[1]) / 2, style.limits.transitionMs[0], style.limits.transitionMs[1]);
    let tFrames = toFrame(tMs);
    if (tFrames >= sceneFrames) tFrames = Math.max(0, sceneFrames - 1);
    if (tFrames === 0 && tType !== "hard_cut") tType = "hard_cut";
    const tDef = parseEffectParams(tType, beat?.transition.type === tType ? beat.transition.parameters : {});

    const sceneEffects: EffectRef[] = [];
    if (main && style.vignette > 0 && allowed("vignette")) sceneEffects.push({ type: "vignette", parameters: { strength: style.vignette } });

    scenes.push({
      id: sceneId,
      segmentId: pb.segment.id,
      startFrame,
      durationFrames: sceneFrames,
      layout,
      transition: { type: tType, durationFrames: tFrames, parameters: tDef.ok ? tDef.value : {} },
      effects: sceneEffects,
      layers,
      illustrative,
    });
  });

  // Close gaps left by skipped beats so scenes stay contiguous.
  if (scenes.length) scenes[0] = { ...scenes[0], durationFrames: scenes[0].durationFrames + scenes[0].startFrame, startFrame: 0 };
  for (let i = 1; i < scenes.length; i++) {
    const prevEnd = scenes[i - 1].startFrame + scenes[i - 1].durationFrames;
    if (scenes[i].startFrame !== prevEnd) scenes[i - 1] = { ...scenes[i - 1], durationFrames: scenes[i].startFrame - scenes[i - 1].startFrame };
  }
  if (scenes.length) {
    const last = scenes[scenes.length - 1];
    scenes[scenes.length - 1] = { ...last, durationFrames: durationFrames - last.startFrame };
  }

  // ---- Audio
  const tracks: AudioTrack[] = [{ id: "narration", type: "audio", role: "narration", assetId: useAsset(input.narration.assetId, "audio", input.narration.mime), startFrame: 0, trimStartFrames: 0, volume: 1, fadeInFrames: 0, fadeOutFrames: 0 }];
  if (style.sound.sfx && input.sfx) {
    input.scenes.forEach(({ segment, direction }) => {
      const kind = direction?.sound.sfx;
      if (!kind || kind === "none") return;
      const sfx = input.sfx?.[kind];
      if (!sfx) return;
      const at = toFrame(Math.max(0, timings[segment.id].startMs - (kind === "riser" ? 1500 : 60)));
      if (at >= durationFrames) return;
      tracks.push({ id: `sfx_${segment.id}`, type: "audio", role: "sfx", assetId: useAsset(sfx.assetId, "audio", sfx.mime), startFrame: at, trimStartFrames: 0, volume: 0.35, fadeInFrames: 0, fadeOutFrames: 0 });
    });
  }
  if (input.music) {
    // Music regions follow the director's cues: swell, drop or silence until the next cue.
    let regionStart = 0;
    let level = style.sound.musicVolume;
    const cues = input.scenes.map(({ segment, direction }) => ({ frame: toFrame(timings[segment.id].startMs), cue: direction?.sound.music ?? "continue" })).filter((c) => c.cue !== "continue");
    const push = (end: number, vol: number) => {
      if (end - regionStart < 1 || vol <= 0) return;
      tracks.push({ id: `music_${tracks.length}`, type: "audio", role: "music", assetId: useAsset(input.music!.assetId, "audio", input.music!.mime), startFrame: regionStart, trimStartFrames: regionStart, durationFrames: end - regionStart, volume: vol, fadeInFrames: Math.min(fps, end - regionStart), fadeOutFrames: Math.min(fps, end - regionStart) });
    };
    for (const c of cues) {
      push(c.frame, level);
      regionStart = c.frame;
      level = c.cue === "silence" ? 0 : c.cue === "drop" ? style.sound.musicVolume * 0.4 : c.cue === "swell" ? Math.min(1, style.sound.musicVolume * 1.8) : style.sound.musicVolume;
    }
    push(durationFrames, level);
  }

  return {
    manifest: {
      schemaVersion: MANIFEST_SCHEMA_VERSION,
      rendererVersion: RENDERER_VERSION,
      projectId: input.projectId,
      fps,
      width: input.width,
      height: input.height,
      durationFrames,
      styleId: input.styleId,
      styleVersion: input.styleVersion,
      theme: {
        palette: style.palette,
        typography: style.typography,
        safeMarginPct: style.limits.safeMarginPct,
        captions: style.captions,
      },
      assets,
      tracks,
      scenes,
      captions: buildCaptions(input.script, input.words, fps, durationFrames),
    },
    warnings,
    segmentTimings: timings,
  };
}

function fallbackText(pb: { segment: StoryboardSegment; segWordFrom: number; segWordTo: number }, script: TokenizedScript): NonNullable<DirectedBeat["text"]> {
  const content = pb.segment.text ?? pb.segment.chapterTitle ?? script.words.slice(pb.segWordFrom, Math.min(pb.segWordTo, pb.segWordFrom + 8)).map((w) => w.raw).join(" ").replace(/[,;:]$/, "");
  return { content, animation: "word_reveal", position: "center", styleToken: pb.segment.chapterTitle ? "chapter" : "headline", emphasize: [], anchorText: null };
}

/** Caption cues of up to ~42 characters, broken at sentence ends. */
export function buildCaptions(script: TokenizedScript, words: WordTime[], fps: number, durationFrames: number) {
  const cues: { startFrame: number; endFrame: number; text: string }[] = [];
  let cur: { start: number; end: number; parts: string[]; sentence: number } | undefined;
  const flush = () => {
    if (cur && cur.parts.length) cues.push({ startFrame: Math.round((cur.start * fps) / 1000), endFrame: Math.min(durationFrames, Math.max(Math.round((cur.end * fps) / 1000), Math.round((cur.start * fps) / 1000) + 1)), text: cur.parts.join(" ") });
    cur = undefined;
  };
  for (const w of words) {
    const sw = script.words[w.scriptWordIndex];
    if (!sw) continue;
    if (cur && (cur.sentence !== sw.sentence || (cur.parts.join(" ") + " " + sw.raw).length > 42)) flush();
    if (!cur) cur = { start: w.startMs, end: w.endMs, parts: [], sentence: sw.sentence };
    cur.parts.push(sw.raw);
    cur.end = w.endMs;
  }
  flush();
  // Extend each cue to the next one (max +600ms) to avoid flicker.
  for (let i = 0; i < cues.length - 1; i++) cues[i].endFrame = Math.max(cues[i].endFrame, Math.min(cues[i + 1].startFrame, cues[i].endFrame + Math.round(0.6 * fps)));
  return cues.filter((c) => c.endFrame > c.startFrame);
}

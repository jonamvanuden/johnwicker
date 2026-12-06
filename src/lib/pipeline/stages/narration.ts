import type { TimedWord } from "../../alignment/align";
import { alignWords } from "../../alignment/align";
import { concatWithPauses, decodeToPcm, encodePcmWav, normalize, probeDurationMs, trimSilence } from "../../audio/pcm";
import { billed } from "../../costs/ledger";
import { stableHash } from "../../ids";
import { createAssetVersion, getAsset, latestAssets, markAsset, storeAssetData } from "../../repo/assets";
import { getCheckpoint, listAudioSegments, replaceWordTimestamps, trimAudioSegments, updateAudioSegment, upsertAudioSegment, type WordTiming } from "../../repo/timeline";
import { getStorage } from "../../storage/assetStorage";
import type { TokenizedScript } from "../../timeline/script";
import { runPool, type StageContext } from "../context";

export interface NarrationSection {
  idx: number;
  text: string;
  startSentence: number;
  endSentence: number;
  pauseBeforeMs: number;
}

export interface NarrationOutput {
  narrationAssetId: string;
  durationMs: number;
  sections: (NarrationSection & { startMs: number; durationMs: number; assetId: string; contentHash: string })[];
}

export interface AlignmentOutput {
  matchRatio: number;
  deviations: { kind: string; scriptText: string; spokenText: string; atMs: number }[];
  /** Cache of transcriptions keyed by section audio hash. */
  transcripts: Record<string, TimedWord[]>;
  wordCount: number;
}

const MAX_SECTION_CHARS = 900;
const PARAGRAPH_PAUSE_MS = 650;
const SPLIT_PAUSE_MS = 280;

/** Splits narration into paragraph-sized sections (complete sentences, never isolated words). */
export function planSections(script: TokenizedScript): NarrationSection[] {
  const sections: NarrationSection[] = [];
  let cur: NarrationSection | undefined;
  for (const s of script.sentences) {
    const newParagraph = !cur || script.sentences[cur.endSentence].paragraph !== s.paragraph;
    const tooLong = cur && cur.text.length + s.text.length > MAX_SECTION_CHARS;
    if (!cur || newParagraph || tooLong || s.pauseBeforeMs > 0) {
      const pause = !cur ? s.pauseBeforeMs : (newParagraph ? PARAGRAPH_PAUSE_MS : SPLIT_PAUSE_MS) + s.pauseBeforeMs;
      cur = { idx: sections.length, text: s.text, startSentence: s.index, endSentence: s.index, pauseBeforeMs: pause };
      sections.push(cur);
    } else {
      cur.text += ` ${s.text}`;
      cur.endSentence = s.index;
    }
  }
  return sections;
}

export async function runNarration(ctx: StageContext): Promise<NarrationOutput> {
  const { speech, models } = ctx.providers;
  const p = ctx.project;
  const narrator = { voice: p.voice, speed: p.settings.narration?.speed ?? ctx.style.narrator.speed, deliveryStyle: p.settings.narration?.deliveryStyle ?? ctx.style.narrator.deliveryStyle, emotionalIntensity: p.settings.narration?.emotionalIntensity ?? ctx.style.narrator.emotionalIntensity };
  const sections = planSections(ctx.script);
  trimAudioSegments(p.id, sections.length);
  const records = sections.map((s) => upsertAudioSegment(p.id, s.idx, s.text, stableHash({ text: s.text, ...narrator, model: models.speech, language: p.language })));

  const todo = records.filter((r) => r.status !== "ready" || !r.assetId || getAsset(r.assetId)?.status !== "ready");
  ctx.emit("stage.progress", `Generating narration: ${todo.length} of ${records.length} sections need audio`, { done: records.length - todo.length, total: records.length });
  let done = records.length - todo.length;

  await runPool(todo, 2, async (rec) => {
    ctx.checkpoint();
    const asset = createAssetVersion({ projectId: p.id, key: `narr_${String(rec.idx).padStart(3, "0")}`, type: "audio_segment", model: models.speech, prompt: rec.text, params: { ...narrator, inputHash: rec.inputHash }, source: `generated:${speech.id}`, license: "generated" });
    try {
      const result = await billed(
        { projectId: p.id, provider: speech.id, model: models.speech, requestType: "speech", estimateUsd: speech.estimateCost(rec.text), logicalKey: `${p.id}:speech:${rec.idx}:${rec.inputHash.slice(0, 16)}` },
        (key) => speech.synthesize({ model: models.speech, text: rec.text, voice: narrator.voice, language: p.language, speed: narrator.speed, deliveryStyle: narrator.deliveryStyle, emotionalIntensity: narrator.emotionalIntensity, format: "wav" }, { signal: ctx.signal, idempotencyKey: key }),
      );
      const stored = await storeAssetData(asset.id, result.data, result.mime, result.usage.reportedCostUsd ?? speech.estimateCost(rec.text));
      updateAudioSegment(rec.id, { assetId: stored.id, durationMs: await probeDurationMs(result.data), status: "ready", error: null });
      done++;
      ctx.emit("progress.narration", `Generated narration section ${done} of ${records.length}`, { done, total: records.length });
    } catch (err) {
      markAsset(asset.id, "failed", (err as Error).message);
      updateAudioSegment(rec.id, { status: "failed", error: (err as Error).message });
      throw err;
    }
  });

  // Build the master narration track with deliberate pauses and normalised levels.
  ctx.checkpoint();
  const ready = listAudioSegments(p.id);
  const pcms: { pcm: Int16Array; pauseBeforeMs: number; hash: string }[] = [];
  for (const [i, rec] of ready.entries()) {
    const asset = getAsset(rec.assetId!);
    if (!asset?.filePath) throw new Error(`Narration section ${rec.idx} has no audio`);
    const pcm = trimSilence(await decodeToPcm(await getStorage().get(asset.filePath)));
    pcms.push({ pcm, pauseBeforeMs: sections[i].pauseBeforeMs, hash: asset.contentHash ?? asset.id });
  }
  const masterHash = stableHash(pcms.map((x) => [x.hash, x.pauseBeforeMs]));
  const { pcm, startsMs, durationsMs } = concatWithPauses(pcms);
  const totalMs = Math.round((pcm.length / 48_000) * 1000);

  let master = latestAssets(p.id, { type: "narration" }).get("narration");
  if (!master || master.status !== "ready" || master.params.masterHash !== masterHash) {
    master = createAssetVersion({ projectId: p.id, key: "narration", type: "narration", model: models.speech, params: { masterHash, voice: narrator.voice }, source: `generated:${speech.id}`, license: "generated" });
    master = await storeAssetData(master.id, encodePcmWav(normalize(pcm)), "audio/wav");
    ctx.emit("stage.detail", `Master narration track: ${(totalMs / 1000).toFixed(1)}s`, { durationMs: totalMs });
  }

  return {
    narrationAssetId: master.id,
    durationMs: totalMs,
    sections: sections.map((s, i) => ({ ...s, startMs: startsMs[i], durationMs: durationsMs[i], assetId: ready[i].assetId!, contentHash: pcms[i].hash })),
  };
}

export async function runAlignment(ctx: StageContext, narration: NarrationOutput): Promise<AlignmentOutput> {
  const { alignment, models } = ctx.providers;
  const p = ctx.project;
  const previous = getCheckpoint<AlignmentOutput>(p.id, "AUDIO_ALIGNMENT")?.output;
  const transcripts: Record<string, TimedWord[]> = {};
  const all: WordTiming[] = [];
  const deviations: AlignmentOutput["deviations"] = [];
  let matched = 0;

  for (const [i, section] of narration.sections.entries()) {
    ctx.checkpoint();
    ctx.emit("progress.alignment", `Aligning speech: section ${i + 1} of ${narration.sections.length}`, { done: i, total: narration.sections.length });
    const cacheKey = `${section.contentHash}:${models.alignment}`;
    let words = previous?.transcripts[cacheKey];
    if (!words) {
      const asset = getAsset(section.assetId);
      const pcm = trimSilence(await decodeToPcm(await getStorage().get(asset!.filePath!)));
      const wav = encodePcmWav(pcm);
      const res = await billed(
        { projectId: p.id, provider: alignment.id, model: models.alignment, requestType: "alignment", estimateUsd: alignment.estimateCost(section.durationMs), logicalKey: `${p.id}:align:${section.contentHash.slice(0, 16)}` },
        (key) => alignment.transcribe({ model: models.alignment, audio: wav, mime: "audio/wav", language: p.language, durationMs: section.durationMs, expectedText: section.text }, { signal: ctx.signal, idempotencyKey: key }),
      );
      words = res.words;
    }
    transcripts[cacheKey] = words;
    const first = ctx.script.sentences[section.startSentence].startWord;
    const last = ctx.script.sentences[section.endSentence].endWord;
    const scriptWords = ctx.script.words.slice(first, last);
    const result = alignWords(scriptWords, words, section.durationMs, section.startMs);
    matched += result.matchRatio * scriptWords.length;
    deviations.push(...result.deviations.filter((d) => (d.scriptText + d.spokenText).split(/\s+/).length >= 2));
    for (const w of result.words) all.push({ idx: all.length, word: ctx.script.words[w.scriptIndex].raw, startMs: w.startMs, endMs: w.endMs, scriptWordIndex: w.scriptIndex, confidence: w.confidence });
  }

  replaceWordTimestamps(p.id, all);
  const matchRatio = all.length ? matched / all.length : 1;
  ctx.emit("stage.detail", `Speech aligned: ${(matchRatio * 100).toFixed(1)}% of script words matched`, { matchRatio });
  if (matchRatio < 0.85 || deviations.length) {
    ctx.emit("alignment.deviations", `${deviations.length} deviations between narration and script`, { deviations: deviations.slice(0, 50), matchRatio });
  }
  return { matchRatio, deviations, transcripts, wordCount: all.length };
}

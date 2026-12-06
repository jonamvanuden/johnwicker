import { ScriptAnalysisSchema, StoryboardChunkSchema, NON_GENERATIVE_KINDS, type ScriptAnalysis, type StoryboardSegment } from "../../domain/agentSchemas";
import { billed } from "../../costs/ledger";
import { DENSITY_IMAGES_PER_MINUTE, estimateTokens } from "../../costs/estimate";
import { replaceStoryboard } from "../../repo/scenes";
import { numberedSentences } from "../../timeline/script";
import type { StageContext } from "../context";
import type { AnalysisContext, SentenceInfo, StoryboardContext } from "../agents/contexts";
import { ANALYSIS_SYSTEM, analysisUser, storyboardSystem, storyboardUser } from "../agents/prompts";

function sentenceInfos(ctx: StageContext): SentenceInfo[] {
  return ctx.script.sentences.map((s) => ({ index: s.index, text: s.text, paragraph: s.paragraph, wordCount: s.endWord - s.startWord }));
}

/** Clamps sentence references the LLM produced to the real script. */
function clampAnalysis(a: ScriptAnalysis, maxSentence: number): ScriptAnalysis {
  const c = (n: number) => Math.max(0, Math.min(maxSentence, n));
  const chapters = a.chapters.map((ch) => ({ ...ch, startSentence: c(ch.startSentence) })).sort((x, y) => x.startSentence - y.startSentence);
  if (!chapters.length || chapters[0].startSentence !== 0) chapters.unshift({ title: "Introduction", startSentence: 0, summary: a.openingHook.summary });
  return {
    ...a,
    openingHook: { ...a.openingHook, endSentence: c(a.openingHook.endSentence) },
    chapters: chapters.filter((ch, i) => i === 0 || ch.startSentence !== chapters[i - 1].startSentence),
    emotionalProgression: a.emotionalProgression.map((e) => ({ ...e, sentence: c(e.sentence) })),
    importantNumbers: a.importantNumbers.map((e) => ({ ...e, sentence: c(e.sentence) })),
    quotations: a.quotations.map((e) => ({ ...e, sentence: c(e.sentence) })),
    dramaticRevelations: a.dramaticRevelations.map((e) => ({ ...e, sentence: c(e.sentence) })),
    requiredSources: a.requiredSources.map((e) => ({ ...e, sentence: c(e.sentence) })),
  };
}

export async function runScriptAnalysis(ctx: StageContext): Promise<ScriptAnalysis> {
  const { llm } = ctx.providers;
  ctx.emit("stage.progress", "Analyzing script");
  const numbered = numberedSentences(ctx.script);
  const user = analysisUser(ctx.project.title, numbered);
  const context: AnalysisContext = { title: ctx.project.title, sentences: sentenceInfos(ctx) };
  const outTokens = 3500;
  const { data } = await billed(
    { projectId: ctx.project.id, provider: llm.id, model: llm.model, requestType: "llm", estimateUsd: llm.estimateCost(estimateTokens(ANALYSIS_SYSTEM + user), outTokens), logicalKey: `${ctx.project.id}:analysis` },
    (key) => llm.generateJson({ task: "analysis", system: ANALYSIS_SYSTEM, user, schema: ScriptAnalysisSchema, maxOutputTokens: 6000, temperature: 0.3, context }, { signal: ctx.signal, idempotencyKey: key }),
    (r) => llm.estimateCost(r.usage.inputTokens ?? 0, r.usage.outputTokens ?? 0),
  );
  const analysis = clampAnalysis(data, ctx.script.sentences.length - 1);
  ctx.emit("stage.detail", `Found ${analysis.chapters.length} chapters, ${analysis.importantNumbers.length} key numbers`, { chapters: analysis.chapters.map((c) => c.title) });
  return analysis;
}

/**
 * Repairs LLM storyboard output so segments cover all sentences of the chunk
 * contiguously and in order, and enforces that purely graphic segments carry
 * the data they need (otherwise they fall back to a generated image).
 */
export function repairSegments(raw: StoryboardSegment[], fromSentence: number, toSentence: number, firstNumber: number): StoryboardSegment[] {
  const sorted = raw
    .map((s) => ({ ...s, startSentence: Math.max(fromSentence, Math.min(toSentence, s.startSentence)), endSentence: Math.max(fromSentence, Math.min(toSentence, s.endSentence)) }))
    .filter((s) => s.endSentence >= s.startSentence)
    .sort((a, b) => a.startSentence - b.startSentence || a.endSentence - b.endSentence);
  const out: StoryboardSegment[] = [];
  let cursor = fromSentence;
  for (const s of sorted) {
    if (s.endSentence < cursor) continue; // fully overlapped
    const seg = { ...s, startSentence: cursor };
    if (s.startSentence > cursor && out.length) {
      // gap: extend previous segment
      out[out.length - 1] = { ...out[out.length - 1], endSentence: s.startSentence - 1 };
      seg.startSentence = s.startSentence;
    }
    out.push(seg);
    cursor = seg.endSentence + 1;
  }
  if (!out.length) throw new Error("Storyboard returned no usable segments");
  if (cursor <= toSentence) out[out.length - 1] = { ...out[out.length - 1], endSentence: toSentence };

  const ids = new Map<string, string>();
  const renumbered = out.map((s, i) => {
    const id = `seg_${String(firstNumber + i).padStart(3, "0")}`;
    ids.set(s.id, id);
    return { ...s, id };
  });
  return renumbered.map((s) => {
    let seg: StoryboardSegment = { ...s, reuseOf: s.reuseOf ? (ids.get(s.reuseOf) ?? (/^seg_\d+$/.test(s.reuseOf) ? s.reuseOf : null)) : null };
    const missingData =
      (seg.visualKind === "statistic" && !seg.statistic) ||
      (seg.visualKind === "chart" && !seg.chart) ||
      (seg.visualKind === "timeline" && !seg.timeline) ||
      (seg.visualKind === "headline" && !seg.headline) ||
      (seg.visualKind === "typography" && !seg.text && !seg.chapterTitle) ||
      (seg.visualKind === "reuse" && !seg.reuseOf);
    if (missingData || seg.visualKind === "existing_image" || seg.visualKind === "video_clip" || seg.visualKind === "map") {
      // existing_image / video_clip / map need user-provided media; until provided, illustrate.
      seg = { ...seg, visualKind: "generated_image", subject: seg.subject || seg.purpose };
    }
    if (seg.visualKind === "generated_image" && !seg.subject) seg = { ...seg, subject: seg.purpose };
    return seg;
  });
}

export async function runStoryboard(ctx: StageContext, analysis: ScriptAnalysis): Promise<{ segments: StoryboardSegment[]; imageCount: number }> {
  const { llm } = ctx.providers;
  const sentences = sentenceInfos(ctx);
  const totalWords = ctx.script.words.length;
  const minutes = Math.max(0.5, totalWords / 150);
  const imagesPerMinute = ctx.project.settings.imagesPerMinute ?? DENSITY_IMAGES_PER_MINUTE[ctx.project.visualDensity];
  // Not every segment becomes an image; aim slightly more segments than images.
  const targetWordsPerSegment = Math.max(8, Math.round(totalWords / (imagesPerMinute * minutes * 1.15)));

  const CHUNK = 45;
  const segments: StoryboardSegment[] = [];
  for (let from = 0; from < sentences.length; from += CHUNK) {
    ctx.checkpoint();
    const to = Math.min(sentences.length, from + CHUNK) - 1;
    const chunk = sentences.slice(from, to + 1);
    const firstNumber = segments.length + 1;
    ctx.emit("stage.progress", `Planning visual scenes ${from + 1}–${to + 1} of ${sentences.length} sentences`, { done: from, total: sentences.length });
    const sctx: StoryboardContext = { title: ctx.project.title, analysis, sentences: chunk, firstSegmentNumber: firstNumber, targetWordsPerSegment, introEndSentence: analysis.openingHook.endSentence };
    const system = storyboardSystem(ctx.style);
    const user = storyboardUser(sctx, numberedSentences(ctx.script, from, to));
    const expectedSegments = Math.ceil(chunk.reduce((n, s) => n + s.wordCount, 0) / targetWordsPerSegment);
    const { data } = await billed(
      { projectId: ctx.project.id, provider: llm.id, model: llm.model, requestType: "llm", estimateUsd: llm.estimateCost(estimateTokens(system + user), expectedSegments * 220), logicalKey: `${ctx.project.id}:storyboard:${from}` },
      (key) => llm.generateJson({ task: "storyboard", system, user, schema: StoryboardChunkSchema, maxOutputTokens: Math.min(16000, 1000 + expectedSegments * 400), temperature: 0.5, context: sctx }, { signal: ctx.signal, idempotencyKey: key }),
      (r) => llm.estimateCost(r.usage.inputTokens ?? 0, r.usage.outputTokens ?? 0),
    );
    segments.push(...repairSegments(data.segments, chunk[0].index, chunk[chunk.length - 1].index, firstNumber));
  }

  // Validate reuse references across chunks.
  const generating = new Set(segments.filter((s) => s.visualKind === "generated_image" || s.visualKind === "split_screen").map((s) => s.id));
  const fixed = segments.map((s) => (s.visualKind === "reuse" && (!s.reuseOf || !generating.has(s.reuseOf)) ? { ...s, visualKind: "generated_image" as const, reuseOf: null, subject: s.subject || s.purpose } : s));

  replaceStoryboard(ctx.project.id, fixed);
  const imageCount = fixed.filter((s) => !NON_GENERATIVE_KINDS.includes(s.visualKind)).length;
  ctx.emit("stage.detail", `Planned ${fixed.length} segments, ${imageCount} unique images`, { segments: fixed.length, images: imageCount });
  return { segments: fixed, imageCount };
}

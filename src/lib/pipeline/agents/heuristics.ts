import type { DirectedBeat, DirectedSegment, ScriptAnalysis, StoryboardSegment } from "../../domain/agentSchemas";
import type { AnalysisContext, DirectionContext, RedirectContext, StoryboardContext } from "./contexts";

/**
 * Deterministic, rule-based stand-ins for the LLM agents. Used by the mock
 * LLM provider (development without API keys, tests) so the whole pipeline
 * can run end to end offline. They are deliberately simple.
 */

const NUMBER_RE = /(?:[$€£]\s?)?\d[\d,.]*\s?(?:%|percent|billion|million|trillion|thousand)?/i;

function parseNumber(text: string): { value: number; prefix: string; suffix: string; decimals: number } | null {
  // Prefer figures with a currency or unit; bare four-digit years are dates, not statistics.
  const all = [...text.matchAll(/([$€£])?\s?(\d[\d,]*(?:\.\d+)?)\s?(%|percent|billion|million|trillion|thousand)?/gi)];
  const isYear = (x: RegExpMatchArray) => !x[1] && !x[3] && /^(1[89]|20)\d\d$/.test(x[2]);
  const m = all.find((x) => x[1] || x[3]) ?? all.find((x) => !isYear(x));
  if (!m) return null;
  const value = Number(m[2].replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  const unit = (m[3] ?? "").toLowerCase();
  const suffix = unit === "%" || unit === "percent" ? "%" : unit ? ` ${unit}` : "";
  return { value, prefix: m[1] ?? "", suffix, decimals: m[2].includes(".") ? Math.min(2, m[2].split(".")[1].length) : 0 };
}

export function heuristicAnalysis(ctx: AnalysisContext): ScriptAnalysis {
  const s = ctx.sentences;
  const paragraphs = [...new Set(s.map((x) => x.paragraph))];
  const chapterEvery = Math.max(2, Math.ceil(paragraphs.length / 5));
  const chapters = paragraphs
    .filter((_, i) => i % chapterEvery === 0)
    .map((p, i) => {
      const first = s.find((x) => x.paragraph === p)!;
      return { title: i === 0 ? "Introduction" : `Part ${i + 1}`, startSentence: first.index, summary: first.text.slice(0, 200) };
    });
  return {
    mainSubject: ctx.title,
    narrativeStructure: "Linear exposition with an opening hook followed by supporting sections.",
    openingHook: { summary: s[0]?.text.slice(0, 300) ?? "", endSentence: Math.min(1, s.length - 1) },
    chapters,
    keyArguments: s.filter((x) => /\b(because|therefore|means|so)\b/i.test(x.text)).slice(0, 8).map((x) => x.text.slice(0, 280)),
    emotionalProgression: chapters.map((c, i) => ({ sentence: c.startSentence, emotion: i === 0 ? "curiosity" : "tension", intensity: Math.min(1, 0.4 + i * 0.1) })),
    importantNumbers: s
      .filter((x) => NUMBER_RE.test(x.text) && /\d/.test(x.text))
      .slice(0, 30)
      .map((x) => {
        const n = parseNumber(x.text);
        return { sentence: x.index, text: x.text.match(NUMBER_RE)?.[0] ?? "", value: n?.value ?? null, unit: n?.suffix.trim() ?? "", context: x.text.slice(0, 180) };
      }),
    quotations: s.filter((x) => /["“][^"”]{8,}["”]/.test(x.text)).slice(0, 20).map((x) => ({ sentence: x.index, text: x.text.match(/["“]([^"”]+)["”]/)?.[1] ?? x.text, speaker: "" })),
    visualizableConcepts: s.slice(0, 20).map((x) => x.text.split(/\s+/).slice(0, 8).join(" ")),
    dramaticRevelations: s.filter((x) => /\b(but|however|turns out|secret|never)\b/i.test(x.text)).slice(0, 10).map((x) => ({ sentence: x.index, summary: x.text.slice(0, 280) })),
    requiredSources: s.filter((x) => /\d/.test(x.text)).slice(0, 20).map((x) => ({ sentence: x.index, claim: x.text.slice(0, 280), reason: "Contains a specific figure" })),
    visualMetaphors: [],
  };
}

export function heuristicStoryboard(ctx: StoryboardContext): StoryboardSegment[] {
  const segments: StoryboardSegment[] = [];
  const chapterStarts = new Map(ctx.analysis.chapters.map((c) => [c.startSentence, c.title]));
  let n = ctx.firstSegmentNumber;
  let i = 0;
  while (i < ctx.sentences.length) {
    const start = ctx.sentences[i];
    let end = i;
    let words = start.wordCount;
    const target = start.index <= ctx.introEndSentence ? ctx.targetWordsPerSegment * 0.7 : ctx.targetWordsPerSegment;
    while (end + 1 < ctx.sentences.length && words < target && !chapterStarts.has(ctx.sentences[end + 1].index) && ctx.sentences[end + 1].paragraph === start.paragraph) {
      end++;
      words += ctx.sentences[end].wordCount;
    }
    const text = ctx.sentences.slice(i, end + 1).map((x) => x.text).join(" ");
    const id = `seg_${String(n).padStart(3, "0")}`;
    const num = /\d/.test(text) ? parseNumber(text) : null;
    const chapterTitle = chapterStarts.get(start.index) ?? null;
    const subject = text.replace(/["“”]/g, "").split(/\s+/).slice(0, 24).join(" ");
    const base = {
      id,
      startSentence: start.index,
      endSentence: ctx.sentences[end].index,
      purpose: chapterTitle ? `Open chapter "${chapterTitle}"` : "Illustrate the narration",
      subject,
      composition: n % 3 === 0 ? "wide establishing shot" : n % 3 === 1 ? "medium shot, subject off-centre" : "detail close-up",
      mood: "atmospheric",
      reuseOf: null,
      pacing: (start.index <= ctx.introEndSentence ? "fast" : words > ctx.targetWordsPerSegment * 1.3 ? "slow" : "normal") as "fast" | "normal" | "slow",
      importance: chapterTitle ? 0.8 : 0.5,
      depictsRealEvent: false,
      chapterTitle,
      text: null,
      statistic: null,
      chart: null,
      timeline: null,
      headline: null,
      comparison: null,
      promptOverride: null,
    };
    if (num && num.value !== 0 && n % 2 === 0) {
      segments.push({ ...base, visualKind: "statistic", subject: "", statistic: { ...num, label: subject.split(/\s+/).slice(0, 8).join(" ") } });
    } else if (n % 7 === 4) {
      segments.push({ ...base, visualKind: "typography", text: text.split(/[,.;:]/)[0].split(/\s+/).slice(0, 7).join(" ") });
    } else if (n % 9 === 8 && segments.some((s) => s.visualKind === "generated_image")) {
      const prev = [...segments].reverse().find((s) => s.visualKind === "generated_image")!;
      segments.push({ ...base, visualKind: "reuse", reuseOf: prev.id });
    } else {
      segments.push({ ...base, visualKind: "generated_image" });
    }
    n++;
    i = end + 1;
  }
  return segments;
}

const CAMERAS = ["slow_zoom_in", "pan_right", "slow_zoom_out", "pan_left", "depth_parallax", "pan_up"];

function pickCamera(index: number, ctx: DirectionContext, previous?: string): string {
  const allowed = CAMERAS.filter((c) => !ctx.prohibitedEffects.includes(c));
  let c = allowed[index % allowed.length] ?? "static_hold";
  if (c === previous) c = allowed[(index + 1) % allowed.length] ?? c;
  return c;
}

function imageFor(segment: StoryboardSegment, available: Set<string>): string | null {
  const own = `img_${segment.id}`;
  if (available.has(own)) return own;
  if (segment.reuseOf && available.has(`img_${segment.reuseOf}`)) return `img_${segment.reuseOf}`;
  return null;
}

export function heuristicDirection(ctx: DirectionContext): DirectedSegment[] {
  const available = new Set(ctx.availableImages);
  let previous = ctx.previousCamera;
  let lastImage: string | null = null;
  const transition = ctx.preferredTransitions.find((t) => t === "crossfade") ?? "hard_cut";

  return ctx.segments.map(({ segment, text, durationMs }, si) => {
    const beats: DirectedBeat[] = [];
    const image = imageFor(segment, available) ?? lastImage;
    if (image) lastImage = image;
    const words = text.split(/\s+/);
    const beatCount = durationMs > ctx.defaultSceneSeconds[1] * 1000 * 1.4 ? 2 : 1;

    const mkCamera = (): DirectedBeat["camera"] => {
      const type = pickCamera(si * 2 + beats.length, ctx, previous);
      previous = type;
      return { type, parameters: type.includes("zoom") ? (type === "slow_zoom_out" ? { from: 1.12, to: 1 } : { from: 1, to: 1.12 }) : {} };
    };

    const first: DirectedBeat = {
      anchorText: null,
      layout: "fullscreen",
      image,
      secondaryImage: null,
      crop: null,
      camera: image ? mkCamera() : null,
      imageEffects: [],
      text: null,
      graphic: null,
      transition: { type: si === 0 && segment.id.endsWith("001") ? "fade_from_black" : transition, durationMs: transition === "hard_cut" ? 0 : 300, parameters: {} },
    };

    switch (segment.visualKind) {
      case "statistic":
        if (segment.statistic) {
          first.layout = "statistic_card";
          first.graphic = { type: "animated_counter", parameters: { from: 0, to: segment.statistic.value, decimals: segment.statistic.decimals, prefix: segment.statistic.prefix, suffix: segment.statistic.suffix, label: segment.statistic.label } };
          first.imageEffects = image ? [{ type: "gaussian_blur", parameters: { radius: 12 } }] : [];
        }
        break;
      case "typography":
        first.text = { content: segment.text ?? words.slice(0, 6).join(" "), animation: "word_reveal", position: "center", styleToken: "headline", emphasize: [], anchorText: null };
        first.imageEffects = image ? [{ type: "gradient_overlay", parameters: { direction: "bottom", opacity: 0.75 } }] : [];
        break;
      case "chart":
        if (segment.chart) first.graphic = { type: segment.chart.kind === "line" ? "line_chart_reveal" : "bar_chart_growth", parameters: { title: segment.chart.title, points: segment.chart.points, unit: segment.chart.unit } };
        break;
      case "timeline":
        if (segment.timeline) first.graphic = { type: "timeline_progress", parameters: { events: segment.timeline.events } };
        break;
      case "headline":
        if (segment.headline) first.graphic = { type: "headline_reveal", parameters: segment.headline };
        break;
      default:
        break;
    }
    if (segment.chapterTitle) {
      first.text = { content: segment.chapterTitle, animation: "chapter_title", position: "center", styleToken: "chapter", emphasize: [], anchorText: null };
    }
    beats.push(first);

    if (beatCount === 2 && words.length > 8) {
      const anchor = words.slice(Math.floor(words.length / 2), Math.floor(words.length / 2) + 3).join(" ");
      beats.push({
        ...first,
        anchorText: anchor,
        layout: "fullscreen",
        imageEffects: [],
        crop: image ? { x: 0.4 + (si % 3) * 0.1, y: 0.45, scale: 1.25 } : null,
        camera: image ? mkCamera() : null,
        text: null,
        graphic: null,
        transition: { type: "hard_cut", durationMs: 0, parameters: {} },
      });
    }

    return {
      segmentId: segment.id,
      beats,
      sound: { music: segment.importance > 0.7 ? "swell" : "continue", sfx: segment.chapterTitle ? "whoosh" : "none" },
      rationale: "heuristic direction",
    };
  });
}

export function heuristicRedirect(ctx: RedirectContext): DirectedSegment[] {
  const out = heuristicDirection({ ...ctx, previousCamera: ctx.current?.beats[0]?.camera?.type });
  return out.map((s) => ({ ...s, rationale: `Redirected: ${ctx.instruction.slice(0, 200)}` }));
}

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { useTempDataDir } from "./helpers";

useTempDataDir();

const { alignWords } = await import("../src/lib/alignment/align");
const { tokenizeScript, findPhrase } = await import("../src/lib/timeline/script");
const { cameraTransform, transitionState, counterValue, ease } = await import("../src/lib/effects/math");
const { validateManifest } = await import("../src/lib/manifest/validate");
const { findIncompatibilities, parseEffectParams, EFFECTS } = await import("../src/lib/effects/registry");
const { safeJoin, sniffMime, LocalAssetStorage } = await import("../src/lib/storage/assetStorage");
const { toSrt, streamZip } = await import("../src/lib/export/formats");
const { backoffMs, extractJson } = await import("../src/lib/providers/http");
const { planSections } = await import("../src/lib/pipeline/stages/narration");
const { repairSegments } = await import("../src/lib/pipeline/stages/analysis");
const { StoryboardSegmentSchema } = await import("../src/lib/domain/agentSchemas");
const { concatWithPauses, normalize, encodePcmWav } = await import("../src/lib/audio/pcm");

test("tokenizer handles abbreviations, decimals and pause markers", () => {
  const t = tokenizeScript("Dr. Smith paid $4.5 million in the U.S. market. It fell 12%! [pause 2s] Then it rose.\n\nNew paragraph.");
  assert.equal(t.sentences.length, 4);
  assert.equal(t.sentences[2].pauseBeforeMs, 2000);
  assert.equal(t.paragraphs.length, 2);
  assert.ok(t.words.some((w) => w.norm === "$4.5"));
  assert.equal(findPhrase(t, "it fell", 0, t.words.length), t.sentences[1].startWord);
});

test("alignment matches words, tolerates substitutions and reports deviations", () => {
  const t = tokenizeScript("The bank collapsed in 2008 after years of risky lending.");
  const spoken = ["the", "bank", "collapsed", "in", "two-thousand-eight", "after", "many", "years", "of", "risky", "lending"].map((w, i) => ({ word: w, startMs: i * 300, endMs: i * 300 + 250 }));
  const r = alignWords(t.words, spoken, 3500, 1000);
  assert.equal(r.words.length, t.words.length);
  assert.ok(r.matchRatio > 0.8);
  assert.equal(r.words[0].startMs, 1000);
  for (let i = 1; i < r.words.length; i++) assert.ok(r.words[i].startMs >= r.words[i - 1].startMs, "monotonic");
  assert.ok(r.deviations.some((d) => d.kind === "inserted" && d.spokenText.includes("many")));
});

test("camera and transitions are deterministic and bounded", () => {
  const a = cameraTransform("slow_zoom_in", { from: 1, to: 1.15 }, 75, 150);
  assert.deepEqual(a, cameraTransform("slow_zoom_in", { from: 1, to: 1.15 }, 75, 150));
  assert.equal(cameraTransform("slow_zoom_in", { from: 1, to: 1.15 }, 0, 150).scale, 1);
  assert.ok(Math.abs(cameraTransform("slow_zoom_in", { from: 1, to: 1.15 }, 150, 150).scale! - 1.15) < 1e-9);
  const pan = cameraTransform("pan_left", { distance: 0.1, scale: 1 }, 0, 100);
  assert.ok(pan.scale! >= 1.2, "pan overscans to hide edges");
  assert.equal(transitionState("crossfade", {}, 0, 10).opacity, 0);
  assert.equal(transitionState("crossfade", {}, 10, 10).opacity, 1);
  assert.deepEqual(transitionState("glitch_cut", { seed: 3 }, 2, 8), transitionState("glitch_cut", { seed: 3 }, 2, 8));
  assert.equal(counterValue(0, 639, 1000, 45), 639);
  assert.ok(ease(0.5, "easeInOut") === 0.5);
});

test("effect registry validates params and incompatibilities", () => {
  assert.ok(parseEffectParams("slow_zoom_in", { from: 1, to: 1.1 }).ok);
  assert.ok(!parseEffectParams("slow_zoom_in", { from: 9 }).ok);
  assert.ok(!parseEffectParams("explode", {}).ok);
  assert.deepEqual(findIncompatibilities(["slow_zoom_in", "pan_left"]), [["slow_zoom_in", "pan_left"]]);
  assert.equal(new Set(EFFECTS.map((e) => e.id)).size, EFFECTS.length, "unique ids");
});

const theme = { palette: { background: "#000000", surface: "#111111", text: "#ffffff", mutedText: "#999999", accent: "#ff0000", positive: "#00ff00", negative: "#ff0000" }, typography: { headingFont: "x", bodyFont: "x", headingWeight: 800, uppercaseHeadings: false, letterSpacingEm: 0 }, safeMarginPct: 6, captions: { enabled: false, position: "bottom", fontSize: 40, background: true } };
const manifest = (scenes: unknown[], extra: Record<string, unknown> = {}) => ({ schemaVersion: 1, projectId: "p", fps: 30, width: 1920, height: 1080, durationFrames: 150, styleId: "s", theme, assets: { img: { type: "image", mime: "image/png" }, nar: { type: "audio", mime: "audio/wav" } }, tracks: [{ id: "n", type: "audio", role: "narration", assetId: "nar", startFrame: 0 }], scenes, ...extra });
const scene = (o: Record<string, unknown> = {}) => ({ id: "s1", startFrame: 0, durationFrames: 150, layers: [{ id: "l", type: "image", assetId: "img", startFrame: 0, durationFrames: 150, effects: [{ type: "slow_zoom_in", parameters: { from: 1, to: 1.15 } }] }], ...o });

test("manifest validation accepts the spec example shape", () => {
  const r = validateManifest(manifest([scene({ layers: [...scene().layers, { id: "t", type: "text", content: "Something is changing.", startFrame: 60, durationFrames: 90, position: "center", animation: "word_reveal", styleToken: "headline" }] })]));
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.manifest!.scenes[0].layers[0].type, "image");
});

test("manifest validation rejects unknown effects, bad params, missing assets and gaps", () => {
  assert.ok(!validateManifest(manifest([scene({ layers: [{ id: "l", type: "image", assetId: "img", startFrame: 0, durationFrames: 150, effects: [{ type: "explode", parameters: {} }] }] })])).ok);
  assert.ok(!validateManifest(manifest([scene({ layers: [{ id: "l", type: "image", assetId: "img", startFrame: 0, durationFrames: 150, effects: [{ type: "slow_zoom_in", parameters: { from: 99 } }] }] })])).ok);
  assert.ok(!validateManifest(manifest([scene({ layers: [{ id: "l", type: "image", assetId: "nope", startFrame: 0, durationFrames: 150, effects: [] }] })])).ok);
  assert.ok(!validateManifest(manifest([scene()]), { assetExists: () => false }).ok);
  assert.ok(!validateManifest(manifest([scene({ durationFrames: 100, layers: [] })])).ok, "scenes must cover duration");
  assert.ok(!validateManifest(manifest([scene({ layers: [{ id: "l", type: "image", assetId: "img", startFrame: 0, durationFrames: 200, effects: [] }] })])).ok, "layer beyond scene");
  assert.ok(!validateManifest(manifest([scene({ layers: [{ id: "l", type: "image", assetId: "img", startFrame: 0, durationFrames: 150, effects: [{ type: "slow_zoom_in", parameters: {} }, { type: "pan_left", parameters: {} }] }] })])).ok, "incompatible");
  assert.ok(!validateManifest(manifest([scene()]), { prohibitedEffects: ["slow_zoom_in"] }).ok, "prohibited");
  assert.ok(!validateManifest({ ...manifest([scene()]), scenes: [{ ...scene(), layers: [{ id: "x", type: "script", code: "alert(1)" }] }] }).ok, "no arbitrary layer types");
});

test("storage rejects path traversal and sniffs mime types", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "st-"));
  assert.throws(() => safeJoin(root, "../etc/passwd"));
  assert.throws(() => safeJoin(root, "/etc/passwd"));
  assert.throws(() => safeJoin(root, "a/../../b"));
  const s = new LocalAssetStorage(root);
  const r = await s.put("p/x.bin", Buffer.from("hi"));
  assert.equal(r.bytes, 2);
  assert.equal(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(sniffMime(Buffer.from("<script>")), undefined);
});

test("srt, zip and json extraction", async () => {
  assert.equal(toSrt([{ startFrame: 0, endFrame: 45, text: "Hi" }], 30), "1\n00:00:00,000 --> 00:00:01,500\nHi\n");
  assert.deepEqual(extractJson('Here:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.ok(backoffMs(0, "2") === 2000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zip-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "hello");
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "assets", "b.txt"), "world");
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c) => chunks.push(c));
  await streamZip(out, dir, ["a.txt", path.join("assets", "b.txt")]);
  const zip = Buffer.concat(chunks);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
});

test("narration sections follow paragraphs and pauses", () => {
  const t = tokenizeScript("One. Two.\n\nThree. [pause] Four.");
  const s = planSections(t);
  assert.equal(s.length, 3);
  assert.equal(s[0].text, "One. Two.");
  assert.equal(s[1].pauseBeforeMs, 650);
  assert.equal(s[2].pauseBeforeMs, 280 + 800);
});

test("audio concat keeps exact section offsets", () => {
  const a = new Int16Array(48000).fill(1000);
  const b = new Int16Array(24000).fill(-1000);
  const r = concatWithPauses([{ pcm: a, pauseBeforeMs: 0 }, { pcm: b, pauseBeforeMs: 500 }], 0);
  assert.deepEqual(r.startsMs, [0, 1500]);
  assert.equal(r.pcm.length, 48000 + 24000 + 24000);
  assert.equal(normalize(r.pcm).length, r.pcm.length);
  assert.equal(encodePcmWav(r.pcm).length, 44 + r.pcm.length * 2);
});

test("storyboard repair makes segments contiguous and drops data-less graphic kinds", () => {
  const seg = (o: Record<string, unknown>) => StoryboardSegmentSchema.parse({ id: "seg_001", startSentence: 0, endSentence: 0, purpose: "p", visualKind: "generated_image", subject: "s", ...o });
  const out = repairSegments([seg({ id: "seg_009", startSentence: 0, endSentence: 1 }), seg({ id: "seg_010", startSentence: 3, endSentence: 4, visualKind: "statistic" }), seg({ id: "seg_011", startSentence: 4, endSentence: 4, visualKind: "reuse", reuseOf: "seg_009" })], 0, 5, 1);
  assert.deepEqual(out.map((s) => [s.id, s.startSentence, s.endSentence]), [["seg_001", 0, 2], ["seg_002", 3, 5]]);
  assert.equal(out[1].visualKind, "generated_image");
});

test("agent schemas tolerate real-LLM output: nulls, odd ids, long text, bad items", async () => {
  const { StoryboardChunkSchema, DirectionChunkSchema, ScriptAnalysisSchema } = await import("../src/lib/domain/agentSchemas");
  const sb = StoryboardChunkSchema.parse({ segments: [
    { id: "seg_1", startSentence: "S0", endSentence: 1, purpose: "x".repeat(900), visualKind: "photo", subject: null, composition: null, mood: null, reuseOf: null, pacing: null, importance: "0.7", depictsRealEvent: null, chapterTitle: null, text: null, statistic: { value: null }, chart: null, timeline: null, headline: null, comparison: null },
    "garbage",
  ] });
  assert.equal(sb.segments.length, 1);
  const s0 = sb.segments[0];
  assert.equal(s0.subject, "");
  assert.equal(s0.depictsRealEvent, false);
  assert.equal(s0.visualKind, "generated_image");
  assert.equal(s0.statistic, null);
  assert.equal(s0.purpose.length, 300);
  assert.equal(s0.importance, 0.7);
  const d = DirectionChunkSchema.parse({ segments: [{ segmentId: "seg_001", beats: [{ anchorText: null, layout: null, image: "img_seg_001", camera: { type: "slow_zoom_in", parameters: null }, imageEffects: null, text: { content: "" }, graphic: null, transition: null }], sound: null, rationale: null }] });
  assert.equal(d.segments[0].beats[0].layout, "fullscreen");
  assert.equal(d.segments[0].beats[0].text, null);
  assert.equal(d.segments[0].beats[0].transition.type, "hard_cut");
  const a = ScriptAnalysisSchema.parse({ mainSubject: "x", narrativeStructure: null, openingHook: null, chapters: [{ title: null, startSentence: 0, summary: null }], keyArguments: null, emotionalProgression: null, importantNumbers: [{ sentence: 2, text: "20%", value: "20", unit: null, context: null }], quotations: null, visualizableConcepts: null, dramaticRevelations: null, requiredSources: null, visualMetaphors: null });
  assert.equal(a.importantNumbers[0].value, 20);
  assert.equal(a.chapters[0].title, "Chapter");
});

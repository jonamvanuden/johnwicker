import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { SAMPLE_SCRIPT, useTempDataDir } from "./helpers";

useTempDataDir();
register("./stubs/loader.mjs", import.meta.url);

const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const stub = await import("./stubs/remotion");
// children are passed positionally to createElement
const FrameRoot = stub.FrameRoot as unknown as React.FC<{ frame: number; config: { width: number; height: number; fps: number; durationInFrames: number } }>;
const { VideoComposition } = await import("../src/remotion/VideoComposition");
const { createProject } = await import("../src/lib/repo/projects");
const { enqueueGenerationJob } = await import("../src/lib/jobs/queue");
const { Worker } = await import("../src/worker/runner");
const { latestManifest } = await import("../src/lib/repo/timeline");
const { EFFECTS } = await import("../src/lib/effects/registry");

test("every scene of a generated manifest server-renders at several frames", async () => {
  for (const styleId of ["dark_documentary", "financial_intelligence", "minimal_explainer", "investigative_journalism", "technology_future"]) {
    const p = createProject({ title: "Smoke", script: SAMPLE_SCRIPT, mode: "automatic", language: "en", styleId, voice: "Ryan", imageModel: "black-forest-labs/FLUX-1-schnell", visualDensity: "dense", budgetUsd: 2 });
    enqueueGenerationJob(p.id, "pipeline");
    const w = new Worker();
    w.poll();
    await w.drain();
    const manifest = latestManifest(p.id)!.manifest;
    const assetUrls = Object.fromEntries(Object.keys(manifest.assets).map((id) => [id, `http://assets/${id}`]));
    const config = { width: manifest.width, height: manifest.height, fps: manifest.fps, durationInFrames: manifest.durationFrames };
    for (const s of manifest.scenes) {
      for (const f of [s.startFrame, s.startFrame + 3, s.startFrame + Math.floor(s.durationFrames / 2), s.startFrame + s.durationFrames - 1]) {
        const html = renderToStaticMarkup(React.createElement(FrameRoot, { frame: f, config }, React.createElement(VideoComposition, { manifest, assetUrls })));
        assert.ok(html.length > 50, `${styleId} ${s.id}@${f}`);
        assert.ok(!html.includes("NaN"), `NaN in ${styleId} ${s.id}@${f}`);
      }
    }
  }
});

test("every registered typography, graphic, camera and transition renders", () => {
  const base = (layers: unknown[], extra: Record<string, unknown> = {}) => ({
    schemaVersion: 1, rendererVersion: "x", projectId: "p", fps: 30, width: 1920, height: 1080, durationFrames: 90, styleId: "s", styleVersion: 1,
    theme: { palette: { background: "#000000", surface: "#111111", text: "#ffffff", mutedText: "#999999", accent: "#ff0000", positive: "#00ff00", negative: "#ff0000" }, typography: { headingFont: "Inter", bodyFont: "Inter", headingWeight: 800, uppercaseHeadings: true, letterSpacingEm: 0 }, safeMarginPct: 6, captions: { enabled: true, position: "bottom", fontSize: 40, background: true } },
    assets: { a1: { type: "image", mime: "image/png", illustrative: true } }, tracks: [], captions: [{ startFrame: 0, endFrame: 90, text: "Hello" }],
    scenes: [{ id: "s1", startFrame: 0, durationFrames: 90, layout: "fullscreen", transition: { type: "hard_cut", durationFrames: 0, parameters: {} }, effects: [], layers, illustrative: true, ...extra }],
  });
  const params: Record<string, Record<string, unknown>> = {
    animated_counter: { to: 1234.5, decimals: 1, prefix: "$", suffix: "B", label: "x" },
    line_chart_reveal: { points: [{ label: "a", value: 1 }, { label: "b", value: 3 }, { label: "c", value: 2 }] },
    bar_chart_growth: { points: [{ label: "a", value: 1 }, { label: "b", value: -3 }] },
    timeline_progress: { events: [{ label: "a", date: "2001" }, { label: "b", date: "2008" }] },
    progress_indicator: { value: 40 }, animated_arrow: { fromX: 0.1, fromY: 0.1, toX: 0.9, toY: 0.9 }, circle_highlight: { x: 0.5, y: 0.5 }, underline_reveal: { x: 0.1, y: 0.8, width: 0.5 },
    document_highlight: { lines: ["one", "two"], highlightLine: 1 }, headline_reveal: { headline: "Markets crash" }, comparison_reveal: { leftLabel: "a", leftValue: "1", rightLabel: "b", rightValue: "2" },
  };
  const render = (m: unknown, frame: number) => renderToStaticMarkup(React.createElement(FrameRoot, { frame, config: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 } }, React.createElement(VideoComposition, { manifest: m as never, assetUrls: { a1: "x" } })));
  for (const e of EFFECTS) {
    let m: unknown;
    if (e.category === "typography") m = base([{ id: "t", type: "text", content: "The market fell 40% overnight", startFrame: 0, durationFrames: 90, position: "lower_third", animation: e.id, animationParams: {}, styleToken: "headline", emphasize: ["40%"], slot: "main" }]);
    else if (e.category === "graphic") m = base([{ id: "g", type: "graphic", graphic: e.id, parameters: e.params.parse(params[e.id] ?? {}), startFrame: 0, durationFrames: 90, slot: "main" }]);
    else if (e.category === "camera" || e.category === "image") m = base([{ id: "i", type: "image", assetId: "a1", startFrame: 0, durationFrames: 90, slot: "main", crop: { x: 0.3, y: 0.6, scale: 1.4 }, effects: [{ type: e.id, parameters: e.params.parse({}) }] }]);
    else if (e.category === "transition") m = base([{ id: "i", type: "image", assetId: "a1", startFrame: 0, durationFrames: 90, slot: "main", effects: [] }], { transition: { type: e.id, durationFrames: 12, parameters: e.params.parse({}) } });
    else m = base([{ id: "i", type: "image", assetId: "a1", startFrame: 0, durationFrames: 90, slot: e.id === "split_screen" ? "left" : "main", effects: [] }], { layout: e.id });
    for (const f of [0, 5, 45, 89]) {
      const html = render(m, f);
      assert.ok(!html.includes("NaN"), `NaN in ${e.id}@${f}`);
    }
  }
});

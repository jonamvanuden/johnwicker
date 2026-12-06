import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_SCRIPT, useTempDataDir } from "./helpers";

useTempDataDir();

const { createProject, getProject, updateProject } = await import("../src/lib/repo/projects");
const { enqueueGenerationJob, requestCancel } = await import("../src/lib/jobs/queue");
const { Worker } = await import("../src/worker/runner");
const { latestManifest, listCheckpoints } = await import("../src/lib/repo/timeline");
const { listScenes } = await import("../src/lib/repo/scenes");
const { costSummary } = await import("../src/lib/costs/ledger");
const { validateManifest } = await import("../src/lib/manifest/validate");
const { listAssets } = await import("../src/lib/repo/assets");
const { eventsSince } = await import("../src/lib/repo/events");

async function runUntilIdle(worker: InstanceType<typeof Worker>) {
  for (let i = 0; i < 50; i++) {
    const started = worker.poll();
    await worker.drain();
    if (!started.length) return;
  }
}

function newProject(mode: "automatic" | "studio" = "automatic") {
  return createProject({ title: "The 2008 Crash", script: SAMPLE_SCRIPT, mode, language: "en", styleId: "financial_intelligence", voice: "Eric", imageModel: "black-forest-labs/FLUX-1-schnell", visualDensity: "standard", budgetUsd: 2 });
}

test("automatic mode runs the full pipeline offline and produces a valid manifest", async () => {
  const project = newProject();
  enqueueGenerationJob(project.id, "pipeline");
  const worker = new Worker();
  await runUntilIdle(worker);

  const p = getProject(project.id)!;
  assert.equal(p.status, "PREVIEW_READY", p.error ?? "");
  const manifest = latestManifest(project.id)!;
  assert.ok(manifest, "manifest saved");
  const v = validateManifest(manifest.manifest);
  assert.ok(v.ok, JSON.stringify(v.errors.slice(0, 5)));
  assert.ok(manifest.manifest.scenes.length >= 8, `scenes: ${manifest.manifest.scenes.length}`);
  assert.equal(manifest.manifest.tracks[0].role, "narration");
  assert.equal(listCheckpoints(project.id).length, 7);

  const scenes = listScenes(project.id);
  assert.ok(scenes.every((s) => s.direction), "every scene directed");
  // Graphic segments never request images.
  const images = listAssets(project.id).filter((a) => a.type === "image");
  const graphicKeys = scenes.filter((s) => ["statistic", "typography", "chart", "headline", "timeline", "reuse"].includes(s.segment.visualKind)).map((s) => `img_${s.segment.id}`);
  assert.ok(images.every((a) => !graphicKeys.includes(a.key)));
  // The final render was queued in automatic mode.
  const events = eventsSince(project.id, 0, 5000);
  assert.ok(events.some((e) => e.type === "render.queued"));
  assert.ok(costSummary(project.id).calls > 0);
});

test("resuming re-uses checkpoints and never regenerates successful assets", async () => {
  const project = newProject();
  enqueueGenerationJob(project.id, "pipeline");
  const worker = new Worker();
  await runUntilIdle(worker);
  const before = listAssets(project.id).length;
  const calls = costSummary(project.id).calls;

  enqueueGenerationJob(project.id, "pipeline");
  await runUntilIdle(worker);
  assert.equal(listAssets(project.id).length, before, "no new assets");
  assert.equal(costSummary(project.id).calls, calls, "no new paid calls");
  assert.equal(getProject(project.id)!.status, "PREVIEW_READY");
});

test("studio mode stops for storyboard approval", async () => {
  const project = newProject("studio");
  enqueueGenerationJob(project.id, "pipeline");
  const worker = new Worker();
  await runUntilIdle(worker);
  let p = getProject(project.id)!;
  assert.equal(p.status, "AWAITING_APPROVAL");
  assert.ok(listScenes(project.id).length > 0);
  assert.equal(listAssets(project.id).filter((a) => a.type === "image").length, 0, "no images before approval");

  updateProject(project.id, { settings: { approvals: { storyboard: true } } });
  enqueueGenerationJob(project.id, "pipeline");
  await runUntilIdle(worker);
  p = getProject(project.id)!;
  assert.equal(p.status, "AWAITING_APPROVAL", "waits for asset approval");
  updateProject(project.id, { settings: { approvals: { storyboard: true, assets: true } } });
  enqueueGenerationJob(project.id, "pipeline");
  await runUntilIdle(worker);
  assert.equal(getProject(project.id)!.status, "PREVIEW_READY");
});

test("image regeneration creates a new version and a new manifest", async () => {
  const project = newProject();
  enqueueGenerationJob(project.id, "pipeline");
  const worker = new Worker();
  await runUntilIdle(worker);
  const m1 = latestManifest(project.id)!;
  const scene = listScenes(project.id).find((s) => s.segment.visualKind === "generated_image")!;
  enqueueGenerationJob(project.id, "regenerate_image", { sceneId: scene.id, prompt: "a lone trader at night, city lights" });
  await runUntilIdle(worker);
  const m2 = latestManifest(project.id)!;
  assert.ok(m2.version > m1.version);
  const versions = listAssets(project.id).filter((a) => a.key === `img_${scene.segment.id}`);
  assert.ok(versions.length >= 2);
  assert.equal(getProject(project.id)!.status, "PREVIEW_READY");
});

test("budget limit pauses production with BUDGET_EXCEEDED", async () => {
  const { setProviders, getProviders } = await import("../src/lib/providers");
  const base = getProviders();
  // A provider that costs $0.5 per image against a $1 budget.
  setProviders({ ...base, image: Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image, { estimateCost: () => 0.5 }) });
  try {
    const project = newProject();
    updateProject(project.id, { budgetUsd: 1 });
    enqueueGenerationJob(project.id, "pipeline");
    const worker = new Worker();
    await runUntilIdle(worker);
    const p = getProject(project.id)!;
    assert.equal(p.status, "BUDGET_EXCEEDED");
    assert.ok(costSummary(project.id).committedUsd <= 1 + 1e-9);
  } finally {
    setProviders(undefined);
  }
});

test("cancel request stops a running job", async () => {
  const project = newProject();
  enqueueGenerationJob(project.id, "pipeline");
  requestCancel(project.id);
  const worker = new Worker();
  await runUntilIdle(worker);
  assert.notEqual(getProject(project.id)!.status, "PREVIEW_READY");
});

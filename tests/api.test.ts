import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_SCRIPT, useTempDataDir } from "./helpers";

useTempDataDir();

// Route handlers are plain functions over Request/Response, so they can be exercised without Next.js.
const projects = await import("../src/app/api/projects/route");
const project = await import("../src/app/api/projects/[id]/route");
const generate = await import("../src/app/api/projects/[id]/generate/route");
const pause = await import("../src/app/api/projects/[id]/pause/route");
const resume = await import("../src/app/api/projects/[id]/resume/route");
const storyboard = await import("../src/app/api/projects/[id]/storyboard/route");
const manifestRoute = await import("../src/app/api/projects/[id]/manifest/route");
const costsRoute = await import("../src/app/api/projects/[id]/costs/route");
const events = await import("../src/app/api/projects/[id]/events/route");
const scenePatch = await import("../src/app/api/scenes/[id]/route");
const regen = await import("../src/app/api/scenes/[id]/regenerate-image/route");
const redirectRoute = await import("../src/app/api/scenes/[id]/redirect/route");
const styles = await import("../src/app/api/styles/route");
const style = await import("../src/app/api/styles/[id]/route");
const providers = await import("../src/app/api/providers/route");
const effects = await import("../src/app/api/effects/route");
const estimate = await import("../src/app/api/estimate/route");
const assetRoute = await import("../src/app/api/assets/[id]/route");
const upload = await import("../src/app/api/projects/[id]/assets/route");
const { Worker } = await import("../src/worker/runner");
const { claimNextJob, enqueueGenerationJob, getJob } = await import("../src/lib/jobs/queue");
const { getDb } = await import("../src/lib/db");
const { reserve, settle, markUnknown } = await import("../src/lib/costs/ledger");
const { UnknownOutcomeError } = await import("../src/lib/providers/types");
const { encodePng } = await import("../src/lib/providers/mock/media");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown, url = "http://test/x") => new Request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const worker = new Worker();
async function drain() {
  for (let i = 0; i < 30; i++) {
    const s = worker.poll();
    await worker.drain();
    if (!s.length) return;
  }
}

async function createProject(mode: "automatic" | "studio" = "studio") {
  const res = await projects.POST(req("POST", { title: "API test", script: SAMPLE_SCRIPT, mode, styleId: "investigative_journalism", budgetUsd: 2 }), undefined as never);
  assert.equal(res.status, 201);
  return ((await res.json()) as { project: { id: string; estimatedCostUsd: number } }).project;
}

test("validation errors return 400 with details; unknown ids 404; bad ids 400", async () => {
  const bad = await projects.POST(req("POST", { title: "", script: "short" }), undefined as never);
  assert.equal(bad.status, 400);
  assert.ok(((await bad.json()) as { details: unknown[] }).details.length > 0);
  assert.equal((await project.GET(req("GET"), ctx("prj_doesnotexist000"))).status, 404);
  assert.equal((await project.GET(req("GET"), ctx("../etc"))).status, 400);
});

test("catalog endpoints expose effects, styles and providers without secrets", async () => {
  const eff = (await (await effects.GET(req("GET"), undefined as never)).json()) as { effects: { id: string }[] };
  assert.ok(eff.effects.some((e) => e.id === "kinetic_typography"));
  const st = (await (await styles.GET(req("GET"), undefined as never)).json()) as { styles: { id: string }[] };
  assert.equal(st.styles.length >= 5, true);
  const pv = await (await providers.GET(req("GET"), undefined as never)).text();
  assert.ok(!/api[_-]?key"\s*:\s*"/i.test(pv));
  const est = (await (await estimate.POST(req("POST", { script: SAMPLE_SCRIPT }), undefined as never)).json()) as { estimate: { images: number } };
  assert.ok(est.estimate.images > 0);
});

test("style duplicate, edit (new version) and export", async () => {
  const dup = (await (await styles.POST(req("POST", { duplicateOf: "dark_documentary", name: "Mine" }), undefined as never)).json()) as { style: { id: string; version: number } };
  const edited = (await (await style.PATCH(req("PATCH", { vignette: 0.9 }), ctx(dup.style.id))).json()) as { style: { version: number; definition: { vignette: number } } };
  assert.equal(edited.style.version, 2);
  assert.equal(edited.style.definition.vignette, 0.9);
  const bad = await style.PATCH(req("PATCH", { palette: { background: "red" } }), ctx(dup.style.id));
  assert.equal(bad.status, 400);
  const exp = (await (await style.GET(req("GET"), ctx(dup.style.id))).json()) as { definition: { name: string } };
  assert.equal(exp.definition.name, "Mine");
});

test("studio flow over the API: generate → approve → edit scene → regenerate → redirect", async () => {
  const p = await createProject("studio");
  assert.ok(p.estimatedCostUsd >= 0);
  assert.equal((await generate.POST(req("POST", {}), ctx(p.id))).status, 202);
  await drain();
  let detail = (await (await project.GET(req("GET"), ctx(p.id))).json()) as { project: { status: string } };
  assert.equal(detail.project.status, "AWAITING_APPROVAL");
  assert.equal((await resume.POST(req("POST", {}), ctx(p.id))).status, 409, "approval required");
  await resume.POST(req("POST", { approve: true }), ctx(p.id));
  await drain();
  await resume.POST(req("POST", { approve: true }), ctx(p.id));
  await drain();
  detail = (await (await project.GET(req("GET"), ctx(p.id))).json()) as { project: { status: string } };
  assert.equal(detail.project.status, "PREVIEW_READY");

  const sb = (await (await storyboard.GET(req("GET"), ctx(p.id))).json()) as { scenes: { id: string; segment: { visualKind: string }; image: { url: string } | null; direction: { beats: unknown[]; sound: unknown } }[] };
  const imgScene = sb.scenes.find((s) => s.image)!;
  const assetId = imgScene.image!.url.split("/").pop()!;
  const asset = await assetRoute.GET(new Request("http://t/a", { headers: { range: "bytes=0-7" } }), ctx(assetId));
  assert.equal(asset.status, 206);
  assert.equal(asset.headers.get("content-type"), "image/png");

  const m1 = (await (await manifestRoute.GET(req("GET"), ctx(p.id))).json()) as { version: number; assetUrls: Record<string, string> };
  assert.ok(Object.values(m1.assetUrls).every((u) => u.startsWith("/api/assets/")));

  // Edit a scene's text overlay: the timeline is rebuilt.
  const edited = { ...imgScene.direction, beats: imgScene.direction.beats.map((b, i) => (i === 0 ? { ...(b as object), text: { content: "Edited headline", animation: "dramatic_text", position: "top", styleToken: "headline", emphasize: [], anchorText: null } } : b)) };
  assert.equal((await scenePatch.PATCH(req("PATCH", { direction: edited }), ctx(imgScene.id))).status, 200);
  await drain();
  const m2 = (await (await manifestRoute.GET(req("GET"), ctx(p.id))).json()) as { version: number; manifest: { scenes: { layers: { type: string; content?: string }[] }[] } };
  assert.ok(m2.version > m1.version);
  assert.ok(m2.manifest.scenes.some((s) => s.layers.some((l) => l.content === "Edited headline")));

  // Locking blocks AI changes.
  await scenePatch.PATCH(req("PATCH", { locked: true, recompile: false }), ctx(imgScene.id));
  assert.equal((await regen.POST(req("POST", {}), ctx(imgScene.id))).status, 409);
  await scenePatch.PATCH(req("PATCH", { locked: false, recompile: false }), ctx(imgScene.id));

  assert.equal((await regen.POST(req("POST", { prompt: "an empty trading floor at dawn" }), ctx(imgScene.id))).status, 202);
  await drain();
  assert.equal((await redirectRoute.POST(req("POST", { instruction: "More tension, show the number" }), ctx(imgScene.id))).status, 202);
  await drain();
  const sb2 = (await (await storyboard.GET(req("GET"), ctx(p.id))).json()) as { scenes: { id: string; image: { version: number } | null; direction: { rationale: string } }[] };
  const after = sb2.scenes.find((s) => s.id === imgScene.id)!;
  assert.ok(after.image!.version >= 2);
  assert.match(after.direction.rationale, /Redirected/);

  const costs = (await (await costsRoute.GET(req("GET"), ctx(p.id))).json()) as { ledger: unknown[]; summary: { calls: number } };
  assert.ok(costs.ledger.length > 0);
});

test("SSE stream sends events and a status snapshot", async () => {
  const p = await createProject("automatic");
  const ac = new AbortController();
  const res = await events.GET(new Request(`http://t/api/projects/${p.id}/events?after=0`, { signal: ac.signal }), ctx(p.id));
  assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const reader = res.body!.getReader();
  let text = "";
  while (!text.includes("event: snapshot")) text += new TextDecoder().decode((await reader.read()).value);
  ac.abort();
  assert.match(text, /event: event/);
  assert.match(text, /project.created/);
});

test("pause stops a running pipeline and resume continues from checkpoints", async () => {
  const p = await createProject("automatic");
  await generate.POST(req("POST", {}), ctx(p.id));
  const started = worker.poll();
  assert.equal(started.length, 1);
  await pause.POST(req("POST"), ctx(p.id));
  await worker.drain();
  let s = ((await (await project.GET(req("GET"), ctx(p.id))).json()) as { project: { status: string } }).project.status;
  assert.equal(s, "PAUSED");
  await resume.POST(req("POST", {}), ctx(p.id));
  await drain();
  s = ((await (await project.GET(req("GET"), ctx(p.id))).json()) as { project: { status: string } }).project.status;
  assert.equal(s, "PREVIEW_READY");
});

test("an expired lease (crashed worker) is re-claimed and resumes", async () => {
  const p = await createProject("automatic");
  const job = enqueueGenerationJob(p.id, "pipeline");
  const claimed = claimNextJob("generation_jobs", "dead-worker", 60_000)!;
  assert.equal(claimed.id, job.id);
  assert.equal(claimNextJob("generation_jobs", "other", 60_000), undefined, "lease held");
  getDb().run("UPDATE generation_jobs SET lease_expires_at = ? WHERE id = ?", Date.now() - 1, job.id);
  await drain();
  assert.equal(getJob("generation_jobs", job.id)!.status, "completed");
  assert.equal(getJob("generation_jobs", job.id)!.attempts, 2);
});

test("unknown billing outcomes block blind resubmission", async () => {
  const p = await createProject("automatic");
  const base = { projectId: p.id, provider: "x", model: "m", requestType: "image" as const, estimateUsd: 0.01, logicalKey: `${p.id}:image:test` };
  const r1 = reserve(base);
  settle(r1.id, { reportedCostUsd: 0.01 });
  const r2 = reserve(base);
  assert.notEqual(r1.idempotencyKey, r2.idempotencyKey);
  markUnknown(r2.id, "timeout");
  assert.throws(() => reserve(base), UnknownOutcomeError);
  // An orphaned reservation (crash mid-flight) is treated the same way.
  const other = { ...base, logicalKey: `${p.id}:image:orphan` };
  reserve(other);
  assert.throws(() => reserve(other), UnknownOutcomeError);
});

test("uploads are validated by content, not by the claimed type", async () => {
  const p = await createProject("automatic");
  const form = new FormData();
  form.append("file", new Blob(["<html>not an image</html>"], { type: "image/png" }), "x.png");
  form.append("kind", "image");
  form.append("key", "img_seg_001");
  form.append("source", "my camera");
  form.append("license", "own work");
  assert.equal((await upload.POST(new Request("http://t", { method: "POST", body: form }), ctx(p.id))).status, 415);
  const ok = new FormData();
  ok.append("file", new Blob([new Uint8Array(encodePng(4, 4, () => [1, 2, 3]))], { type: "image/png" }), "x.png");
  ok.append("kind", "image");
  ok.append("key", "img_seg_001");
  ok.append("source", "my camera");
  ok.append("license", "own work");
  assert.equal((await upload.POST(new Request("http://t", { method: "POST", body: ok }), ctx(p.id))).status, 201);
});

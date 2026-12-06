"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Player, type PlayerRef } from "@remotion/player";
import { VideoComposition } from "@/remotion/VideoComposition";
import { PIPELINE_STAGES } from "@/lib/domain/states";
import type { ProjectEvent } from "@/lib/repo/events";
import { api, fmtUsd, useApi, useProjectEvents, type ManifestResponse, type ProjectSummary, type StoryboardResponse } from "../api";
import { ProgressBar, StatusBadge } from "../StatusBadge";
import { ProductionMonitor } from "./ProductionMonitor";
import { ScenePanel } from "./ScenePanel";
import { Timeline } from "./Timeline";

interface Detail {
  project: ProjectSummary;
  checkpoints: { stage: string }[];
  renders: { id: string; preset: string; status: string; progress: number; error: string | null }[];
}

const RELOAD_ON = new Set(["stage.complete", "image.regenerated", "status", "render.complete", "asset.uploaded", "approval.required", "error", "budget.exceeded"]);

export function Studio({ id, initialMonitor }: { id: string; initialMonitor: boolean }) {
  const detail = useApi<Detail>(`/api/projects/${id}`);
  const storyboard = useApi<StoryboardResponse>(`/api/projects/${id}/storyboard`);
  const manifest = useApi<ManifestResponse>(`/api/projects/${id}/manifest`);
  const [waveform, setWaveform] = useState<number[]>();
  const [selected, setSelected] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [view, setView] = useState<"studio" | "monitor">(initialMonitor ? "monitor" : "studio");
  const [range, setRange] = useState<[number, number] | null>(null);
  const [err, setErr] = useState<string>();
  const playerRef = useRef<PlayerRef>(null);

  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleReload = useCallback(() => {
    clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => {
      void detail.reload();
      void storyboard.reload();
      void manifest.reload();
    }, 400);
  }, [detail, storyboard, manifest]);
  const onEvent = useCallback((e: ProjectEvent) => {
    if (RELOAD_ON.has(e.type)) scheduleReload();
  }, [scheduleReload]);
  const live = useProjectEvents(id, onEvent);

  const project = live.project ?? detail.data?.project;
  const m = manifest.data?.manifest;

  useEffect(() => {
    if (!m) return;
    api<{ peaks: number[] }>(`/api/projects/${id}/waveform?buckets=3000`).then((r) => setWaveform(r.peaks)).catch(() => undefined);
  }, [id, m?.tracks[0]?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    const onFrame = (e: { detail: { frame: number } }) => {
      setFrame(e.detail.frame);
      if (range && e.detail.frame >= range[1]) {
        p.pause();
        setRange(null);
      }
    };
    p.addEventListener("frameupdate", onFrame);
    return () => p.removeEventListener("frameupdate", onFrame);
  }, [m, range]);

  const scenes = storyboard.data?.scenes ?? [];
  const sel = scenes.find((s) => s.segment.id === selected) ?? null;

  // Follow the playhead in the storyboard list.
  const currentSegment = useMemo(() => m?.scenes.find((s) => frame >= s.startFrame && frame < s.startFrame + s.durationFrames)?.segmentId, [m, frame]);

  const seek = (f: number) => {
    playerRef.current?.seekTo(f);
    setFrame(f);
  };
  const selectSegment = (segId: string) => {
    setSelected(segId);
    const sc = m?.scenes.find((s) => s.segmentId === segId);
    if (sc) seek(sc.startFrame);
  };
  const previewScene = () => {
    if (!m || !sel) return;
    const sc = m.scenes.filter((s) => s.segmentId === sel.segment.id);
    if (!sc.length) return;
    const start = sc[0].startFrame;
    const end = sc[sc.length - 1].startFrame + sc[sc.length - 1].durationFrames;
    setRange([start, end]);
    seek(start);
    playerRef.current?.play();
  };

  const action = async (path: string, json: unknown = {}) => {
    setErr(undefined);
    try {
      await api(path, { method: "POST", json });
      scheduleReload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (detail.error) return <div className="p-8 text-bad">{detail.error.message}</div>;
  if (!project) return <div className="p-8 text-ink-300">Loading…</div>;

  const status = project.status;
  const running = (PIPELINE_STAGES as readonly string[]).includes(status) || status === "RENDERING";
  const busyJob = running;
  const lastRender = detail.data?.renders[0];

  return (
    <div className="h-[calc(100vh-3rem)] flex flex-col">
      {/* Top bar */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-ink-700 bg-ink-900">
        <Link href="/" className="text-ink-400 hover:text-ink-100 text-sm">←</Link>
        <div className="min-w-0">
          <div className="font-medium truncate max-w-[32ch]">{project.title}</div>
          <div className="text-[11px] text-ink-400">{project.styleId.replace(/_/g, " ")} · {project.voice} · {project.mode} mode</div>
        </div>
        <StatusBadge status={status} />
        <div className="w-40 hidden md:block">
          <div className="text-[10px] text-ink-400 mb-0.5 truncate">{project.progress.currentLabel}</div>
          <ProgressBar value={project.progress.fraction} />
        </div>
        <div className="text-xs font-mono text-ink-300 hidden lg:block">
          {fmtUsd(project.costs.actualUsd, 3)} / {fmtUsd(project.costs.budgetUsd)}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="flex rounded-md border border-ink-600 overflow-hidden text-xs">
            <button className={`px-3 py-1.5 ${view === "studio" ? "bg-ink-700" : ""}`} onClick={() => setView("studio")}>Studio</button>
            <button className={`px-3 py-1.5 ${view === "monitor" ? "bg-ink-700" : ""}`} onClick={() => setView("monitor")}>Monitor</button>
          </div>
          {(status === "CREATED" || status === "PREVIEW_READY" || status === "COMPLETED") && !running && (
            <button className="btn" onClick={() => action(`/api/projects/${id}/generate`)}>{status === "CREATED" ? "Generate video" : "Re-run pipeline"}</button>
          )}
          {running && <button className="btn" onClick={() => action(`/api/projects/${id}/pause`)}>Pause</button>}
          {status === "AWAITING_APPROVAL" && <button className="btn btn-primary" onClick={() => action(`/api/projects/${id}/resume`, { approve: true })}>Approve & continue</button>}
          {["PAUSED", "FAILED", "BUDGET_EXCEEDED", "CANCELLED"].includes(status) && <button className="btn" onClick={() => action(`/api/projects/${id}/resume`)}>Resume</button>}
          {running && <button className="btn btn-danger" onClick={() => confirm("Cancel production?") && action(`/api/projects/${id}/cancel`)}>Cancel</button>}
          {m && !running && (
            <>
              <button className="btn" onClick={() => action(`/api/projects/${id}/render`, { preset: "preview" })}>Preview render</button>
              <button className="btn btn-primary" onClick={() => action(`/api/projects/${id}/render`, { preset: "final" })}>Render MP4</button>
            </>
          )}
          {status === "COMPLETED" && <a className="btn" href={`/api/projects/${id}/export?format=zip`}>Export</a>}
        </div>
      </div>
      {(err || project.error) && <div className="px-4 py-1.5 text-xs bg-bad/10 text-bad border-b border-bad/30">{err ?? project.error}</div>}
      {status === "AWAITING_APPROVAL" && <div className="px-4 py-1.5 text-xs bg-signal/10 text-signal border-b border-signal/30">Studio mode: review the {project.progress.completedStages >= 6 ? "generated images" : "storyboard"}, edit or lock scenes, then approve to continue.</div>}
      {lastRender && lastRender.status === "running" && <div className="px-4 py-1 text-xs text-ink-300 border-b border-ink-700 flex items-center gap-3">Rendering {lastRender.preset}… <ProgressBar value={lastRender.progress} className="w-48" /> {Math.round(lastRender.progress * 100)}%</div>}

      {view === "monitor" ? (
        <div className="flex-1 min-h-0 p-4">
          <ProductionMonitor project={project} costs={live.costs} events={live.events} checkpoints={detail.data?.checkpoints.map((c) => c.stage) ?? []} connected={live.connected} />
        </div>
      ) : (
        <div className="flex-1 min-h-0 grid grid-rows-[1fr_auto] gap-2 p-2">
          <div className="min-h-0 grid grid-cols-[280px_1fr_340px] gap-2">
            {/* Storyboard */}
            <div className="panel flex flex-col min-h-0">
              <div className="px-3 py-2 border-b border-ink-700 flex justify-between items-center">
                <span className="label">Storyboard</span>
                <span className="text-[11px] text-ink-400">{scenes.length} segments</span>
              </div>
              <div className="flex-1 overflow-auto p-1.5 grid content-start gap-1">
                {scenes.length === 0 && <div className="text-xs text-ink-400 p-3">The storyboard appears after script analysis.</div>}
                {scenes.map((s) => (
                  <button key={s.id} onClick={() => selectSegment(s.segment.id)} className={`text-left rounded-md p-1.5 flex gap-2 border transition ${s.segment.id === selected ? "border-signal bg-signal/5" : s.segment.id === currentSegment ? "border-ink-600 bg-ink-800" : "border-transparent hover:bg-ink-800"}`}>
                    <div className="w-20 aspect-video rounded bg-ink-800 overflow-hidden shrink-0 relative">
                      {s.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={s.image.url} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="absolute inset-0 grid place-items-center text-[9px] text-ink-400 text-center px-1">{s.segment.visualKind.replace(/_/g, " ")}</div>
                      )}
                      {s.locked && <span className="absolute top-0.5 right-0.5 text-[9px]">🔒</span>}
                      {(s.status === "failed" || s.imageStatus === "failed") && <span className="absolute inset-0 bg-bad/30 grid place-items-center text-[10px]">failed</span>}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] text-ink-400 font-mono">{s.segment.id.replace("seg_", "#")} · {s.direction?.beats.length ?? 0} beats</div>
                      <div className="text-[12px] leading-4 line-clamp-3 text-ink-300">{s.segment.chapterTitle ? <b className="text-signal">{s.segment.chapterTitle} · </b> : null}{s.narration}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Player */}
            <div className="panel flex flex-col min-h-0 overflow-hidden">
              {m && manifest.data ? (
                <div className="flex-1 min-h-0 grid place-items-center bg-black">
                  <Player
                    ref={playerRef}
                    component={VideoComposition}
                    inputProps={{ manifest: m, assetUrls: manifest.data.assetUrls, sceneId: null }}
                    durationInFrames={m.durationFrames}
                    fps={m.fps}
                    compositionWidth={m.width}
                    compositionHeight={m.height}
                    style={{ width: "100%", maxHeight: "100%", aspectRatio: "16 / 9" }}
                    controls
                    clickToPlay
                    spaceKeyToPlayOrPause
                  />
                </div>
              ) : (
                <div className="flex-1 grid place-items-center text-center p-8">
                  <div>
                    <div className="text-ink-300 mb-2">{running ? project.progress.currentLabel + "…" : "No preview yet"}</div>
                    <div className="text-xs text-ink-400 max-w-sm">The preview appears once the timeline has been validated. Follow progress in the Monitor tab.</div>
                    {running && <button className="btn mt-4" onClick={() => setView("monitor")}>Open monitor</button>}
                  </div>
                </div>
              )}
              {manifest.data && <div className="px-3 py-1 text-[11px] text-ink-400 border-t border-ink-700">Timeline v{manifest.data.version} · same composition as the final render</div>}
            </div>

            {/* Properties */}
            <div className="panel min-h-0 overflow-auto p-3">
              {sel ? <ScenePanel scene={sel} onChanged={scheduleReload} onPreview={previewScene} busy={busyJob} /> : <div className="text-xs text-ink-400">Select a scene in the storyboard or on the timeline.</div>}
            </div>
          </div>

          <div className="h-[250px]">
            {m ? <Timeline manifest={m} frame={frame} selectedSegmentId={selected} onSeek={seek} onSelectSegment={selectSegment} waveform={waveform} /> : <div className="panel h-full grid place-items-center text-xs text-ink-400">Timeline appears after validation.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

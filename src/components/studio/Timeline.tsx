"use client";

import { useEffect, useRef, useState } from "react";
import type { Manifest } from "@/lib/manifest/schema";
import { fmtDuration } from "../api";

const TRACK_H = 34;

/** Horizontal multitrack timeline: scenes, typography, narration waveform, music, SFX and playhead. */
export function Timeline({ manifest, frame, selectedSegmentId, onSeek, onSelectSegment, waveform }: { manifest: Manifest; frame: number; selectedSegmentId?: string | null; onSeek(frame: number): void; onSelectSegment(segmentId: string): void; waveform?: number[] }) {
  const [pxPerSec, setPxPerSec] = useState(24);
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fps = manifest.fps;
  const total = manifest.durationFrames;
  const width = Math.max(400, (total / fps) * pxPerSec);
  const x = (f: number) => (f / fps) * pxPerSec;

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !waveform?.length) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    c.width = Math.min(16000, Math.floor(width));
    c.height = TRACK_H * 2;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#5fb3a8";
    const per = c.width / waveform.length;
    for (let i = 0; i < waveform.length; i++) {
      const h = Math.max(1, waveform[i] * c.height * 0.95);
      ctx.fillRect(i * per, (c.height - h) / 2, Math.max(1, per - 0.3), h);
    }
  }, [waveform, width]);

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const px = x(frame);
    if (px < el.scrollLeft + 40 || px > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, px - el.clientWidth / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, pxPerSec]);

  const seekFromEvent = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    onSeek(Math.max(0, Math.min(total - 1, Math.round((px / pxPerSec) * fps))));
  };

  const texts = manifest.scenes.flatMap((s) => s.layers.filter((l) => l.type === "text").map((l) => ({ s, l: l as Extract<typeof l, { type: "text" }> })));
  const music = manifest.tracks.filter((t) => t.role === "music");
  const sfx = manifest.tracks.filter((t) => t.role === "sfx");
  const ticks = Math.ceil(total / fps / (pxPerSec < 15 ? 30 : pxPerSec < 40 ? 10 : 5));
  const tickEvery = pxPerSec < 15 ? 30 : pxPerSec < 40 ? 10 : 5;

  return (
    <div className="panel flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-3 px-3 py-1.5 border-b border-ink-700 text-xs">
        <span className="label">Timeline</span>
        <span className="font-mono text-ink-300">{fmtDuration(frame / fps)} / {fmtDuration(total / fps)} · frame {frame}</span>
        <span className="text-ink-400">{manifest.scenes.length} scenes</span>
        <label className="ml-auto flex items-center gap-2 text-ink-300">
          Zoom
          <input type="range" min={6} max={120} value={pxPerSec} onChange={(e) => setPxPerSec(Number(e.target.value))} />
        </label>
      </div>
      <div className="flex flex-1 min-h-0">
        <div className="w-24 shrink-0 border-r border-ink-700 text-[11px] text-ink-300 pt-5">
          {["Scenes", "Typography", "Narration", "Music", "SFX"].map((t, i) => (
            <div key={t} className="px-2 flex items-center" style={{ height: i === 2 ? TRACK_H * 2 : TRACK_H }}>{t}</div>
          ))}
        </div>
        <div ref={scrollRef} className="flex-1 overflow-x-auto overflow-y-hidden relative">
          <div className="relative" style={{ width }} onMouseDown={seekFromEvent}>
            <div className="h-5 relative border-b border-ink-700">
              {Array.from({ length: ticks + 1 }, (_, i) => (
                <div key={i} className="absolute top-0 h-full border-l border-ink-700 text-[10px] text-ink-400 pl-1" style={{ left: i * tickEvery * pxPerSec }}>{fmtDuration(i * tickEvery)}</div>
              ))}
            </div>
            {/* Scenes */}
            <div className="relative" style={{ height: TRACK_H }}>
              {manifest.scenes.map((s) => {
                const hasImage = s.layers.some((l) => l.type === "image");
                const hasGfx = s.layers.some((l) => l.type === "graphic");
                const sel = s.segmentId === selectedSegmentId;
                return (
                  <div
                    key={s.id}
                    title={`${s.id} · ${s.segmentId} · ${s.layout} · ${(s.durationFrames / fps).toFixed(1)}s · ${s.transition.type}`}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (s.segmentId) onSelectSegment(s.segmentId);
                      onSeek(s.startFrame);
                    }}
                    className={`absolute top-1 bottom-1 rounded-[4px] border text-[10px] px-1 overflow-hidden whitespace-nowrap cursor-pointer ${sel ? "border-signal bg-signal/25 text-ink-100" : hasGfx ? "border-sky-500/40 bg-sky-500/15 text-sky-200" : hasImage ? "border-ink-600 bg-ink-700 text-ink-300" : "border-violet-400/40 bg-violet-400/15 text-violet-200"}`}
                    style={{ left: x(s.startFrame) + 1, width: Math.max(2, x(s.durationFrames) - 2) }}
                  >
                    {s.transition.type !== "hard_cut" && <span className="absolute left-0 top-0 bottom-0 bg-white/15" style={{ width: x(s.transition.durationFrames) }} />}
                    <span className="relative">{s.segmentId?.replace("seg_", "")}</span>
                  </div>
                );
              })}
            </div>
            {/* Typography */}
            <div className="relative" style={{ height: TRACK_H }}>
              {texts.map(({ s, l }) => (
                <div key={l.id} title={`${l.animation}: ${l.content}`} className="absolute top-1.5 bottom-1.5 rounded-[3px] bg-amber-300/20 border border-amber-300/40 text-[10px] text-amber-100 px-1 overflow-hidden whitespace-nowrap" style={{ left: x(s.startFrame + l.startFrame), width: Math.max(2, x(l.durationFrames)) }}>
                  {l.content}
                </div>
              ))}
            </div>
            {/* Narration */}
            <div className="relative border-y border-ink-700/60" style={{ height: TRACK_H * 2 }}>
              <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
            </div>
            {/* Music */}
            <div className="relative" style={{ height: TRACK_H }}>
              {music.map((t) => (
                <div key={t.id} className="absolute top-1.5 bottom-1.5 rounded-[3px] bg-emerald-400/15 border border-emerald-400/30" style={{ left: x(t.startFrame), width: x(t.durationFrames ?? total - t.startFrame), opacity: 0.4 + t.volume }} title={`music · volume ${t.volume.toFixed(2)}`} />
              ))}
            </div>
            {/* SFX */}
            <div className="relative" style={{ height: TRACK_H }}>
              {sfx.map((t) => (
                <div key={t.id} className="absolute top-2 w-2 h-4 rounded-sm bg-pink-400/70" style={{ left: x(t.startFrame) }} title={t.id} />
              ))}
            </div>
            {/* Playhead */}
            <div className="absolute top-0 bottom-0 w-px bg-signal pointer-events-none" style={{ left: x(frame) }}>
              <div className="w-2.5 h-2.5 bg-signal rotate-45 -ml-[4.5px] -mt-1" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

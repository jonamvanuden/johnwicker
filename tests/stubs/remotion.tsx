/**
 * Minimal stand-in for the "remotion" package used by the smoke test to
 * server-render compositions frame by frame without Chromium.
 */
import React, { createContext, useContext } from "react";

type Cfg = { width: number; height: number; fps: number; durationInFrames: number };
const FrameCtx = createContext(0);
const ConfigCtx = createContext<Cfg>({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });

export function FrameRoot({ frame, config, children }: { frame: number; config: Cfg; children: React.ReactNode }) {
  return (
    <ConfigCtx.Provider value={config}>
      <FrameCtx.Provider value={frame}>{children}</FrameCtx.Provider>
    </ConfigCtx.Provider>
  );
}
export const useCurrentFrame = () => useContext(FrameCtx);
export const useVideoConfig = () => useContext(ConfigCtx);
export const AbsoluteFill = ({ style, children }: { style?: React.CSSProperties; children?: React.ReactNode }) => <div style={{ position: "absolute", inset: 0, ...style }}>{children}</div>;
export function Sequence({ from = 0, durationInFrames = Infinity, children }: { from?: number; durationInFrames?: number; children?: React.ReactNode; name?: string; layout?: string }) {
  const frame = useCurrentFrame();
  if (frame < from || frame >= from + durationInFrames) return null;
  return <FrameCtx.Provider value={frame - from}>{children}</FrameCtx.Provider>;
}
export const Img = (p: { src: string; style?: React.CSSProperties }) => <img src={p.src} style={p.style} />;
export const OffthreadVideo = (p: { src: string; style?: React.CSSProperties }) => <video src={p.src} style={p.style} />;
export function Audio(p: { src: string; volume?: number | ((f: number) => number); startFrom?: number }) {
  const v = typeof p.volume === "function" ? p.volume(useCurrentFrame()) : p.volume;
  if (typeof v === "number" && (Number.isNaN(v) || v < 0)) throw new Error(`invalid volume ${v}`);
  return <audio src={p.src} data-volume={v} />;
}
export const Composition = () => null;
export const registerRoot = () => undefined;

import React from "react";
import { AbsoluteFill, Audio, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { transitionState } from "../lib/effects/math";
import type { Layer, Manifest, Scene } from "../lib/manifest/schema";
import { slotRect } from "./layout";
import { EffectOverlays, MediaLayerView } from "./layers/ImageLayerView";
import { GraphicLayerView } from "./layers/GraphicLayerView";
import { TextLayerView } from "./layers/TextLayerView";
import { ThemeProvider, useTheme } from "./theme";

export interface VideoProps extends Record<string, unknown> {
  manifest: Manifest;
  /** assetId → URL the renderer or browser can load. */
  assetUrls: Record<string, string>;
  /** Show only one scene (Studio scene preview). */
  sceneId?: string | null;
}

function LayerView({ layer, scene, assetUrls }: { layer: Layer; scene: Scene; assetUrls: Record<string, string> }) {
  const { width, height } = useVideoConfig();
  const theme = useTheme();
  switch (layer.type) {
    case "image":
    case "video": {
      const src = assetUrls[layer.assetId];
      if (!src) return null;
      return <MediaLayerView layer={layer} rect={slotRect(scene.layout, layer.slot, width, height, theme.safeMarginPct)} src={src} />;
    }
    case "text":
      return <TextLayerView layer={layer} layout={scene.layout} />;
    case "graphic":
      return <GraphicLayerView layer={layer} layout={scene.layout} />;
  }
}

/** One scene: its layers plus the incoming transition. Layers are offset relative to the scene. */
export function SceneView({ scene, assetUrls }: { scene: Scene; assetUrls: Record<string, string> }) {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const theme = useTheme();
  const tr = transitionState(scene.transition.type, scene.transition.parameters, frame, scene.transition.durationFrames);
  const filters = [tr.blur ? `blur(${tr.blur.toFixed(2)}px)` : "", tr.hueRotate ? `hue-rotate(${tr.hueRotate.toFixed(1)}deg)` : ""].filter(Boolean).join(" ");
  // Text and graphics sit above media; draw media first.
  const ordered = [...scene.layers].sort((a, b) => rank(a) - rank(b));
  return (
    <AbsoluteFill>
      {tr.underlay && <AbsoluteFill style={{ background: tr.underlay.color, opacity: tr.underlay.opacity }} />}
      <AbsoluteFill style={{ opacity: tr.opacity, clipPath: tr.clipPath, filter: filters || undefined, transform: tr.x ? `translateX(${tr.x * width}px)` : undefined, background: theme.palette.background }}>
        {scene.layout === "split_screen" && <AbsoluteFill style={{ background: theme.palette.accent }} />}
        {ordered.map((layer) => (
          <Sequence key={layer.id} from={layer.startFrame} durationInFrames={layer.durationFrames} layout="none">
            <LayerView layer={layer} scene={scene} assetUrls={assetUrls} />
          </Sequence>
        ))}
        <EffectOverlays effects={scene.effects} frame={frame} width={width} height={height} />
        {scene.illustrative && <IllustrativeBadge />}
      </AbsoluteFill>
      {tr.overlay && <AbsoluteFill style={{ background: tr.overlay.color, opacity: tr.overlay.opacity }} />}
    </AbsoluteFill>
  );
}

function rank(l: Layer): number {
  return l.type === "image" || l.type === "video" ? (l.slot === "background" ? 0 : 1) : l.type === "graphic" ? 2 : 3;
}

function IllustrativeBadge() {
  const { height } = useVideoConfig();
  const theme = useTheme();
  const k = height / 1080;
  return (
    <div style={{ position: "absolute", top: 28 * k, right: 32 * k, padding: `${6 * k}px ${14 * k}px`, background: "rgba(0,0,0,0.55)", color: "#fff", fontFamily: theme.typography.bodyFont, fontSize: 20 * k, letterSpacing: "0.08em", textTransform: "uppercase", borderRadius: 4 * k }}>
      Illustrative image
    </div>
  );
}

function Captions({ manifest }: { manifest: Manifest }) {
  const frame = useCurrentFrame();
  const { height } = useVideoConfig();
  const theme = useTheme();
  if (!theme.captions.enabled) return null;
  const cue = manifest.captions.find((c) => frame >= c.startFrame && frame < c.endFrame);
  if (!cue) return null;
  const k = height / 1080;
  return (
    <AbsoluteFill style={{ justifyContent: theme.captions.position === "top" ? "flex-start" : "flex-end", alignItems: "center", padding: `${theme.safeMarginPct * 1.2 * k * 10}px ${theme.safeMarginPct * k * 10}px` }}>
      <div style={{ fontFamily: theme.typography.bodyFont, fontSize: theme.captions.fontSize * k, fontWeight: 600, color: "#fff", background: theme.captions.background ? "rgba(0,0,0,0.6)" : "transparent", textShadow: theme.captions.background ? "none" : "0 2px 8px rgba(0,0,0,0.9)", padding: `${6 * k}px ${16 * k}px`, borderRadius: 6 * k, textAlign: "center", maxWidth: "80%" }}>{cue.text}</div>
    </AbsoluteFill>
  );
}

/**
 * The single composition used for both the browser preview (Remotion Player)
 * and the final render. Each scene stays mounted for the length of the next
 * scene's transition so transitions overlap visuals without moving any cut
 * relative to the narration.
 */
export const VideoComposition: React.FC<VideoProps> = ({ manifest, assetUrls, sceneId }) => {
  const scenes = sceneId ? manifest.scenes.filter((s) => s.id === sceneId).map((s) => ({ ...s, startFrame: 0 })) : manifest.scenes;
  return (
    <ThemeProvider theme={manifest.theme}>
      <AbsoluteFill style={{ background: manifest.theme.palette.background }}>
        {scenes.map((scene, i) => {
          const next = scenes[i + 1];
          const overlap = next && next.transition.type !== "hard_cut" ? next.transition.durationFrames : 0;
          return (
            <Sequence key={scene.id} from={scene.startFrame} durationInFrames={scene.durationFrames + overlap} name={scene.id}>
              <SceneView scene={scene} assetUrls={assetUrls} />
            </Sequence>
          );
        })}
        {!sceneId &&
          manifest.tracks.map((t) => {
            const src = assetUrls[t.assetId];
            if (!src) return null;
            const dur = t.durationFrames ?? manifest.durationFrames - t.startFrame;
            return (
              <Sequence key={t.id} from={t.startFrame} durationInFrames={Math.max(1, dur)} layout="none">
                <Audio
                  src={src}
                  startFrom={t.trimStartFrames}
                  volume={(f: number) => {
                    const fin = t.fadeInFrames > 0 ? Math.min(1, f / t.fadeInFrames) : 1;
                    const fout = t.fadeOutFrames > 0 ? Math.min(1, (dur - f) / t.fadeOutFrames) : 1;
                    return Math.max(0, t.volume * fin * fout);
                  }}
                />
              </Sequence>
            );
          })}
        {!sceneId && <Captions manifest={manifest} />}
      </AbsoluteFill>
    </ThemeProvider>
  );
};

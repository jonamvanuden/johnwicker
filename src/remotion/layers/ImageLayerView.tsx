import React from "react";
import { AbsoluteFill, Img, OffthreadVideo, useCurrentFrame, useVideoConfig } from "remotion";
import { getEffect } from "../../lib/effects/registry";
import { cameraTransform, composeTransforms, gradeFilter, hashRandom, transformCss } from "../../lib/effects/math";
import type { EffectRef, ImageLayer, VideoLayer } from "../../lib/manifest/schema";
import type { Rect } from "../layout";

type P = Record<string, unknown>;
const n = (p: P, k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);

/** Image-effect overlays (vignette, grain, spotlight…). Shared with scene-level effects. */
export function EffectOverlays({ effects, frame, width, height }: { effects: EffectRef[]; frame: number; width: number; height: number }) {
  return (
    <>
      {effects.map((e, i) => {
        const p = e.parameters as P;
        switch (e.type) {
          case "vignette":
            return <AbsoluteFill key={i} style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(0,0,0,${n(p, "strength", 0.5)}) 100%)`, pointerEvents: "none" }} />;
          case "film_grain": {
            // Frame-seeded SVG turbulence: deterministic per frame.
            const seed = Math.floor(hashRandom(frame, 17) * 1000);
            return (
              <AbsoluteFill key={i} style={{ opacity: n(p, "amount", 0.12), mixBlendMode: "overlay", pointerEvents: "none" }}>
                <svg width={width} height={height}>
                  <filter id={`grain-${i}-${seed}`}>
                    <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves={2} seed={seed} stitchTiles="stitch" />
                    <feColorMatrix type="saturate" values="0" />
                  </filter>
                  <rect width="100%" height="100%" filter={`url(#grain-${i}-${seed})`} />
                </svg>
              </AbsoluteFill>
            );
          }
          case "spotlight":
            return <AbsoluteFill key={i} style={{ background: `radial-gradient(circle at ${n(p, "x", 0.5) * 100}% ${n(p, "y", 0.5) * 100}%, rgba(0,0,0,0) ${n(p, "radius", 0.35) * 100}%, rgba(0,0,0,${n(p, "darkness", 0.6)}) ${n(p, "radius", 0.35) * 100 + 25}%)`, pointerEvents: "none" }} />;
          case "gradient_overlay": {
            const dir = typeof p.direction === "string" ? p.direction : "bottom";
            const to = { bottom: "to top", top: "to bottom", left: "to right", right: "to left" }[dir] ?? "to top";
            return <AbsoluteFill key={i} style={{ background: `linear-gradient(${to}, rgba(0,0,0,${n(p, "opacity", 0.7)}) 0%, rgba(0,0,0,0) 60%)`, pointerEvents: "none" }} />;
          }
          case "scanlines":
            return <AbsoluteFill key={i} style={{ backgroundImage: `repeating-linear-gradient(0deg, rgba(0,0,0,${n(p, "opacity", 0.15)}) 0px, rgba(0,0,0,${n(p, "opacity", 0.15)}) 2px, transparent 2px, transparent 4px)`, pointerEvents: "none" }} />;
          default:
            return null;
        }
      })}
    </>
  );
}

/** CSS filter for colour/blur image effects. */
export function filterFor(effects: EffectRef[], extraBlur = 0): string {
  const parts: string[] = [];
  let blur = extraBlur;
  for (const e of effects) {
    const p = e.parameters as P;
    if (e.type === "color_grade") parts.push(gradeFilter(p));
    if (e.type === "desaturation") parts.push(`saturate(${1 - n(p, "amount", 0.5)})`);
    if (e.type === "gaussian_blur") blur = Math.max(blur, n(p, "radius", 8));
  }
  if (blur > 0.05) parts.push(`blur(${blur.toFixed(2)}px)`);
  return parts.join(" ") || "none";
}

export function MediaLayerView({ layer, rect, src }: { layer: ImageLayer | VideoLayer; rect: Rect; src: string }) {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();

  const cameras = layer.effects.filter((e) => getEffect(e.type)?.category === "camera");
  const transform = composeTransforms(
    cameras.map((e) => {
      const start = e.startFrame ?? 0;
      const dur = e.durationFrames ?? layer.durationFrames;
      return cameraTransform(e.type, e.parameters as P, Math.min(frame - start, dur), dur);
    }),
  );
  const crop = layer.type === "image" ? layer.crop : undefined;
  if (crop) {
    // Centre the crop window, clamped so the image edges never show.
    const s = transform.scale * crop.scale;
    const limit = (s - 1) / 2;
    transform.scale = s;
    transform.x = Math.max(-limit, Math.min(limit, transform.x + (0.5 - crop.x) * s));
    transform.y = Math.max(-limit, Math.min(limit, transform.y + (0.5 - crop.y) * s));
  }
  // Blur can expose transparent edges; overscan slightly.
  const blurPad = transform.blur > 0 || layer.effects.some((e) => e.type === "gaussian_blur") ? 1.04 : 1;
  const style: React.CSSProperties = {
    position: "absolute",
    width: "100%",
    height: "100%",
    objectFit: "cover",
    transform: `${transformCss({ ...transform, scale: transform.scale * blurPad }, rect.width, rect.height)}`,
    transformOrigin: `${transform.originX * 100}% ${transform.originY * 100}%`,
    filter: filterFor(layer.effects, transform.blur),
  };

  return (
    <div style={{ position: "absolute", left: rect.left, top: rect.top, width: rect.width, height: rect.height, overflow: "hidden" }}>
      {layer.type === "image" ? <Img src={src} style={style} /> : <OffthreadVideo src={src} muted={layer.muted} startFrom={layer.trimStartFrames} style={style} />}
      <EffectOverlays effects={layer.effects} frame={frame} width={width} height={height} />
    </div>
  );
}

import React from "react";
import { Composition } from "remotion";
import type { Manifest } from "../lib/manifest/schema";
import { DEFAULT_THEME } from "./theme";
import { VideoComposition, type VideoProps } from "./VideoComposition";

export const COMPOSITION_ID = "StopSlopVideo";

const SAMPLE: Manifest = {
  schemaVersion: 1,
  rendererVersion: "stopslop-renderer@1.0.0",
  projectId: "sample",
  fps: 30,
  width: 1920,
  height: 1080,
  durationFrames: 150,
  styleId: "dark_documentary",
  styleVersion: 1,
  theme: DEFAULT_THEME,
  assets: {},
  tracks: [],
  captions: [],
  scenes: [
    {
      id: "scene_001",
      startFrame: 0,
      durationFrames: 150,
      layout: "fullscreen",
      transition: { type: "fade_from_black", durationFrames: 12, parameters: {} },
      effects: [],
      illustrative: false,
      layers: [{ id: "t", type: "text", content: "Something is changing.", startFrame: 20, durationFrames: 130, position: "center", animation: "word_reveal", animationParams: {}, styleToken: "headline", emphasize: ["changing"], slot: "main" }],
    },
  ],
};

export const RemotionRoot: React.FC = () => (
  <Composition
    id={COMPOSITION_ID}
    component={VideoComposition}
    defaultProps={{ manifest: SAMPLE, assetUrls: {}, sceneId: null } satisfies VideoProps}
    durationInFrames={SAMPLE.durationFrames}
    fps={30}
    width={1920}
    height={1080}
    calculateMetadata={({ props }: { props: VideoProps }) => ({
      durationInFrames: props.manifest.durationFrames,
      fps: props.manifest.fps,
      width: props.manifest.width,
      height: props.manifest.height,
    })}
  />
);

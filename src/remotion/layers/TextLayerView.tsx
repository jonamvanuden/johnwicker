import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { clamp01, ease, lerp, progress, staggeredProgress } from "../../lib/effects/math";
import type { TextLayer } from "../../lib/manifest/schema";
import { textArea } from "../layout";
import { TOKEN_SIZES, useTheme } from "../theme";

type P = Record<string, unknown>;
const n = (p: P, k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);

function isEmphasized(word: string, emphasize: string[]): boolean {
  const w = word.toLowerCase().replace(/[^\p{L}\p{N}%$]/gu, "");
  return emphasize.some((e) => e.toLowerCase().split(/\s+/).some((x) => x.replace(/[^\p{L}\p{N}%$]/gu, "") === w));
}

export function TextLayerView({ layer, layout }: { layer: TextLayer; layout: string }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const theme = useTheme();
  const k = height / 1080;
  const area = textArea(layout, width, height, theme.safeMarginPct);
  const p = layer.animationParams as P;
  const stagger = n(p, "staggerFrames", 3);
  const dur = n(p, "durationFrames", 15);
  const token = layer.animation === "chapter_title" ? "chapter" : layer.styleToken;
  const size = (TOKEN_SIZES[token] ?? 64) * k;
  const heading = ["chapter", "headline", "title", "statistic"].includes(token);
  const outFrames = Math.min(Math.round(fps * 0.3), Math.floor(layer.durationFrames / 4));
  const fadeOut = 1 - progress(frame, layer.durationFrames - outFrames, outFrames);

  const words = layer.content.split(/\s+/).filter(Boolean);
  const base: React.CSSProperties = {
    fontFamily: heading ? theme.typography.headingFont : theme.typography.bodyFont,
    fontWeight: heading ? theme.typography.headingWeight : 500,
    fontSize: size,
    lineHeight: 1.12,
    letterSpacing: `${theme.typography.letterSpacingEm}em`,
    textTransform: heading && theme.typography.uppercaseHeadings ? "uppercase" : "none",
    fontStyle: token === "quote" ? "italic" : "normal",
    color: theme.palette.text,
    textShadow: "0 2px 24px rgba(0,0,0,0.55)",
    textAlign: layer.position === "left" ? "left" : layer.position === "right" ? "right" : "center",
    maxWidth: area.width * (layer.position === "left" || layer.position === "right" ? 0.55 : 0.9),
    opacity: fadeOut,
  };

  const positioned = (children: React.ReactNode, extra: React.CSSProperties = {}) => {
    const pos: React.CSSProperties = { position: "absolute", display: "flex", left: area.left, width: area.width, top: area.top, height: area.height };
    const align: Record<TextLayer["position"], React.CSSProperties> = {
      center: { alignItems: "center", justifyContent: "center" },
      top: { alignItems: "flex-start", justifyContent: "center" },
      bottom: { alignItems: "flex-end", justifyContent: "center" },
      lower_third: { alignItems: "flex-end", justifyContent: "flex-start", paddingBottom: area.height * 0.08 },
      left: { alignItems: "center", justifyContent: "flex-start" },
      right: { alignItems: "center", justifyContent: "flex-end" },
    };
    return <div style={{ ...pos, ...align[layer.position], ...extra }}>{children}</div>;
  };

  const wordSpan = (w: string, i: number, style: React.CSSProperties) => (
    <span key={i} style={{ display: "inline-block", whiteSpace: "pre", ...style, color: isEmphasized(w, layer.emphasize) ? theme.palette.accent : style.color }}>
      {w}
      {i < words.length - 1 ? " " : ""}
    </span>
  );

  switch (layer.animation) {
    case "word_reveal":
    case "highlighted_word":
    case "kinetic_typography": {
      const ps = staggeredProgress(frame, words.length, layer.animation === "kinetic_typography" ? Math.max(2, stagger + 1) : stagger, dur);
      return positioned(
        <div style={base}>
          {words.map((w, i) => {
            const t = ps[i];
            if (layer.animation === "kinetic_typography") {
              const s = lerp(0.4, 1, ease(t, "outBack"));
              return wordSpan(w, i, { opacity: clamp01(t * 2), transform: `scale(${s}) translateY(${(1 - ease(t, "easeOut")) * 30 * k}px)` });
            }
            const style: React.CSSProperties = { opacity: ease(t, "easeOut"), transform: `translateY(${(1 - ease(t, "easeOut")) * 22 * k}px)` };
            if (layer.animation === "highlighted_word" && isEmphasized(w, layer.emphasize)) {
              const h = ease(progress(frame, i * stagger + dur, dur), "easeInOut");
              style.backgroundImage = `linear-gradient(${theme.palette.accent}, ${theme.palette.accent})`;
              style.backgroundSize = `${h * 100}% 100%`;
              style.backgroundRepeat = "no-repeat";
              style.color = theme.palette.background;
              style.padding = `0 ${8 * k}px`;
            }
            return wordSpan(w, i, style);
          })}
        </div>,
      );
    }
    case "letter_reveal": {
      const chars = [...layer.content];
      return positioned(
        <div style={base}>
          {chars.map((c, i) => (
            <span key={i} style={{ opacity: ease(progress(frame, i * Math.max(1, stagger / 2), dur), "easeOut"), whiteSpace: "pre" }}>
              {c}
            </span>
          ))}
        </div>,
      );
    }
    case "typewriter": {
      const cps = Math.max(1, Math.round(fps / 30 * 1.2));
      const visible = Math.min(layer.content.length, Math.floor(frame * cps / 2));
      const caret = Math.floor(frame / (fps / 2)) % 2 === 0;
      return positioned(
        <div style={{ ...base, fontFamily: theme.typography.bodyFont, textAlign: "left" }}>
          {layer.content.slice(0, visible)}
          <span style={{ opacity: caret ? 1 : 0, color: theme.palette.accent }}>▍</span>
        </div>,
      );
    }
    case "fade_in":
      return positioned(<div style={{ ...base, opacity: base.opacity! as number * ease(progress(frame, 0, dur), "easeOut") }}>{words.map((w, i) => wordSpan(w, i, {}))}</div>);
    case "slide_in": {
      const t = ease(progress(frame, 0, dur), "easeOut");
      return positioned(<div style={{ ...base, opacity: (base.opacity as number) * t, transform: `translateX(${(1 - t) * -80 * k}px)` }}>{words.map((w, i) => wordSpan(w, i, {}))}</div>);
    }
    case "scale_in": {
      const t = ease(progress(frame, 0, dur), "outBack");
      return positioned(<div style={{ ...base, opacity: (base.opacity as number) * clamp01(t), transform: `scale(${lerp(0.85, 1, t)})` }}>{words.map((w, i) => wordSpan(w, i, {}))}</div>);
    }
    case "dramatic_text": {
      const t = ease(progress(frame, 0, Math.max(dur, 24)), "easeOut");
      return positioned(<div style={{ ...base, opacity: (base.opacity as number) * t, transform: `scale(${lerp(1.25, 1, t)})`, filter: `blur(${(1 - t) * 10}px)`, letterSpacing: `${lerp(0.2, theme.typography.letterSpacingEm, t)}em` }}>{words.map((w, i) => wordSpan(w, i, {}))}</div>);
    }
    case "chapter_title": {
      const t = ease(progress(frame, 0, 24), "easeOut");
      const line = ease(progress(frame, 6, 24), "easeInOut");
      const num = typeof p.number === "number" ? `CHAPTER ${p.number}` : "";
      return positioned(
        <div style={{ ...base, opacity: (base.opacity as number) * t, display: "flex", flexDirection: "column", alignItems: "center", gap: 18 * k }}>
          {num && <div style={{ fontFamily: theme.typography.bodyFont, fontSize: 28 * k, letterSpacing: "0.3em", color: theme.palette.accent }}>{num}</div>}
          <div style={{ transform: `translateY(${(1 - t) * 30 * k}px)` }}>{layer.content}</div>
          <div style={{ height: 4 * k, width: `${line * 40}%`, minWidth: 0, background: theme.palette.accent }} />
        </div>,
      );
    }
    case "lower_third": {
      const t = ease(progress(frame, 0, dur), "easeOut");
      const subtitle = typeof p.subtitle === "string" ? p.subtitle : "";
      return positioned(
        <div style={{ ...base, fontSize: 46 * k, textAlign: "left", background: `${theme.palette.surface}e6`, padding: `${18 * k}px ${30 * k}px`, borderLeft: `${8 * k}px solid ${theme.palette.accent}`, transform: `translateX(${(1 - t) * -100}%)`, opacity: base.opacity, textShadow: "none" }}>
          {words.map((w, i) => wordSpan(w, i, {}))}
          {subtitle && <div style={{ fontSize: 28 * k, color: theme.palette.mutedText, fontWeight: 400, marginTop: 6 * k }}>{subtitle}</div>}
        </div>,
        { alignItems: "flex-end" },
      );
    }
    case "subtitle_emphasis":
      return positioned(<div style={{ ...base, fontSize: 44 * k, fontWeight: 600, opacity: (base.opacity as number) * ease(progress(frame, 0, 8), "easeOut") }}>{words.map((w, i) => wordSpan(w, i, {}))}</div>, { alignItems: "flex-end" });
    default:
      return positioned(<div style={base}>{layer.content}</div>);
  }
}

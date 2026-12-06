import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { counterValue, ease, formatNumber, lerp, progress } from "../../lib/effects/math";
import type { GraphicLayer } from "../../lib/manifest/schema";
import { textArea } from "../layout";
import { useTheme } from "../theme";

type P = Record<string, unknown>;
const n = (p: P, k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);
const s = (p: P, k: string, d = "") => (typeof p[k] === "string" ? (p[k] as string) : d);
type Point = { label: string; value: number };

export function GraphicLayerView({ layer, layout }: { layer: GraphicLayer; layout: string }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const theme = useTheme();
  const k = height / 1080;
  const area = textArea(layout, width, height, theme.safeMarginPct);
  const p = layer.parameters as P;
  const c = theme.palette;
  const font = theme.typography;
  const outFrames = Math.min(Math.round(fps * 0.3), Math.floor(layer.durationFrames / 4));
  const fade = 1 - progress(frame, layer.durationFrames - outFrames, outFrames);
  const wrap = (children: React.ReactNode) => (
    <div style={{ position: "absolute", left: area.left, top: area.top, width: area.width, height: area.height, display: "flex", alignItems: "center", justifyContent: "center", opacity: fade, color: c.text, fontFamily: font.bodyFont }}>{children}</div>
  );
  const title = (t: string) => (t ? <div style={{ fontFamily: font.headingFont, fontWeight: font.headingWeight, fontSize: 48 * k, marginBottom: 28 * k, textTransform: font.uppercaseHeadings ? "uppercase" : "none" }}>{t}</div> : null);

  switch (layer.graphic) {
    case "animated_counter": {
      const decimals = n(p, "decimals", 0);
      const v = counterValue(n(p, "from", 0), n(p, "to", 0), frame, Math.round(fps * 1.5), decimals);
      const appear = ease(progress(frame, 0, 12), "easeOut");
      return wrap(
        <div style={{ textAlign: "center", transform: `scale(${lerp(0.9, 1, appear)})`, opacity: appear }}>
          <div style={{ fontFamily: font.headingFont, fontWeight: font.headingWeight, fontSize: 180 * k, color: c.accent, lineHeight: 1, fontVariantNumeric: "tabular-nums", textShadow: "0 4px 40px rgba(0,0,0,0.5)" }}>
            {s(p, "prefix")}
            {formatNumber(v, decimals)}
            {s(p, "suffix")}
          </div>
          {s(p, "label") && <div style={{ fontSize: 46 * k, marginTop: 24 * k, color: c.text, maxWidth: area.width * 0.7, marginInline: "auto" }}>{s(p, "label")}</div>}
        </div>,
      );
    }
    case "line_chart_reveal":
    case "bar_chart_growth": {
      const pts = (p.points as Point[]) ?? [];
      const w = area.width * 0.8;
      const h = area.height * 0.55;
      const max = Math.max(...pts.map((x) => x.value), 0) || 1;
      const min = Math.min(...pts.map((x) => x.value), 0);
      const y = (v: number) => h - ((v - min) / (max - min || 1)) * h;
      const t = ease(progress(frame, 6, Math.round(fps * 1.6)), "easeInOut");
      const unit = s(p, "unit");
      if (layer.graphic === "line_chart_reveal") {
        const coords = pts.map((pt, i) => [(i / Math.max(1, pts.length - 1)) * w, y(pt.value)] as const);
        const path = coords.map(([x, yy], i) => `${i ? "L" : "M"}${x.toFixed(1)},${yy.toFixed(1)}`).join(" ");
        let len = 0;
        for (let i = 1; i < coords.length; i++) len += Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
        const rising = pts.length > 1 && pts[pts.length - 1].value >= pts[0].value;
        return wrap(
          <div>
            {title(s(p, "title"))}
            <svg width={w} height={h + 60 * k} style={{ overflow: "visible" }}>
              <line x1={0} y1={h} x2={w} y2={h} stroke={c.mutedText} strokeWidth={2 * k} />
              <path d={path} fill="none" stroke={rising ? c.positive : c.negative} strokeWidth={7 * k} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={len} strokeDashoffset={len * (1 - t)} />
              {coords.map(([x, yy], i) => {
                const show = progress(t * (pts.length - 1), i - 0.2, 0.2);
                return (
                  <g key={i} opacity={show}>
                    <circle cx={x} cy={yy} r={9 * k} fill={c.text} />
                    {(i === 0 || i === pts.length - 1 || pts.length <= 8) && (
                      <>
                        <text x={x} y={h + 44 * k} textAnchor="middle" fill={c.mutedText} fontSize={26 * k}>{pts[i].label}</text>
                        <text x={x} y={yy - 22 * k} textAnchor="middle" fill={c.text} fontSize={30 * k} fontWeight={700}>{formatNumber(pts[i].value, 0)}{unit}</text>
                      </>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>,
        );
      }
      const bw = (w / pts.length) * 0.62;
      return wrap(
        <div>
          {title(s(p, "title"))}
          <svg width={w} height={h + 60 * k} style={{ overflow: "visible" }}>
            <line x1={0} y1={y(0)} x2={w} y2={y(0)} stroke={c.mutedText} strokeWidth={2 * k} />
            {pts.map((pt, i) => {
              const tt = ease(progress(frame, 6 + i * 4, Math.round(fps * 0.9)), "easeOut");
              const x = (i + 0.5) * (w / pts.length) - bw / 2;
              const top = y(pt.value * tt);
              const base = y(0);
              return (
                <g key={i}>
                  <rect x={x} y={Math.min(top, base)} width={bw} height={Math.abs(base - top)} fill={pt.value >= 0 ? c.accent : c.negative} rx={4 * k} />
                  <text x={x + bw / 2} y={h + 44 * k} textAnchor="middle" fill={c.mutedText} fontSize={26 * k}>{pt.label}</text>
                  <text x={x + bw / 2} y={Math.min(top, base) - 14 * k} textAnchor="middle" fill={c.text} fontSize={30 * k} fontWeight={700} opacity={tt}>{formatNumber(pt.value * tt, 0)}{unit}</text>
                </g>
              );
            })}
          </svg>
        </div>,
      );
    }
    case "timeline_progress": {
      const events = (p.events as { label: string; date: string }[]) ?? [];
      const w = area.width * 0.85;
      const t = ease(progress(frame, 0, Math.round(fps * 0.6 + events.length * 12)), "easeInOut");
      return wrap(
        <svg width={w} height={260 * k} style={{ overflow: "visible" }}>
          <line x1={0} y1={130 * k} x2={w * t} y2={130 * k} stroke={c.accent} strokeWidth={5 * k} />
          {events.map((e, i) => {
            const x = events.length === 1 ? w / 2 : (i / (events.length - 1)) * w;
            const show = ease(progress(t * w, x - 10, 40), "easeOut");
            const above = i % 2 === 0;
            return (
              <g key={i} opacity={show}>
                <circle cx={x} cy={130 * k} r={14 * k} fill={c.text} stroke={c.accent} strokeWidth={4 * k} />
                <text x={x} y={above ? 80 * k : 200 * k} textAnchor="middle" fill={c.accent} fontSize={34 * k} fontWeight={800}>{e.date}</text>
                <text x={x} y={above ? 40 * k : 240 * k} textAnchor="middle" fill={c.text} fontSize={28 * k}>{e.label}</text>
              </g>
            );
          })}
        </svg>,
      );
    }
    case "progress_indicator": {
      const value = n(p, "value", 50);
      const t = ease(progress(frame, 4, Math.round(fps * 1.2)), "easeOut");
      return wrap(
        <div style={{ width: area.width * 0.7 }}>
          {s(p, "label") && <div style={{ fontSize: 44 * k, marginBottom: 20 * k }}>{s(p, "label")}</div>}
          <div style={{ height: 36 * k, background: c.surface, borderRadius: 18 * k, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${value * t}%`, background: c.accent }} />
          </div>
          <div style={{ fontSize: 72 * k, fontWeight: 800, color: c.accent, marginTop: 16 * k, fontFamily: font.headingFont }}>{Math.round(value * t)}%</div>
        </div>,
      );
    }
    case "animated_arrow": {
      const t = ease(progress(frame, 0, 18), "easeInOut");
      const x1 = n(p, "fromX", 0.2) * width, y1 = n(p, "fromY", 0.5) * height, x2 = n(p, "toX", 0.8) * width, y2 = n(p, "toY", 0.5) * height;
      const x = lerp(x1, x2, t), yy = lerp(y1, y2, t);
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const hs = 30 * k;
      return (
        <svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0, opacity: fade }}>
          <line x1={x1} y1={y1} x2={x} y2={yy} stroke={c.accent} strokeWidth={8 * k} strokeLinecap="round" />
          {t > 0.9 && <polygon points={`${x2},${y2} ${x2 - hs * Math.cos(ang - 0.5)},${y2 - hs * Math.sin(ang - 0.5)} ${x2 - hs * Math.cos(ang + 0.5)},${y2 - hs * Math.sin(ang + 0.5)}`} fill={c.accent} />}
        </svg>
      );
    }
    case "circle_highlight": {
      const t = ease(progress(frame, 0, 20), "easeInOut");
      const r = n(p, "radius", 0.12) * height;
      const circ = 2 * Math.PI * r;
      return (
        <svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0, opacity: fade }}>
          <ellipse cx={n(p, "x", 0.5) * width} cy={n(p, "y", 0.5) * height} rx={r * 1.25} ry={r} fill="none" stroke={c.accent} strokeWidth={8 * k} strokeDasharray={circ * 1.2} strokeDashoffset={circ * 1.2 * (1 - t)} transform={`rotate(-8 ${n(p, "x", 0.5) * width} ${n(p, "y", 0.5) * height})`} />
        </svg>
      );
    }
    case "underline_reveal": {
      const t = ease(progress(frame, 0, 15), "easeOut");
      return <div style={{ position: "absolute", left: n(p, "x", 0.2) * width, top: n(p, "y", 0.7) * height, width: n(p, "width", 0.4) * width * t, height: 8 * k, background: c.accent, opacity: fade }} />;
    }
    case "document_highlight": {
      const lines = (p.lines as string[]) ?? [];
      const hl = n(p, "highlightLine", 0);
      const appear = ease(progress(frame, 0, 14), "easeOut");
      const sweep = ease(progress(frame, 18, 20), "easeInOut");
      return wrap(
        <div style={{ background: "#f4f1ea", color: "#1b1b1b", width: area.width * 0.55, padding: `${48 * k}px ${56 * k}px`, boxShadow: "0 30px 80px rgba(0,0,0,0.6)", transform: `translateY(${(1 - appear) * 60 * k}px) rotate(-1deg)`, opacity: appear, fontFamily: "'Times New Roman', Georgia, serif" }}>
          {s(p, "title") && <div style={{ fontSize: 40 * k, fontWeight: 700, marginBottom: 24 * k }}>{s(p, "title")}</div>}
          {lines.map((l, i) => (
            <div key={i} style={{ fontSize: 28 * k, lineHeight: 1.6, backgroundImage: i === hl ? `linear-gradient(${c.accent}aa, ${c.accent}aa)` : undefined, backgroundSize: `${sweep * 100}% 100%`, backgroundRepeat: "no-repeat" }}>{l}</div>
          ))}
          <div style={{ fontSize: 18 * k, color: "#777", marginTop: 20 * k, fontFamily: font.bodyFont }}>Illustrative reconstruction</div>
        </div>,
      );
    }
    case "headline_reveal": {
      const appear = ease(progress(frame, 0, 16), "easeOut");
      return wrap(
        <div style={{ background: "#fbfaf7", color: "#111", width: area.width * 0.7, padding: `${40 * k}px ${52 * k}px`, boxShadow: "0 30px 80px rgba(0,0,0,0.6)", transform: `scale(${lerp(0.94, 1, appear)})`, opacity: appear }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontFamily: font.bodyFont, fontSize: 24 * k, color: "#555", borderBottom: "2px solid #111", paddingBottom: 12 * k, marginBottom: 22 * k }}>
            <span style={{ fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase" }}>{s(p, "source")}</span>
            <span>{s(p, "date")}</span>
          </div>
          <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: 700, fontSize: 64 * k, lineHeight: 1.1 }}>{s(p, "headline")}</div>
          <div style={{ fontSize: 18 * k, color: "#777", marginTop: 20 * k, fontFamily: font.bodyFont }}>Illustrative reconstruction</div>
        </div>,
      );
    }
    case "comparison_reveal": {
      const l = ease(progress(frame, 0, 16), "easeOut");
      const r = ease(progress(frame, 14, 16), "easeOut");
      const col = (label: string, value: string, t: number, color: string) => (
        <div style={{ flex: 1, textAlign: "center", opacity: t, transform: `translateY(${(1 - t) * 40 * k}px)` }}>
          <div style={{ fontFamily: font.headingFont, fontWeight: font.headingWeight, fontSize: 130 * k, color }}>{value}</div>
          <div style={{ fontSize: 40 * k, marginTop: 12 * k }}>{label}</div>
        </div>
      );
      return wrap(
        <div style={{ display: "flex", width: area.width * 0.85, alignItems: "center", gap: 40 * k }}>
          {col(s(p, "leftLabel"), s(p, "leftValue"), l, c.positive)}
          <div style={{ width: 3 * k, height: 260 * k, background: c.mutedText, opacity: l }} />
          {col(s(p, "rightLabel"), s(p, "rightValue"), r, c.negative)}
        </div>,
      );
    }
    default:
      return null;
  }
}

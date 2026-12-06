"use client";

import { useEffect, useState } from "react";
import type { DirectedBeat, DirectedSegment } from "@/lib/domain/agentSchemas";
import { CAMERA_EFFECTS, TEXT_ANIMATIONS, TRANSITION_TYPES, LAYOUT_TYPES } from "@/lib/effects/registry";
import { api, fmtDuration, type StoryboardScene } from "../api";

const emptyBeat = (): DirectedBeat => ({ anchorText: null, layout: "fullscreen", image: null, secondaryImage: null, crop: null, camera: { type: "slow_zoom_in", parameters: {} }, imageEffects: [], text: null, graphic: null, transition: { type: "hard_cut", durationMs: 0, parameters: {} } });

/** Right panel: selected scene properties and AI director controls. */
export function ScenePanel({ scene, onChanged, onPreview, busy }: { scene: StoryboardScene; onChanged(): void; onPreview(): void; busy: boolean }) {
  const [direction, setDirection] = useState<DirectedSegment | null>(scene.direction);
  const [prompt, setPrompt] = useState(scene.segment.promptOverride ?? "");
  const [instruction, setInstruction] = useState("");
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<string>();

  useEffect(() => {
    setDirection(scene.direction);
    setPrompt(scene.segment.promptOverride ?? "");
    setDirty(false);
    setMsg(undefined);
  }, [scene.id, scene.version, scene.direction, scene.segment.promptOverride]);

  const locked = scene.locked;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(undefined);
    try {
      await fn();
      setMsg(ok);
      onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const updateBeat = (i: number, patch: Partial<DirectedBeat>) => {
    if (!direction) return;
    setDirection({ ...direction, beats: direction.beats.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
    setDirty(true);
  };

  const zoomOf = (b: DirectedBeat) => {
    const p = b.camera?.parameters ?? {};
    const from = Number(p.from ?? 1);
    const to = Number(p.to ?? 1.12);
    return Math.round(Math.abs(to - from) * 100);
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-mono text-xs text-ink-400">{scene.segment.id} · v{scene.version}</div>
          <div className="font-medium">{scene.segment.purpose}</div>
          <div className="text-xs text-ink-300 mt-0.5">
            {scene.segment.visualKind.replace(/_/g, " ")} · {scene.segment.pacing}
            {scene.timing && ` · ${fmtDuration(scene.timing.startMs / 1000)}–${fmtDuration(scene.timing.endMs / 1000)}`}
          </div>
        </div>
        <button className={`btn ${locked ? "border-signal text-signal" : ""}`} onClick={() => run(() => api(`/api/scenes/${scene.id}`, { method: "PATCH", json: { locked: !locked, recompile: false } }), locked ? "Unlocked" : "Locked")}>
          {locked ? "🔒 Locked" : "Lock"}
        </button>
      </div>

      <blockquote className="border-l-2 border-ink-600 pl-3 text-ink-300 text-[13px] leading-6">{scene.narration}</blockquote>

      {(scene.segment.visualKind === "generated_image" || scene.segment.visualKind === "split_screen" || scene.image) && (
        <section className="grid gap-2">
          <div className="label">Image</div>
          {scene.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={scene.image.url} alt="" className="rounded-md border border-ink-700 aspect-video object-cover w-full" />
          ) : (
            <div className="aspect-video rounded-md border border-dashed border-ink-600 grid place-items-center text-xs text-ink-400">{scene.imageStatus ?? "not generated yet"}</div>
          )}
          {scene.imageError && <div className="text-xs text-bad">{scene.imageError}</div>}
          {scene.image?.illustrative && <div className="text-[11px] text-signal">Labelled “illustrative” in the video.</div>}
          <textarea className="field min-h-20 text-[13px]" placeholder={scene.segment.subject || "Describe what the image shows (no text in the image)."} value={prompt} disabled={locked} onChange={(e) => setPrompt(e.target.value)} />
          <div className="flex gap-2">
            <button className="btn" disabled={locked || busy} onClick={() => run(() => api(`/api/scenes/${scene.id}/regenerate-image`, { method: "POST", json: { prompt: prompt.trim() ? prompt.trim() : null } }), "Image regeneration queued")}>
              Regenerate image
            </button>
            {scene.image && <span className="text-[11px] text-ink-400 self-center">version {scene.image.version}</span>}
          </div>
        </section>
      )}

      {direction && (
        <section className="grid gap-3">
          <div className="label">Direction · {direction.beats.length} beat(s)</div>
          {direction.beats.map((b, i) => (
            <div key={i} className="rounded-lg border border-ink-700 p-3 grid gap-2">
              <div className="flex justify-between text-xs text-ink-300">
                <span>Beat {i + 1}{b.anchorText ? ` · at “${b.anchorText}”` : ""}</span>
                {direction.beats.length > 1 && !locked && (
                  <button className="text-ink-400 hover:text-bad" onClick={() => { setDirection({ ...direction, beats: direction.beats.filter((_, j) => j !== i) }); setDirty(true); }}>remove</button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Select label="Camera" value={b.camera?.type ?? ""} options={["", ...CAMERA_EFFECTS]} disabled={locked} onChange={(v) => updateBeat(i, { camera: v ? { type: v, parameters: v.includes("zoom") ? { from: v === "slow_zoom_out" ? 1.12 : 1, to: v === "slow_zoom_out" ? 1 : 1.12 } : {} } : null })} />
                <Select label="Transition in" value={b.transition.type} options={TRANSITION_TYPES} disabled={locked} onChange={(v) => updateBeat(i, { transition: { ...b.transition, type: v, durationMs: v === "hard_cut" ? 0 : b.transition.durationMs || 350 } })} />
                <Select label="Layout" value={b.layout} options={LAYOUT_TYPES} disabled={locked} onChange={(v) => updateBeat(i, { layout: v })} />
                {b.camera?.type?.includes("zoom") && (
                  <label className="grid gap-1">
                    <span className="label">Intensity {zoomOf(b)}%</span>
                    <input type="range" min={3} max={25} value={zoomOf(b)} disabled={locked} onChange={(e) => {
                      const d = Number(e.target.value) / 100;
                      updateBeat(i, { camera: { type: b.camera!.type, parameters: b.camera!.type === "slow_zoom_out" ? { from: 1 + d, to: 1 } : { from: 1, to: 1 + d } } });
                    }} />
                  </label>
                )}
              </div>
              <div className="grid gap-1">
                <span className="label">Text overlay</span>
                <input className="field" placeholder="(none)" value={b.text?.content ?? ""} disabled={locked} onChange={(e) => updateBeat(i, { text: e.target.value ? { ...(b.text ?? { animation: "word_reveal", position: "lower_third", styleToken: "headline", emphasize: [], anchorText: null }), content: e.target.value } : null })} />
                {b.text && (
                  <div className="grid grid-cols-2 gap-2">
                    <Select label="Animation" value={b.text.animation} options={TEXT_ANIMATIONS} disabled={locked} onChange={(v) => updateBeat(i, { text: { ...b.text!, animation: v } })} />
                    <Select label="Position" value={b.text.position} options={["center", "top", "bottom", "lower_third", "left", "right"]} disabled={locked} onChange={(v) => updateBeat(i, { text: { ...b.text!, position: v as NonNullable<DirectedBeat["text"]>["position"] } })} />
                  </div>
                )}
              </div>
              {b.graphic && <div className="text-xs text-sky-300">Graphic: {b.graphic.type}</div>}
            </div>
          ))}
          {!locked && direction.beats.length < 6 && (
            <button className="btn justify-center" onClick={() => { setDirection({ ...direction, beats: [...direction.beats, { ...emptyBeat(), image: direction.beats[0]?.image ?? null, anchorText: scene.narration.split(/\s+/).slice(-6, -3).join(" ") }] }); setDirty(true); }}>+ Add beat</button>
          )}
          <div className="flex gap-2">
            <button className="btn btn-primary" disabled={!dirty || locked} onClick={() => run(() => api(`/api/scenes/${scene.id}`, { method: "PATCH", json: { direction: { beats: direction.beats, sound: direction.sound, rationale: "edited in studio" } } }), "Saved; timeline is being rebuilt")}>Save changes</button>
            <button className="btn" onClick={onPreview}>Preview scene</button>
          </div>
        </section>
      )}

      <section className="grid gap-2">
        <div className="label">Ask the AI director</div>
        <textarea className="field min-h-16 text-[13px]" placeholder="e.g. “Make this more dramatic and show the number on screen”" value={instruction} disabled={locked} onChange={(e) => setInstruction(e.target.value)} />
        <button className="btn" disabled={locked || busy || instruction.trim().length < 3} onClick={() => run(async () => { await api(`/api/scenes/${scene.id}/redirect`, { method: "POST", json: { instruction } }); setInstruction(""); }, "Redirection queued")}>
          Redirect scene
        </button>
        {direction?.rationale && <div className="text-[11px] text-ink-400">Director: {direction.rationale}</div>}
      </section>

      {msg && <div className="text-xs text-ink-300">{msg}</div>}
    </div>
  );
}

function Select({ label, value, options, onChange, disabled }: { label: string; value: string; options: string[]; onChange(v: string): void; disabled?: boolean }) {
  return (
    <label className="grid gap-1">
      <span className="label">{label}</span>
      <select className="field py-1.5" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o} value={o}>{o ? o.replace(/_/g, " ") : "none"}</option>)}
      </select>
    </label>
  );
}

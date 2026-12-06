"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, fmtDuration, fmtUsd, useApi, type ProjectSummary, type StyleSummary } from "@/components/api";
import type { ProductionEstimate } from "@/lib/costs/estimate";

interface ProvidersInfo {
  image: { defaultModel: string; models: { id: string; label: string; license: string; estimatedCostPerImageUsd: number; capabilities: { referenceImages: boolean } }[] };
  speech: { provider: string; voices: { id: string; label: string; language: string; description?: string }[] };
  llm: { provider: string; model: string };
  credentials: { deepinfra: boolean };
  limits: { maxScriptChars: number };
}

const LANGUAGES = [
  ["en", "English"],
  ["de", "German"],
  ["nl", "Dutch"],
  ["fr", "French"],
  ["es", "Spanish"],
  ["it", "Italian"],
  ["pt", "Portuguese"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["zh", "Chinese"],
] as const;

export default function NewProject() {
  const router = useRouter();
  const { data: styles } = useApi<{ styles: StyleSummary[] }>("/api/styles");
  const { data: providers } = useApi<ProvidersInfo>("/api/providers");
  const [title, setTitle] = useState("");
  const [script, setScript] = useState("");
  const [language, setLanguage] = useState("en");
  const [styleId, setStyleId] = useState("dark_documentary");
  const [voice, setVoice] = useState<string>("");
  const [imageModel, setImageModel] = useState<string>("");
  const [density, setDensity] = useState<"light" | "standard" | "dense">("standard");
  const [budget, setBudget] = useState(3);
  const [mode, setMode] = useState<"automatic" | "studio">("automatic");
  const [estimate, setEstimate] = useState<ProductionEstimate>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [previewing, setPreviewing] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);

  const style = styles?.styles.find((s) => s.id === styleId);
  useEffect(() => {
    if (style && !voice) setVoice(style.definition.narrator.voice);
  }, [style, voice]);
  useEffect(() => {
    if (providers && !imageModel) setImageModel(providers.image.defaultModel);
  }, [providers, imageModel]);

  const words = useMemo(() => script.replace(/\[pause[^\]]*\]/gi, " ").split(/\s+/).filter(Boolean).length, [script]);

  useEffect(() => {
    if (words < 5) {
      setEstimate(undefined);
      return;
    }
    const t = setTimeout(() => {
      api<{ estimate: ProductionEstimate }>("/api/estimate", { method: "POST", json: { script, visualDensity: density, imageModel: imageModel || undefined } })
        .then((r) => setEstimate(r.estimate))
        .catch(() => undefined);
    }, 400);
    return () => clearTimeout(t);
  }, [script, density, imageModel, words]);

  const overBudget = estimate ? estimate.totalUsd > budget : false;

  const submit = async (start: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      const { project } = await api<{ project: ProjectSummary }>("/api/projects", { method: "POST", json: { title, script, language, styleId, voice, imageModel, visualDensity: density, budgetUsd: budget, mode } });
      if (start) await api(`/api/projects/${project.id}/generate`, { method: "POST", json: {} });
      router.push(`/projects/${project.id}${start ? "?monitor=1" : ""}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="max-w-7xl mx-auto px-6 py-8 grid lg:grid-cols-[1fr_360px] gap-6">
      <section className="flex flex-col gap-4 min-w-0">
        <input className="field text-xl font-semibold py-3" placeholder="Video title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        <div className="panel flex flex-col">
          <div className="flex items-center justify-between px-4 py-2 border-b border-ink-700">
            <span className="label">Narration script</span>
            <span className="text-xs text-ink-300 font-mono">
              {words.toLocaleString()} words · ~{fmtDuration((words / 150) * 60)} narrated · {script.length.toLocaleString()}/{providers?.limits.maxScriptChars.toLocaleString() ?? "…"} chars
            </span>
          </div>
          <textarea
            className="w-full min-h-[62vh] bg-transparent p-4 text-[15px] leading-7 outline-none resize-y font-[450]"
            placeholder={"Paste your narration script.\n\nParagraphs become narration sections. Insert [pause] or [pause 1.5s] for deliberate pauses.\nThe script is narrated exactly as written; it is never rewritten without your permission."}
            value={script}
            onChange={(e) => setScript(e.target.value)}
          />
        </div>
        <p className="text-xs text-ink-400">A 12-minute video is roughly 1,600–1,800 words. Generated images of real events are labelled “illustrative” in the video.</p>
      </section>

      <aside className="flex flex-col gap-4">
        <div className="panel p-4 flex flex-col gap-3">
          <div className="label">Visual style</div>
          <div className="grid gap-2">
            {styles?.styles.map((s) => (
              <button key={s.id} onClick={() => { setStyleId(s.id); setVoice(s.definition.narrator.voice); }} className={`text-left rounded-lg border p-3 transition ${s.id === styleId ? "border-signal bg-signal/5" : "border-ink-700 hover:border-ink-600"}`}>
                <div className="flex items-center gap-2">
                  <span className="flex gap-0.5">
                    {[s.definition.palette.background, s.definition.palette.accent, s.definition.palette.positive, s.definition.palette.negative].map((c, i) => (
                      <span key={i} className="w-3 h-3 rounded-sm border border-white/10" style={{ background: c }} />
                    ))}
                  </span>
                  <span className="text-sm font-medium">{s.name}</span>
                </div>
                <div className="text-xs text-ink-400 mt-1 line-clamp-2">{s.definition.description}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="panel p-4 grid gap-3">
          <label className="grid gap-1">
            <span className="label">Language</span>
            <select className="field" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {LANGUAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="label">Narrator</span>
            <div className="flex gap-2">
              <select className="field" value={voice} onChange={(e) => setVoice(e.target.value)}>
                {providers?.speech.voices.map((v) => <option key={v.id} value={v.id}>{v.label} — {v.description}</option>)}
              </select>
              <button type="button" className="btn shrink-0" disabled={previewing} title="Play a short narrator sample" onClick={async () => {
                setPreviewing(true);
                try {
                  const res = await fetch("/api/voices/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voice, language, speed: style?.definition.narrator.speed ?? 1 }) });
                  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Preview failed");
                  const url = URL.createObjectURL(await res.blob());
                  if (audioRef.current) {
                    audioRef.current.src = url;
                    await audioRef.current.play();
                  }
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setPreviewing(false);
                }
              }}>{previewing ? "…" : "▶"}</button>
            </div>
            <audio ref={audioRef} hidden />
          </label>
          <label className="grid gap-1">
            <span className="label">Image model</span>
            <select className="field" value={imageModel} onChange={(e) => setImageModel(e.target.value)}>
              {providers?.image.models.map((m) => <option key={m.id} value={m.id}>{m.label} · ~{fmtUsd(m.estimatedCostPerImageUsd, 4)}/img</option>)}
            </select>
            <span className="text-[11px] text-ink-400">{providers?.image.models.find((m) => m.id === imageModel)?.license}</span>
          </label>
          <div className="grid gap-1">
            <span className="label">Visual density</span>
            <div className="grid grid-cols-3 gap-1">
              {(["light", "standard", "dense"] as const).map((d) => (
                <button key={d} className={`btn justify-center ${density === d ? "border-signal text-signal" : ""}`} onClick={() => setDensity(d)}>{d}</button>
              ))}
            </div>
          </div>
          <label className="grid gap-1">
            <span className="label">Maximum budget (USD)</span>
            <input className="field font-mono" type="number" min={0} step={0.5} value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
          </label>
          <div className="grid gap-1">
            <span className="label">Production mode</span>
            <div className="grid grid-cols-2 gap-1">
              <button className={`btn justify-center ${mode === "automatic" ? "border-signal text-signal" : ""}`} onClick={() => setMode("automatic")}>Automatic</button>
              <button className={`btn justify-center ${mode === "studio" ? "border-signal text-signal" : ""}`} onClick={() => setMode("studio")}>Studio</button>
            </div>
            <span className="text-[11px] text-ink-400">{mode === "automatic" ? "Runs the whole pipeline and renders, within budget." : "Stops for your approval of the storyboard and the images."}</span>
          </div>
        </div>

        <div className="panel p-4 grid gap-2 text-sm">
          <div className="label">Estimated cost</div>
          {estimate ? (
            <>
              <Row k={`LLM direction (${Math.round((estimate.llm.inputTokens + estimate.llm.outputTokens) / 1000)}k tokens)`} v={fmtUsd(estimate.llm.usd, 3)} />
              <Row k={`${estimate.images} images`} v={fmtUsd(estimate.imagesUsd, 3)} />
              <Row k="Narration" v={fmtUsd(estimate.narrationUsd, 3)} />
              <Row k="Speech alignment" v={fmtUsd(estimate.alignmentUsd, 4)} />
              <div className="border-t border-ink-700 pt-2 flex justify-between font-medium">
                <span>Total</span>
                <span className={overBudget ? "text-bad" : "text-ok"}>{fmtUsd(estimate.totalUsd, 3)}</span>
              </div>
              <div className="text-[11px] text-ink-400">~{estimate.beats} visual beats over {fmtDuration(estimate.narrationMinutes * 60)}. Estimates; actual provider charges are tracked in the ledger.</div>
              {!providers?.credentials.deepinfra && <div className="text-[11px] text-signal">No DEEPINFRA_API_KEY configured: offline mock providers will be used (free placeholders).</div>}
            </>
          ) : (
            <div className="text-xs text-ink-400">Paste a script to see the estimate.</div>
          )}
        </div>

        {error && <div className="text-sm text-bad">{error}</div>}
        <div className="flex gap-2">
          <button className="btn flex-1 justify-center" disabled={busy || !title || words < 5} onClick={() => submit(false)}>Save draft</button>
          <button className="btn btn-primary flex-1 justify-center" disabled={busy || !title || words < 5 || overBudget} onClick={() => submit(true)}>Generate video</button>
        </div>
        {overBudget && <div className="text-xs text-bad -mt-2">The estimate exceeds your budget. Raise the budget or lower the visual density.</div>}
      </aside>
    </main>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between text-ink-300">
      <span>{k}</span>
      <span className="font-mono text-ink-100">{v}</span>
    </div>
  );
}

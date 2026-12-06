"use client";

import { useEffect, useState } from "react";
import { api, useApi, type StyleSummary } from "@/components/api";

/** Style profiles: create, duplicate, edit (versioned), export and import. */
export default function StylesPage() {
  const { data, reload } = useApi<{ styles: StyleSummary[] }>("/api/styles");
  const [selectedId, setSelectedId] = useState<string>();
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const styles = data?.styles ?? [];
  const selected = styles.find((s) => s.id === selectedId) ?? styles[0];

  useEffect(() => {
    if (selected) setText(JSON.stringify(selected.definition, null, 2));
  }, [selected?.id, selected?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<{ style?: StyleSummary } | unknown>, ok: string) => {
    setMsg(undefined);
    try {
      const r = (await fn()) as { style?: StyleSummary };
      if (r?.style) setSelectedId(r.style.id);
      setMsg({ ok: true, text: ok });
      await reload();
    } catch (e) {
      const details = (e as { details?: { path: string; message: string }[] }).details;
      setMsg({ ok: false, text: `${(e as Error).message}${details ? ": " + details.map((d) => `${d.path} ${d.message}`).join("; ") : ""}` });
    }
  };

  const parse = () => {
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("The definition is not valid JSON");
    }
  };

  return (
    <main className="max-w-7xl mx-auto px-6 py-8 grid lg:grid-cols-[300px_1fr] gap-6">
      <aside className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Styles</h1>
        <div className="panel p-2 grid gap-1">
          {styles.map((s) => (
            <button key={s.id} onClick={() => setSelectedId(s.id)} className={`text-left rounded-md px-3 py-2 border ${s.id === selected?.id ? "border-signal bg-signal/5" : "border-transparent hover:bg-ink-800"}`}>
              <div className="flex items-center gap-2">
                <span className="flex gap-0.5">
                  {[s.definition.palette.background, s.definition.palette.accent, s.definition.palette.text].map((c, i) => <span key={i} className="w-3 h-3 rounded-sm border border-white/10" style={{ background: c }} />)}
                </span>
                <span className="text-sm">{s.name}</span>
              </div>
              <div className="text-[11px] text-ink-400 mt-0.5">{s.builtin ? "built-in" : "custom"} · v{s.version}</div>
            </button>
          ))}
        </div>
        <label className="btn justify-center cursor-pointer">
          Import style…
          <input type="file" accept="application/json,.json" hidden onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const parsed = JSON.parse(await f.text());
            await run(() => api("/api/styles", { method: "POST", json: { definition: parsed.definition ?? parsed } }), "Style imported");
            e.target.value = "";
          }} />
        </label>
      </aside>

      {selected && (
        <section className="flex flex-col gap-3 min-w-0">
          <div className="flex items-center gap-2">
            <div>
              <div className="text-lg font-medium">{selected.name}</div>
              <div className="text-xs text-ink-400">{selected.definition.description}</div>
            </div>
            <div className="ml-auto flex gap-2">
              <button className="btn" onClick={() => run(() => api("/api/styles", { method: "POST", json: { duplicateOf: selected.id } }), "Duplicated")}>Duplicate</button>
              <a className="btn" href={`/api/styles/${selected.id}?download=1`}>Export</a>
              <button className="btn btn-primary" onClick={() => run(() => api(`/api/styles/${selected.id}`, { method: "PATCH", json: parse() }), "Saved as a new version; existing projects keep their version")}>Save version</button>
            </div>
          </div>
          {msg && <div className={`text-sm ${msg.ok ? "text-ok" : "text-bad"}`}>{msg.text}</div>}
          <div className="panel">
            <div className="px-4 py-2 border-b border-ink-700 flex justify-between text-xs">
              <span className="label">Definition (JSON)</span>
              <span className="text-ink-400">Palette, typography, image prompt prefix, grading, effects, limits, narrator, pacing</span>
            </div>
            <textarea className="w-full min-h-[70vh] bg-transparent p-4 font-mono text-[12.5px] leading-5 outline-none" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <p className="text-xs text-ink-400">Reference images: upload them to a project (kind “reference”) and list their asset ids in <code>referenceAssetIds</code>. They are used by image models that support reference-based generation.</p>
        </section>
      )}
    </main>
  );
}

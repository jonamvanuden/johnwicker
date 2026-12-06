"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, fmtDate, fmtDuration, fmtUsd, useApi, type ProjectSummary } from "@/components/api";
import { ProgressBar, StatusBadge } from "@/components/StatusBadge";
import { RESUMABLE } from "@/lib/domain/states";

export default function Dashboard() {
  const router = useRouter();
  const { data, reload, error } = useApi<{ projects: ProjectSummary[] }>("/api/projects");
  const projects = data?.projects ?? [];

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      alert((e as Error).message);
    }
    void reload();
  };

  return (
    <main className="max-w-7xl mx-auto px-6 py-8">
      <div className="flex items-end justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="text-sm text-ink-300 mt-1">Faceless long-form videos, directed from your script.</p>
        </div>
        <button className="btn" onClick={() => reload()}>Refresh</button>
      </div>

      {error && <div className="panel p-4 text-bad text-sm mb-4">{error.message}</div>}

      {data && projects.length === 0 && (
        <div className="panel p-12 text-center">
          <p className="text-ink-300 mb-4">No projects yet.</p>
          <Link href="/projects/new" className="btn btn-primary">Create your first video</Link>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.map((p) => (
          <div key={p.id} className="panel overflow-hidden flex flex-col">
            <Link href={`/projects/${p.id}`} className="relative aspect-video bg-ink-850 block group">
              {p.thumbnailUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.thumbnailUrl} alt="" className="w-full h-full object-cover opacity-90 group-hover:opacity-100 transition" />
              ) : (
                <div className="absolute inset-0 grid place-items-center text-ink-400 text-xs">No thumbnail yet</div>
              )}
              <div className="absolute top-2 left-2"><StatusBadge status={p.status} /></div>
              <div className="absolute bottom-2 right-2 text-[11px] bg-black/70 rounded px-1.5 py-0.5 font-mono">
                {p.durationIsEstimate ? "~" : ""}{fmtDuration(p.durationSeconds)}
              </div>
            </Link>
            <div className="p-4 flex-1 flex flex-col gap-3">
              <div>
                <Link href={`/projects/${p.id}`} className="font-medium hover:text-signal line-clamp-1">{p.title}</Link>
                <div className="text-xs text-ink-400 mt-0.5">{p.wordCount.toLocaleString()} words · {p.styleId.replace(/_/g, " ")} · {p.mode}</div>
              </div>
              <div>
                <div className="flex justify-between text-[11px] text-ink-300 mb-1">
                  <span>{p.progress.currentLabel}</span>
                  <span>{p.progress.completedStages}/{p.progress.totalStages} stages</span>
                </div>
                <ProgressBar value={p.progress.fraction} />
              </div>
              <div className="grid grid-cols-3 text-xs gap-2">
                <div><div className="label">Estimate</div>{fmtUsd(p.costs.estimatedUsd)}</div>
                <div><div className="label">Actual</div>{fmtUsd(p.costs.actualUsd)}</div>
                <div><div className="label">Budget</div>{fmtUsd(p.costs.budgetUsd)}</div>
              </div>
              <div className="text-[11px] text-ink-400">Modified {fmtDate(p.updatedAt)}</div>
              <div className="flex flex-wrap gap-2 mt-auto pt-2 border-t border-ink-700">
                <Link href={`/projects/${p.id}`} className="btn">Open</Link>
                {RESUMABLE.includes(p.status) && p.status !== "AWAITING_APPROVAL" && (
                  <button className="btn" onClick={() => act(() => api(`/api/projects/${p.id}/resume`, { method: "POST", json: {} }))}>Resume</button>
                )}
                {p.status === "COMPLETED" && <a className="btn" href={`/api/projects/${p.id}/export?format=zip`}>Export</a>}
                <button className="btn" onClick={() => act(async () => { const r = await api<{ project: ProjectSummary }>(`/api/projects/${p.id}/duplicate`, { method: "POST" }); router.push(`/projects/${r.project.id}`); })}>Duplicate</button>
                <button className="btn btn-danger ml-auto" onClick={() => confirm(`Delete "${p.title}"?`) && act(() => api(`/api/projects/${p.id}`, { method: "DELETE" }))}>Delete</button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}

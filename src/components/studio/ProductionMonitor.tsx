"use client";

import { useMemo } from "react";
import { PIPELINE_STAGES, STAGE_LABELS } from "@/lib/domain/states";
import type { ProjectEvent } from "@/lib/repo/events";
import type { CostSummary } from "@/lib/costs/ledger";
import { fmtUsd, type ProjectSummary } from "../api";
import { ProgressBar } from "../StatusBadge";

/**
 * Live production monitor. Everything shown here comes from persisted
 * pipeline events and the usage ledger; there are no simulated indicators.
 */
export function ProductionMonitor({ project, costs, events, checkpoints, connected }: { project?: ProjectSummary; costs?: CostSummary; events: ProjectEvent[]; checkpoints: string[]; connected: boolean }) {
  const latestProgress = useMemo(() => {
    const byType = new Map<string, ProjectEvent>();
    for (const e of events) if (e.type.startsWith("progress.")) byType.set(e.type, e);
    return byType;
  }, [events]);
  const errors = events.filter((e) => e.type.startsWith("error") || e.type === "budget.exceeded");
  const warnings = events.filter((e) => e.type === "warning" || e.type === "timeline.warnings" || e.type === "alignment.deviations");
  const imagesDone = events.filter((e) => e.type === "progress.image").length;
  const current = project?.progress.currentStage;
  const done = new Set(checkpoints);
  const active = project && PIPELINE_STAGES.includes(project.status as never);

  return (
    <div className="grid gap-4 lg:grid-cols-[300px_1fr] h-full min-h-0">
      <div className="flex flex-col gap-4 min-h-0">
        <div className="panel p-4">
          <div className="flex items-center justify-between mb-3">
            <span className="label">Pipeline</span>
            <span className={`text-[11px] ${connected ? "text-ok" : "text-ink-400"}`}>{connected ? "● live" : "○ reconnecting"}</span>
          </div>
          <ol className="grid gap-1.5">
            {PIPELINE_STAGES.map((s) => {
              const isCurrent = s === current && active;
              const isDone = done.has(s);
              const progressEv = isCurrent ? [...latestProgress.values()].at(-1) : undefined;
              const frac = progressEv && typeof progressEv.data.done === "number" && typeof progressEv.data.total === "number" && progressEv.data.total ? (progressEv.data.done as number) / (progressEv.data.total as number) : undefined;
              return (
                <li key={s} className={`rounded-md px-2.5 py-2 text-sm border ${isCurrent ? "border-signal/50 bg-signal/5" : "border-transparent"}`}>
                  <div className="flex items-center gap-2">
                    <span className={`w-4 text-center ${isDone ? "text-ok" : isCurrent ? "text-signal" : "text-ink-400"}`}>{isDone ? "✓" : isCurrent ? "●" : "○"}</span>
                    <span className={isDone || isCurrent ? "text-ink-100" : "text-ink-400"}>{STAGE_LABELS[s]}</span>
                  </div>
                  {isCurrent && progressEv && (
                    <div className="pl-6 mt-1.5">
                      <div className="text-[11px] text-ink-300 mb-1">{progressEv.message}</div>
                      {frac !== undefined && <ProgressBar value={frac} />}
                    </div>
                  )}
                </li>
              );
            })}
            <li className="rounded-md px-2.5 py-2 text-sm flex items-center gap-2">
              <span className={`w-4 text-center ${project?.status === "COMPLETED" ? "text-ok" : project?.status === "RENDERING" ? "text-signal" : "text-ink-400"}`}>{project?.status === "COMPLETED" ? "✓" : project?.status === "RENDERING" ? "●" : "○"}</span>
              <span className={project?.status === "RENDERING" || project?.status === "COMPLETED" ? "" : "text-ink-400"}>Rendering</span>
              {project?.status === "RENDERING" && latestProgress.get("progress.render") && <span className="text-[11px] text-ink-300 ml-auto">{latestProgress.get("progress.render")!.message}</span>}
            </li>
          </ol>
        </div>

        <div className="panel p-4 grid grid-cols-2 gap-3 text-sm">
          <Stat k="Completed" v={`${project?.progress.completedStages ?? 0} / ${project?.progress.totalStages ?? 7} stages`} />
          <Stat k="Remaining" v={`${(project?.progress.totalStages ?? 7) - (project?.progress.completedStages ?? 0)} stages`} />
          <Stat k="API calls" v={String(costs?.calls ?? 0)} />
          <Stat k="Tokens" v={`${(((costs?.inputTokens ?? 0) + (costs?.outputTokens ?? 0)) / 1000).toFixed(1)}k`} />
          <Stat k="Images (this session)" v={String(imagesDone)} />
          <Stat k="Errors / warnings" v={`${errors.length} / ${warnings.length}`} tone={errors.length ? "bad" : undefined} />
          <Stat k="Estimated" v={fmtUsd(project?.costs.estimatedUsd, 3)} />
          <Stat k="Spent (confirmed)" v={`${fmtUsd(costs ? costs.confirmedUsd + costs.unconfirmedUsd : 0, 3)} (${fmtUsd(costs?.confirmedUsd, 3)})`} />
          <Stat k="Reserved" v={fmtUsd(costs?.reservedUsd, 3)} />
          <Stat k="Budget" v={fmtUsd(costs?.budgetUsd)} />
          {costs && costs.unknownCount > 0 && <div className="col-span-2 text-xs text-bad">{costs.unknownCount} request(s) with unknown billing outcome — see Costs.</div>}
        </div>
      </div>

      <div className="panel flex flex-col min-h-0">
        <div className="px-4 py-2 border-b border-ink-700 label">Event log</div>
        <div className="flex-1 overflow-auto font-mono text-[12px] leading-5 p-3">
          {events.length === 0 && <div className="text-ink-400">Waiting for events…</div>}
          {[...events].reverse().map((e) => (
            <div key={e.id} className={`flex gap-3 ${e.type.startsWith("error") || e.type === "budget.exceeded" ? "text-bad" : e.type === "warning" ? "text-signal" : e.type.startsWith("stage.complete") ? "text-ok" : "text-ink-300"}`}>
              <span className="text-ink-400 shrink-0">{new Date(e.createdAt).toLocaleTimeString()}</span>
              <span className="shrink-0 w-36 truncate text-ink-400">{e.type}</span>
              <span className="text-ink-100/90 break-words min-w-0">{e.message}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: "bad" }) {
  return (
    <div>
      <div className="label">{k}</div>
      <div className={`font-mono text-[13px] ${tone === "bad" ? "text-bad" : ""}`}>{v}</div>
    </div>
  );
}

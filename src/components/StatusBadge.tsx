import type { ProjectStatus } from "@/lib/domain/states";

const TONE: Partial<Record<ProjectStatus, string>> = {
  COMPLETED: "bg-ok/15 text-ok border-ok/30",
  PREVIEW_READY: "bg-sky-400/15 text-sky-300 border-sky-400/30",
  FAILED: "bg-bad/15 text-bad border-bad/30",
  BUDGET_EXCEEDED: "bg-bad/15 text-bad border-bad/30",
  CANCELLED: "bg-ink-700 text-ink-300 border-ink-600",
  PAUSED: "bg-ink-700 text-ink-100 border-ink-600",
  AWAITING_APPROVAL: "bg-signal/15 text-signal border-signal/30",
  CREATED: "bg-ink-700 text-ink-300 border-ink-600",
};

export function StatusBadge({ status }: { status: ProjectStatus }) {
  const tone = TONE[status] ?? "bg-signal/10 text-signal border-signal/30";
  const active = !TONE[status] || status === "RENDERING";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-wide ${tone}`}>
      {active && <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />}
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function ProgressBar({ value, className = "" }: { value: number; className?: string }) {
  return (
    <div className={`h-1.5 rounded-full bg-ink-700 overflow-hidden ${className}`}>
      <div className="h-full bg-signal transition-[width] duration-500" style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
    </div>
  );
}

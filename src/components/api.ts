"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CostSummary } from "@/lib/costs/ledger";
import type { DirectedSegment, ScriptAnalysis, StoryboardSegment } from "@/lib/domain/agentSchemas";
import type { Manifest } from "@/lib/manifest/schema";
import type { ProjectEvent } from "@/lib/repo/events";
import type { Project } from "@/lib/repo/projects";
import type { StyleDefinition } from "@/lib/styles/schema";

/** Client-side API helpers and shared DTO types. */

export interface ProjectSummary extends Project {
  wordCount: number;
  durationSeconds: number;
  durationIsEstimate: boolean;
  thumbnailUrl: string | null;
  progress: { completedStages: number; totalStages: number; fraction: number; currentStage: string | null; currentLabel: string };
  costs: { estimatedUsd: number | null; actualUsd: number; confirmedUsd: number; reservedUsd: number; budgetUsd: number };
}

export interface StoryboardScene {
  id: string;
  idx: number;
  segment: StoryboardSegment;
  direction: DirectedSegment | null;
  locked: boolean;
  status: string;
  version: number;
  error: string | null;
  narration: string;
  timing: { startMs: number; endMs: number } | null;
  image: { id: string; url: string; version: number; prompt: string | null; illustrative: boolean } | null;
  imageStatus: string | null;
  imageError: string | null;
}

export interface StoryboardResponse {
  analysis: ScriptAnalysis | null;
  scenes: StoryboardScene[];
  narration: { id: string; idx: number; text: string; status: string; durationMs: number | null; url: string | null }[];
}

export interface ManifestResponse {
  id: string;
  version: number;
  manifest: Manifest;
  assetUrls: Record<string, string>;
}

export interface StyleSummary {
  id: string;
  name: string;
  builtin: boolean;
  version: number;
  definition: StyleDefinition;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(path, {
    ...rest,
    headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText, (data as { details?: unknown }).details);
  return data as T;
}

/** Simple fetch-on-mount hook with manual reload. */
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<ApiError | undefined>();
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(undefined);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

export interface LiveState {
  project?: ProjectSummary;
  costs?: CostSummary;
  events: ProjectEvent[];
  connected: boolean;
}

/** Subscribes to the project's Server-Sent Events stream (real progress, no fake indicators). */
export function useProjectEvents(projectId: string | undefined, onEvent?: (e: ProjectEvent) => void): LiveState {
  const [state, setState] = useState<LiveState>({ events: [], connected: false });
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    if (!projectId) return;
    const es = new EventSource(`/api/projects/${projectId}/events`);
    const push = (e: MessageEvent) => {
      const ev = JSON.parse(e.data) as ProjectEvent;
      setState((s) => ({ ...s, events: [...s.events.slice(-499), ev] }));
      cb.current?.(ev);
    };
    es.addEventListener("event", push as EventListener);
    es.addEventListener("progress", push as EventListener);
    es.addEventListener("snapshot", ((e: MessageEvent) => {
      const snap = JSON.parse(e.data) as { project: ProjectSummary; costs: CostSummary };
      setState((s) => ({ ...s, project: snap.project, costs: snap.costs }));
    }) as EventListener);
    es.onopen = () => setState((s) => ({ ...s, connected: true }));
    es.onerror = () => setState((s) => ({ ...s, connected: false }));
    return () => es.close();
  }, [projectId]);
  return state;
}

export function fmtUsd(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "—";
  return `$${v < 0.01 && v > 0 ? v.toFixed(4) : v.toFixed(digits)}`;
}

export function fmtDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

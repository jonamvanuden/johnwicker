import type { Providers } from "../providers";
import type { Project } from "../repo/projects";
import type { StyleDefinition } from "../styles/schema";
import type { TokenizedScript } from "../timeline/script";

export class CancelledError extends Error {
  constructor(message = "Cancelled") {
    super(message);
    this.name = "CancelledError";
  }
}

export interface StageContext {
  project: Project;
  style: StyleDefinition;
  scriptText: string;
  script: TokenizedScript;
  providers: Providers;
  signal: AbortSignal;
  /** Heartbeat; throws CancelledError when pause/cancel was requested. */
  checkpoint(): void;
  emit(type: string, message: string, data?: Record<string, unknown>): void;
}

/** Runs async tasks with bounded concurrency, stopping new work when `shouldStop` returns true. */
export async function runPool<T>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<void>, shouldStop: () => boolean = () => false): Promise<void> {
  let next = 0;
  let firstError: unknown;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length && !shouldStop() && firstError === undefined) {
      const i = next++;
      try {
        await worker(items[i], i);
      } catch (err) {
        firstError ??= err;
      }
    }
  });
  await Promise.all(runners);
  if (firstError !== undefined) throw firstError;
}

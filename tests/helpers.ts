import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Points the app at a fresh temporary data directory and mock providers. Call before importing app modules. */
export function useTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stopslop-test-"));
  process.env.STOPSLOP_DATA_DIR = dir;
  process.env.DEEPINFRA_API_KEY = "";
  process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "error";
  process.env.WORKER_POLL_MS = "20";
  process.env.JOB_LEASE_MS = "5000";
  return dir;
}

export const SAMPLE_SCRIPT = `In 2008, the global financial system came within hours of collapse. Banks that had stood for a century vanished over a weekend. Nobody in power saw it coming, or so they said.

The story begins years earlier, in the housing market. Mortgage lenders discovered they could sell loans they never intended to keep. By 2006, subprime loans made up 20% of all new mortgages in the United States.

Wall Street packaged these loans into securities. Rating agencies stamped them triple A. Investors around the world bought them, believing they were as safe as government bonds.

[pause 1s] Then house prices stopped rising. Defaults spread from one city to the next. Lehman Brothers, with $639 billion in assets, filed for bankruptcy on September 15, 2008.

What followed was the worst recession since the 1930s. Nearly 9 million Americans lost their jobs. And the question that still haunts economists is simple: could it happen again?`;

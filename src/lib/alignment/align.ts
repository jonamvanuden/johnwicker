import { normalizeWord } from "../timeline/script";

export interface TimedWord {
  word: string;
  startMs: number;
  endMs: number;
}

export interface AlignedWord {
  scriptIndex: number;
  startMs: number;
  endMs: number;
  /** 1 = exact match, 0.5 = fuzzy match, 0 = interpolated (not heard). */
  confidence: number;
}

export interface AlignmentDeviation {
  kind: "missing" | "inserted" | "substituted";
  scriptText: string;
  spokenText: string;
  atMs: number;
}

export interface AlignmentResult {
  words: AlignedWord[];
  matchRatio: number;
  deviations: AlignmentDeviation[];
}

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const na = a.replace(/[^\p{L}\p{N}]/gu, "");
  const nb = b.replace(/[^\p{L}\p{N}]/gu, "");
  if (na === nb) return 1;
  // Levenshtein ratio
  const m = na.length;
  const n = nb.length;
  if (Math.abs(m - n) > Math.max(m, n) / 2) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (na[i - 1] === nb[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

const MATCH = 3;
const FUZZY = 1;
const MISMATCH = -1;
const GAP = -1;

/**
 * Aligns script words to transcribed words (global alignment, Needleman–
 * Wunsch). Script words the narrator skipped get interpolated timings so the
 * timeline stays monotonic. `offsetMs` shifts all times (section start).
 */
export function alignWords(scriptWords: { index: number; norm: string; raw: string }[], spoken: TimedWord[], totalMs: number, offsetMs = 0): AlignmentResult {
  const n = scriptWords.length;
  const m = spoken.length;
  const spokenNorm = spoken.map((w) => normalizeWord(w.word));

  // Score matrix rows of Float64, traceback as Uint8 (0 diag, 1 up = script gap, 2 left = spoken gap)
  const trace = new Uint8Array((n + 1) * (m + 1));
  let prev = new Float64Array(m + 1);
  for (let j = 1; j <= m; j++) {
    prev[j] = j * GAP;
    trace[j] = 2;
  }
  for (let i = 1; i <= n; i++) {
    const cur = new Float64Array(m + 1);
    cur[0] = i * GAP;
    trace[i * (m + 1)] = 1;
    for (let j = 1; j <= m; j++) {
      const sim = similarity(scriptWords[i - 1].norm, spokenNorm[j - 1]);
      const diag = prev[j - 1] + (sim === 1 ? MATCH : sim >= 0.75 ? FUZZY : MISMATCH);
      const up = prev[j] + GAP;
      const left = cur[j - 1] + GAP;
      let best = diag;
      let dir = 0;
      if (up > best) {
        best = up;
        dir = 1;
      }
      if (left > best) {
        best = left;
        dir = 2;
      }
      cur[j] = best;
      trace[i * (m + 1) + j] = dir;
    }
    prev = cur;
  }

  // Traceback
  type Pair = { s?: number; t?: number };
  const pairs: Pair[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const dir = i > 0 && j > 0 ? trace[i * (m + 1) + j] : i > 0 ? 1 : 2;
    if (dir === 0) {
      pairs.push({ s: i - 1, t: j - 1 });
      i--;
      j--;
    } else if (dir === 1) {
      pairs.push({ s: i - 1 });
      i--;
    } else {
      pairs.push({ t: j - 1 });
      j--;
    }
  }
  pairs.reverse();

  const timing: (AlignedWord | undefined)[] = new Array(n);
  const deviations: AlignmentDeviation[] = [];
  let matched = 0;
  let pendingMissing: number[] = [];
  let pendingInserted: number[] = [];

  const flush = (atMs: number) => {
    if (pendingMissing.length && pendingInserted.length) {
      deviations.push({ kind: "substituted", scriptText: pendingMissing.map((k) => scriptWords[k].raw).join(" "), spokenText: pendingInserted.map((k) => spoken[k].word).join(" "), atMs });
    } else if (pendingMissing.length) {
      deviations.push({ kind: "missing", scriptText: pendingMissing.map((k) => scriptWords[k].raw).join(" "), spokenText: "", atMs });
    } else if (pendingInserted.length) {
      deviations.push({ kind: "inserted", scriptText: "", spokenText: pendingInserted.map((k) => spoken[k].word).join(" "), atMs });
    }
    pendingMissing = [];
    pendingInserted = [];
  };

  let lastMs = offsetMs;
  for (const p of pairs) {
    if (p.s !== undefined && p.t !== undefined) {
      const sim = similarity(scriptWords[p.s].norm, spokenNorm[p.t]);
      if (sim >= 0.75) {
        flush(offsetMs + spoken[p.t].startMs);
        timing[p.s] = { scriptIndex: scriptWords[p.s].index, startMs: offsetMs + spoken[p.t].startMs, endMs: offsetMs + spoken[p.t].endMs, confidence: sim === 1 ? 1 : 0.5 };
        matched++;
        lastMs = offsetMs + spoken[p.t].endMs;
        continue;
      }
      pendingMissing.push(p.s);
      pendingInserted.push(p.t);
    } else if (p.s !== undefined) pendingMissing.push(p.s);
    else if (p.t !== undefined) pendingInserted.push(p.t);
  }
  flush(lastMs);

  // Interpolate unmatched script words between known neighbours.
  const end = offsetMs + totalMs;
  let k = 0;
  while (k < n) {
    if (timing[k]) {
      k++;
      continue;
    }
    let e = k;
    while (e < n && !timing[e]) e++;
    const left = k > 0 ? timing[k - 1]!.endMs : offsetMs;
    const right = e < n ? timing[e]!.startMs : end;
    const span = Math.max(0, right - left);
    const count = e - k;
    for (let q = 0; q < count; q++) {
      timing[k + q] = {
        scriptIndex: scriptWords[k + q].index,
        startMs: Math.round(left + (span * q) / count),
        endMs: Math.round(left + (span * (q + 1)) / count),
        confidence: 0,
      };
    }
    k = e;
  }

  // Enforce monotonic, non-overlapping timings.
  const words = timing as AlignedWord[];
  for (let q = 1; q < words.length; q++) {
    if (words[q].startMs < words[q - 1].startMs) words[q].startMs = words[q - 1].startMs;
    if (words[q].endMs < words[q].startMs) words[q].endMs = words[q].startMs;
  }

  return { words, matchRatio: n === 0 ? 1 : matched / n, deviations };
}

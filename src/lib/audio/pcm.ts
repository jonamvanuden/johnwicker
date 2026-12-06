import { spawn } from "node:child_process";
import { wavDurationMs } from "../providers/mock/media";

export const MASTER_SAMPLE_RATE = 48_000;

function run(cmd: string, args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => err.push(d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().slice(-800)}`))));
    if (input) p.stdin.end(input);
    else p.stdin.end();
  });
}

/** Decodes any audio (wav/mp3/…) into 48 kHz mono signed 16-bit PCM via FFmpeg. */
export async function decodeToPcm(audio: Buffer): Promise<Int16Array> {
  const raw = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", String(MASTER_SAMPLE_RATE), "pipe:1"], audio);
  return new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
}

/** Probes duration in ms (WAV headers are read directly, other formats via ffprobe). */
export async function probeDurationMs(audio: Buffer): Promise<number> {
  const wav = wavDurationMs(audio);
  if (wav !== undefined) return wav;
  const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", "-i", "pipe:0"], audio);
  return Math.round(Number(out.toString().trim()) * 1000);
}

export function samplesToMs(n: number): number {
  return Math.round((n / MASTER_SAMPLE_RATE) * 1000);
}

export function msToSamples(ms: number): number {
  return Math.round((ms / 1000) * MASTER_SAMPLE_RATE);
}

/**
 * Trims leading/trailing near-silence so the gaps between sections are
 * controlled by the pipeline (deliberate pauses), not by the TTS engine.
 * Keeps a small pad to avoid clipping breaths.
 */
export function trimSilence(pcm: Int16Array, threshold = 300, padMs = 60): Int16Array {
  const pad = msToSamples(padMs);
  let s = 0;
  while (s < pcm.length && Math.abs(pcm[s]) < threshold) s++;
  let e = pcm.length - 1;
  while (e > s && Math.abs(pcm[e]) < threshold) e--;
  if (s >= e) return pcm;
  return pcm.subarray(Math.max(0, s - pad), Math.min(pcm.length, e + pad));
}

/** Normalises to a target RMS level with a peak ceiling. Deterministic and duration-preserving. */
export function normalize(pcm: Int16Array, targetRmsDb = -18, peakCeilingDb = -1): Int16Array {
  let sum = 0;
  let peak = 1;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    sum += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (pcm.length === 0 || sum === 0) return pcm;
  const rms = Math.sqrt(sum / pcm.length) / 32768;
  const targetRms = 10 ** (targetRmsDb / 20);
  const ceiling = 10 ** (peakCeilingDb / 20);
  const gain = Math.min(targetRms / rms, (ceiling * 32768) / peak);
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * gain)));
  return out;
}

export function encodePcmWav(pcm: Int16Array, sampleRate = MASTER_SAMPLE_RATE): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Concatenates sections with explicit silences. Returns the master PCM and each section's start in ms. */
export function concatWithPauses(sections: { pcm: Int16Array; pauseBeforeMs: number }[], tailMs = 500): { pcm: Int16Array; startsMs: number[]; durationsMs: number[] } {
  const total = sections.reduce((n, s) => n + msToSamples(s.pauseBeforeMs) + s.pcm.length, 0) + msToSamples(tailMs);
  const out = new Int16Array(total);
  const startsMs: number[] = [];
  const durationsMs: number[] = [];
  let o = 0;
  for (const s of sections) {
    o += msToSamples(s.pauseBeforeMs);
    startsMs.push(samplesToMs(o));
    durationsMs.push(samplesToMs(s.pcm.length));
    out.set(s.pcm, o);
    o += s.pcm.length;
  }
  return { pcm: out, startsMs, durationsMs };
}

/** Synthesised sound effects (deterministic, licence-free). */
export function synthSfx(kind: "whoosh" | "impact" | "riser" | "click"): Buffer {
  const sr = MASTER_SAMPLE_RATE;
  const dur = { whoosh: 0.7, impact: 0.9, riser: 2.0, click: 0.08 }[kind];
  const n = Math.round(dur * sr);
  const pcm = new Int16Array(n);
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const p = i / n;
    let v = 0;
    if (kind === "whoosh") {
      const cutoff = 0.02 + 0.25 * Math.sin(Math.PI * p);
      lp += cutoff * (rand() - lp);
      v = lp * Math.sin(Math.PI * p) * 0.9;
    } else if (kind === "impact") {
      v = Math.sin(2 * Math.PI * (55 - 25 * p) * t) * Math.exp(-5 * t) * 0.9 + rand() * Math.exp(-40 * t) * 0.3;
    } else if (kind === "riser") {
      lp += (0.01 + 0.3 * p) * (rand() - lp);
      v = (lp * 0.6 + Math.sin(2 * Math.PI * (200 + 600 * p * p) * t) * 0.15) * p * p;
    } else {
      v = Math.sin(2 * Math.PI * 2000 * t) * Math.exp(-80 * t);
    }
    pcm[i] = Math.round(Math.max(-1, Math.min(1, v)) * 20000);
  }
  return encodePcmWav(pcm);
}

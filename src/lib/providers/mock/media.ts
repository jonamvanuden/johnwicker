import zlib from "node:zlib";
import { sha256 } from "../../ids";

/** Minimal PNG encoder (RGB, 8-bit) used by the mock image provider and tests. */
export function encodePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * stride + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

/** A deterministic abstract placeholder image derived from the prompt. */
export function placeholderImage(prompt: string, width: number, height: number, seed = 0): Buffer {
  const h = sha256(`${prompt}|${seed}`);
  const c = (i: number) => parseInt(h.slice(i, i + 2), 16);
  const a = [c(0) * 0.5, c(2) * 0.5, c(4) * 0.5];
  const b = [c(6), c(8), c(10)];
  const cx = (c(12) / 255) * width;
  const cy = (c(14) / 255) * height;
  const r = Math.min(width, height) * (0.15 + (c(16) / 255) * 0.25);
  return encodePng(width, height, (x, y) => {
    const t = (x / width) * 0.6 + (y / height) * 0.4;
    const d = Math.hypot(x - cx, y - cy);
    const glow = d < r ? 1 - d / r : 0;
    const band = ((x + y) >> 6) % 2 === 0 ? 1 : 0.94;
    return [0, 1, 2].map((k) => Math.max(0, Math.min(255, Math.round((a[k] * (1 - t) + b[k] * t) * band + glow * 90)))) as [number, number, number];
  });
}

/** Deterministic speaking schedule shared by the mock TTS and mock aligner. */
export function mockWordSchedule(text: string, speed = 1): { words: { word: string; startMs: number; endMs: number }[]; totalMs: number } {
  const tokens = text.split(/\s+/).filter(Boolean);
  const words: { word: string; startMs: number; endMs: number }[] = [];
  let t = 150;
  for (const tok of tokens) {
    const len = Math.max(180, Math.min(700, 90 + tok.length * 45)) / speed;
    words.push({ word: tok.replace(/[^\p{L}\p{N}%$.'’-]/gu, ""), startMs: Math.round(t), endMs: Math.round(t + len) });
    t += len + 60 / speed;
    if (/[.!?…]["”’)]*$/.test(tok)) t += 350 / speed;
    else if (/[,;:—]$/.test(tok)) t += 150 / speed;
  }
  return { words, totalMs: Math.round(t + 250) };
}

/** 16-bit mono PCM WAV with a faint tone during each scheduled word. */
export function encodeWav(totalMs: number, sampleRate: number, tones: { startMs: number; endMs: number }[] = []): Buffer {
  const samples = Math.round((totalMs / 1000) * sampleRate);
  const data = Buffer.alloc(samples * 2);
  for (const tone of tones) {
    const s0 = Math.round((tone.startMs / 1000) * sampleRate);
    const s1 = Math.min(samples, Math.round((tone.endMs / 1000) * sampleRate));
    for (let s = s0; s < s1; s++) {
      const env = Math.sin((Math.PI * (s - s0)) / Math.max(1, s1 - s0));
      data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 180 * s) / sampleRate) * 1800 * env), s * 2);
    }
  }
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

/** Reads duration from a PCM WAV header without ffmpeg. Returns undefined for other formats. */
export function wavDurationMs(buf: Buffer): number | undefined {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return undefined;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") byteRate = buf.readUInt32LE(offset + 16);
    if (id === "data" && byteRate) return Math.round((Math.min(size, buf.length - offset - 8) / byteRate) * 1000);
    offset += 8 + size + (size % 2);
  }
  return undefined;
}

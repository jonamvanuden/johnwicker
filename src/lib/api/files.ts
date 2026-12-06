import fs from "node:fs";
import { Readable } from "node:stream";

/** Streams a local file as a Response, honouring single-range requests. */
export function fileResponse(req: Request, file: string, opts: { contentType?: string; download?: string; immutable?: boolean } = {}): Response {
  const stat = fs.statSync(file);
  const size = stat.size;
  const type = opts.contentType ?? guessType(file);
  const headers: Record<string, string> = {
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": opts.immutable ? "private, max-age=31536000, immutable" : "no-store",
    "x-content-type-options": "nosniff",
  };
  if (opts.download) headers["content-disposition"] = `attachment; filename="${opts.download.replace(/[^\w.-]/g, "_")}"`;
  const m = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2]);
    const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (start < 0 || start >= size || end < start) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
}

function guessType(file: string): string {
  const ext = file.split(".").pop()?.toLowerCase();
  return ({ mp4: "video/mp4", wav: "audio/wav", mp3: "audio/mpeg", png: "image/png", jpg: "image/jpeg", webp: "image/webp", json: "application/json", srt: "application/x-subrip", txt: "text/plain; charset=utf-8" } as Record<string, string>)[ext ?? ""] ?? "application/octet-stream";
}

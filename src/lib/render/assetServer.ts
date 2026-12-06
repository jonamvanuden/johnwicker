import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { getAsset } from "../repo/assets";
import { getStorage } from "../storage/assetStorage";

/**
 * Loopback-only HTTP server exposing exactly the assets referenced by one
 * manifest to the headless renderer. Supports Range requests (media seeking).
 */
export async function startAssetServer(allowedAssetIds: Iterable<string>): Promise<{ baseUrl: string; urlFor(id: string): string; close(): Promise<void> }> {
  const allowed = new Set(allowedAssetIds);
  const storage = getStorage();
  const server = http.createServer((req, res) => {
    const m = req.url?.match(/^\/asset\/([A-Za-z0-9_-]+)$/);
    const id = m?.[1];
    if (!id || !allowed.has(id)) {
      res.writeHead(404).end();
      return;
    }
    const asset = getAsset(id);
    if (!asset?.filePath || asset.status !== "ready") {
      res.writeHead(404).end();
      return;
    }
    const file = storage.localPath(asset.filePath);
    const size = fs.statSync(file).size;
    const headers: Record<string, string | number> = { "content-type": asset.mime ?? "application/octet-stream", "accept-ranges": "bytes", "access-control-allow-origin": "*", "cache-control": "no-store" };
    const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
    if (range) {
      const start = range[1] ? Number(range[1]) : size - Number(range[2]);
      const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      if (start >= size || start < 0 || end < start) {
        res.writeHead(416, { "content-range": `bytes */${size}` }).end();
        return;
      }
      res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, "content-length": size });
    if (req.method === "HEAD") res.end();
    else fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    urlFor: (id) => `${baseUrl}/asset/${id}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

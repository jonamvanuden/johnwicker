import { handler, idParam, json } from "@/lib/api/http";
import { requireProject } from "@/lib/api/service";
import { latestAssets } from "@/lib/repo/assets";
import { getStorage } from "@/lib/storage/assetStorage";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };
const cache = new Map<string, number[]>();

/** Peak envelope of the master narration track for the timeline display. */
export const GET = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  requireProject(id);
  const asset = latestAssets(id, { readyOnly: true, type: "narration" }).get("narration");
  if (!asset?.filePath) return json({ peaks: [], durationMs: 0 });
  const buckets = Math.min(8000, Math.max(100, Number(new URL(req.url).searchParams.get("buckets") ?? 2000)));
  const key = `${asset.id}:${buckets}`;
  let peaks = cache.get(key);
  const buf = await getStorage().get(asset.filePath);
  const samples = new Int16Array(buf.buffer, buf.byteOffset + 44, Math.floor((buf.length - 44) / 2));
  if (!peaks) {
    peaks = [];
    const per = Math.max(1, Math.floor(samples.length / buckets));
    for (let b = 0; b < buckets; b++) {
      let max = 0;
      for (let i = b * per; i < Math.min(samples.length, (b + 1) * per); i++) max = Math.max(max, Math.abs(samples[i]));
      peaks.push(Math.round((max / 32768) * 1000) / 1000);
    }
    cache.set(key, peaks);
  }
  return json({ peaks, durationMs: Math.round((samples.length / 48000) * 1000) });
});

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { body, handler } from "@/lib/api/http";
import { getConfig } from "@/lib/config";
import { billedSystem } from "@/lib/costs/ledger";
import { stableHash } from "@/lib/ids";
import { getProviders } from "@/lib/providers";

export const runtime = "nodejs";

const Body = z.object({
  voice: z.string().min(1).max(100),
  language: z.string().min(2).max(10).default("en"),
  speed: z.number().min(0.5).max(2).default(1),
});

const SAMPLE: Record<string, string> = {
  en: "In 2008, the system came within hours of collapse. Nobody in power saw it coming.",
  de: "Im Jahr 2008 stand das System nur Stunden vor dem Zusammenbruch.",
  nl: "In 2008 stond het systeem op enkele uren van de ineenstorting.",
};

/** Short narrator sample. Generated once per voice/language/speed and cached on disk. */
export const POST = handler(async (req) => {
  const input = await body(req, Body);
  const { speech, models } = getProviders();
  const text = SAMPLE[input.language] ?? SAMPLE.en;
  const key = stableHash({ ...input, model: models.speech, provider: speech.id });
  const file = path.join(getConfig().dataDir, "voice-previews", `${key}.wav`);
  if (!fs.existsSync(file)) {
    const res = await billedSystem({ provider: speech.id, model: models.speech, requestType: "speech", estimateUsd: speech.estimateCost(text), logicalKey: `voice-preview:${key}` }, (idem) =>
      speech.synthesize({ model: models.speech, text, voice: input.voice, language: input.language, speed: input.speed, format: "wav" }, { idempotencyKey: idem }),
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, res.data);
  }
  return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { "content-type": "audio/wav", "cache-control": "private, max-age=86400" } });
});

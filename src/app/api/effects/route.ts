import { handler, json } from "@/lib/api/http";
import { effectCatalog } from "@/lib/effects/registry";

export const runtime = "nodejs";

export const GET = handler(async () => json({ effects: effectCatalog() }));

import { body, handler, json } from "@/lib/api/http";
import { EstimateBody } from "@/lib/api/schemas";
import { estimateFor } from "@/lib/api/service";

export const runtime = "nodejs";

/** Pre-production cost estimate for the new-project screen. */
export const POST = handler(async (req) => json({ estimate: estimateFor(await body(req, EstimateBody, 400_000)) }));

import { handler, json } from "@/lib/api/http";
import { providersInfo } from "@/lib/api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handler(async () => json(providersInfo()));

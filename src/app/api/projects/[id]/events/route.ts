import { idParam, handler } from "@/lib/api/http";
import { projectSummary, requireProject } from "@/lib/api/service";
import { costSummary } from "@/lib/costs/ledger";
import { eventsSince, latestEvents } from "@/lib/repo/events";
import { getProject } from "@/lib/repo/projects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * Server-Sent Events. The worker writes events to the database; this stream
 * tails them and emits a status snapshot whenever it changes. Clients resume
 * with Last-Event-ID after reconnecting.
 */
export const GET = handler<Ctx>(async (req, { params }) => {
  const id = await idParam(params);
  requireProject(id);
  const url = new URL(req.url);
  const lastId = Number(req.headers.get("last-event-id") ?? url.searchParams.get("after") ?? NaN);
  const encoder = new TextEncoder();
  let cursor = Number.isFinite(lastId) ? lastId : (latestEvents(id, 100)[0]?.id ?? 1) - 1;
  let lastSnapshot = "";
  let timer: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          if (timer) clearInterval(timer);
        }
      };
      send("retry: 3000\n\n");
      let ticks = 0;
      const tick = () => {
        const events = eventsSince(id, cursor, 200);
        for (const e of events) {
          send(`id: ${e.id}\nevent: ${e.type.startsWith("progress") ? "progress" : "event"}\ndata: ${JSON.stringify(e)}\n\n`);
          cursor = e.id;
        }
        const p = getProject(id);
        if (!p) {
          send("event: deleted\ndata: {}\n\n");
          if (timer) clearInterval(timer);
          controller.close();
          return;
        }
        const snapshot = JSON.stringify({ project: projectSummary(p), costs: costSummary(id) });
        if (snapshot !== lastSnapshot) {
          lastSnapshot = snapshot;
          send(`event: snapshot\ndata: ${snapshot}\n\n`);
        }
        if (++ticks % 30 === 0) send(": keep-alive\n\n");
      };
      tick();
      timer = setInterval(tick, 500);
      req.signal.addEventListener("abort", () => {
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      if (timer) clearInterval(timer);
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
});

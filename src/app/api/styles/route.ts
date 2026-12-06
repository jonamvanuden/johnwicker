import { z } from "zod";
import { body, handler, HttpError, json } from "@/lib/api/http";
import { createStyle, getStyleVersion, listStyles } from "@/lib/repo/styles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handler(async () => json({ styles: listStyles() }));

const CreateStyle = z.union([
  z.object({ duplicateOf: z.string().min(1).max(80), name: z.string().min(1).max(80).optional() }),
  /** Import: a full style definition (as exported by GET /api/styles/:id). */
  z.object({ definition: z.record(z.unknown()) }),
]);

export const POST = handler(async (req) => {
  const input = await body(req, CreateStyle, 200_000);
  if ("duplicateOf" in input) {
    const src = getStyleVersion(input.duplicateOf);
    if (!src) throw new HttpError(404, "Style not found");
    return json({ style: createStyle({ ...src.definition, name: input.name ?? `${src.definition.name} (copy)` }) }, { status: 201 });
  }
  return json({ style: createStyle(input.definition) }, { status: 201 });
});

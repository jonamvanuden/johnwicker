import { pathToFileURL } from "node:url";
import path from "node:path";
const stub = pathToFileURL(path.resolve(import.meta.dirname, "remotion.tsx")).href;
export async function resolve(specifier, context, next) {
  if (specifier === "remotion") return { url: stub, shortCircuit: true };
  return next(specifier, context);
}

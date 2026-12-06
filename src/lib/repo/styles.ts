import { getDb, now } from "../db";
import { newId } from "../ids";
import { BUILTIN_STYLES } from "../styles/builtin";
import { StyleDefinitionSchema, type StyleDefinition } from "../styles/schema";

export interface StyleSummary {
  id: string;
  name: string;
  builtin: boolean;
  version: number;
  definition: StyleDefinition;
  updatedAt: string;
}

let seeded = false;

/** Inserts built-in styles on first use (idempotent). */
export function ensureBuiltinStyles() {
  if (seeded) return;
  const db = getDb();
  db.tx(() => {
    for (const [id, def] of Object.entries(BUILTIN_STYLES)) {
      if (db.get("SELECT id FROM style_profiles WHERE id = ?", id)) continue;
      const ts = now();
      db.run("INSERT INTO style_profiles (id, name, builtin, current_version, created_at, updated_at) VALUES (?, ?, 1, 1, ?, ?)", id, def.name, ts, ts);
      db.run("INSERT INTO style_profile_versions (id, style_id, version, definition_json, created_at) VALUES (?, ?, 1, ?, ?)", newId("stv"), id, JSON.stringify(def), ts);
    }
  });
  seeded = true;
}

export function getStyleVersion(id: string, version?: number): { version: number; definition: StyleDefinition } | undefined {
  ensureBuiltinStyles();
  const db = getDb();
  const v = version ?? db.get<{ current_version: number }>("SELECT current_version FROM style_profiles WHERE id = ?", id)?.current_version;
  if (v === undefined) return undefined;
  const r = db.get<{ version: number; definition_json: string }>("SELECT version, definition_json FROM style_profile_versions WHERE style_id = ? AND version = ?", id, v);
  return r ? { version: r.version, definition: StyleDefinitionSchema.parse(JSON.parse(r.definition_json)) } : undefined;
}

export function listStyles(): StyleSummary[] {
  ensureBuiltinStyles();
  return getDb()
    .all<{ id: string; name: string; builtin: number; current_version: number; updated_at: string }>("SELECT * FROM style_profiles ORDER BY builtin DESC, name ASC")
    .map((r) => ({ id: r.id, name: r.name, builtin: !!r.builtin, version: r.current_version, definition: getStyleVersion(r.id)!.definition, updatedAt: r.updated_at }));
}

export function createStyle(definition: unknown, id?: string): StyleSummary {
  ensureBuiltinStyles();
  const def = StyleDefinitionSchema.parse(definition);
  const styleId = id ?? `${def.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "style"}_${newId("").slice(1, 7)}`;
  const db = getDb();
  const ts = now();
  db.tx(() => {
    db.run("INSERT INTO style_profiles (id, name, builtin, current_version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)", styleId, def.name, ts, ts);
    db.run("INSERT INTO style_profile_versions (id, style_id, version, definition_json, created_at) VALUES (?, ?, 1, ?, ?)", newId("stv"), styleId, JSON.stringify(def), ts);
  });
  return listStyles().find((s) => s.id === styleId)!;
}

/** Edits create a new version; projects keep referencing the version they were created with. */
export function updateStyle(id: string, patch: Partial<StyleDefinition>): StyleSummary {
  const current = getStyleVersion(id);
  if (!current) throw new Error(`Unknown style "${id}"`);
  const def = StyleDefinitionSchema.parse({ ...current.definition, ...patch });
  const db = getDb();
  const ts = now();
  db.tx(() => {
    const version = current.version + 1;
    db.run("INSERT INTO style_profile_versions (id, style_id, version, definition_json, created_at) VALUES (?, ?, ?, ?, ?)", newId("stv"), id, version, JSON.stringify(def), ts);
    db.run("UPDATE style_profiles SET current_version = ?, name = ?, updated_at = ? WHERE id = ?", version, def.name, ts, id);
  });
  return listStyles().find((s) => s.id === id)!;
}

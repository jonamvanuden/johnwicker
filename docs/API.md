# StopSlop Studio — HTTP API

All endpoints return JSON unless noted. Errors look like:

```json
{ "error": "Invalid request", "details": [{ "path": "script", "message": "Script is too short" }] }
```

Status codes: `400` validation, `404` not found, `409` invalid state transition, `413` too large, `415` unsupported upload type, `429` too many concurrent productions, `500` internal error (no stack traces leak). Request schemas are defined with Zod in `src/lib/api/schemas.ts`.

## Projects

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/projects` | `{ title, script, mode?: "automatic"\|"studio", language?, styleId?, voice?, imageModel?, visualDensity?: "light"\|"standard"\|"dense", budgetUsd?, settings?: { imagesPerMinute?, imageResolution?: {width,height}, seed?, narration?: {speed?, deliveryStyle?, emotionalIntensity?} } }` | `201 { project }` |
| GET | `/api/projects` | – | `{ projects: ProjectSummary[] }` (thumbnail, duration, status, progress, estimated / actual cost, updatedAt) |
| GET | `/api/projects/:id` | – | `{ project, script, scriptVersions, checkpoints, jobs, renders, manifests }` |
| PATCH | `/api/projects/:id` | any subset of the create fields; `script` creates a new script version | `{ project }` |
| DELETE | `/api/projects/:id` | – | `204` (soft delete; jobs are cancelled; assets referenced by manifests are kept) |
| POST | `/api/projects/:id/duplicate` | – | `201 { project }` |
| POST | `/api/projects/:id/generate` | `{ fromStage? }` | `202 { job, project }` |
| POST | `/api/projects/:id/pause` | – | `{ project }` |
| POST | `/api/projects/:id/resume` | `{ approve?: boolean }` (required `true` when `AWAITING_APPROVAL`) | `202 { job, project }` |
| POST | `/api/projects/:id/cancel` | – | `{ project }` |
| GET | `/api/projects/:id/events` | – | **Server-Sent Events** (see below) |
| GET | `/api/projects/:id/storyboard` | – | `{ analysis, scenes[], narration[] }` — each scene has segment, direction, lock, timing, latest image, image status/error |
| GET | `/api/projects/:id/manifest?version=` | – | `{ id, version, manifest, assetUrls }` |
| GET | `/api/projects/:id/costs` | – | `{ summary, estimatedTotalUsd, ledger[], unresolved[] }` |
| GET | `/api/projects/:id/history` | – | script versions, manifest versions, per-scene version history |
| GET | `/api/projects/:id/waveform?buckets=` | – | `{ peaks: number[], durationMs }` |
| GET | `/api/projects/:id/assets` | – | `{ assets[] }` |
| POST | `/api/projects/:id/assets` | multipart: `file`, `kind` = `music`\|`image`\|`reference`, `key` (for `image`: `img_seg_012`), `source`, `license` | `201 { asset }` — content is sniffed, the client type is ignored |
| POST | `/api/projects/:id/render` | `{ preset?: "final"\|"preview" }` | `202 { job }` |
| GET | `/api/projects/:id/export` | `?preset=final\|preview` | `{ files[], zipUrl }`; `?file=final.mp4` downloads one file (Range supported); `?format=zip` streams the bundle |

### Server-Sent Events

`GET /api/projects/:id/events` streams:

- `event: event` / `event: progress` — `data: { id, projectId, type, message, data, createdAt }`. Types include `status`, `stage.start`, `stage.complete`, `progress.narration`, `progress.alignment`, `progress.direction`, `progress.image`, `progress.render`, `warning`, `error`, `error.image`, `budget.exceeded`, `approval.required`, `alignment.deviations`, `timeline.warnings`, `render.complete`.
- `event: snapshot` — `data: { project, costs }`, sent whenever status, progress or spend changes.

Reconnecting clients send `Last-Event-ID` (EventSource does this automatically) and receive only newer events.

## Scenes

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/scenes/:id` | – | `{ scene, history }` |
| PATCH | `/api/scenes/:id` | `{ segment?: Partial<StoryboardSegment>, direction?: { beats, sound, rationale }, locked?: boolean, recompile?: boolean }` | `{ scene }` — the timeline is rebuilt in the background |
| POST | `/api/scenes/:id/regenerate-image` | `{ prompt?: string \| null }` (`null` clears a prompt override) | `202 { job }` |
| POST | `/api/scenes/:id/redirect` | `{ instruction }` | `202 { job }` |

Locked scenes reject regeneration, redirection and edits (`409`) until unlocked.

## Styles

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/styles` | – | `{ styles[] }` |
| POST | `/api/styles` | `{ duplicateOf, name? }` or `{ definition }` (import) | `201 { style }` |
| GET | `/api/styles/:id?download=1` | – | `{ id, version, definition }` (export) |
| PATCH | `/api/styles/:id` | partial `StyleDefinition` | `{ style }` — creates a new version; projects keep the version they were created with |

## Catalog and utilities

| Method | Path | Notes |
|---|---|---|
| GET | `/api/providers` | providers, models, voices, image model licences and per-image estimates. Credentials are never returned (only `credentials.deepinfra: boolean`). |
| GET | `/api/effects` | the animation registry: id, category, parameter schema, layer types, default duration, compatibility, preview component |
| POST | `/api/estimate` | `{ script, visualDensity?, imageModel?, imagesPerMinute? }` → `{ estimate }` |
| POST | `/api/voices/preview` | `{ voice, language?, speed? }` → `audio/wav` (cached per voice) |
| GET | `/api/assets/:id` | asset bytes (Range supported) |
| POST | `/api/usage/:id/resolve` | `{ outcome: "failed"\|"succeeded", actualCostUsd? }` — resolves a request whose billing outcome is unknown so the work can be retried |
| GET | `/api/health` | liveness |

## Rendering manifest

The manifest schema lives in `src/lib/manifest/schema.ts` (`schemaVersion: 1`). Scene `startFrame`s are absolute; layer frames are relative to their scene. Scenes must be contiguous and cover `durationFrames`. Every effect, transition, layout, text animation and graphic must exist in the registry, and its parameters must pass the registered schema. `validateManifest` (`src/lib/manifest/validate.ts`) runs before preview and before every render.

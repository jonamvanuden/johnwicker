# StopSlop Studio

Paste a narration script and get back a directed, narrated and animated documentary video for faceless long-form YouTube.

**The LLM directs. The rendering engine executes.** LLM agents analyse the script, plan the storyboard and direct each scene, and they output validated JSON only. A deterministic Remotion composition renders that JSON frame by frame, with the narration audio deciding every cut. No AI video footage is used: the visuals are animated stills, typography, charts and graphics.

## Quick start

```bash
cp .env.example .env          # add DEEPINFRA_API_KEY, or leave it empty for offline mock providers
npm install
npm run db:migrate
npm run dev                   # Next.js on :3000 + the background worker
```

Without an API key everything runs on built-in **mock providers**. These give free placeholder images, a tone track as narration, and rule-based direction, so the whole pipeline, preview and render can be tried offline.

Requirements: Node ≥ 22.13 (uses the built-in `node:sqlite`) and FFmpeg on the `PATH`. No GPU is needed. Development works on macOS, deployment on Linux (Docker or systemd, see `deploy/`).

## How it works

```
CREATED → SCRIPT_ANALYSIS → STORYBOARD_GENERATION → NARRATION_GENERATION → AUDIO_ALIGNMENT
        → DIRECTION → ASSET_GENERATION → TIMELINE_VALIDATION → PREVIEW_READY → RENDERING → COMPLETED
          (+ PAUSED, FAILED, CANCELLED, AWAITING_APPROVAL, BUDGET_EXCEEDED)
```

| Stage | What happens | Where |
|---|---|---|
| Script analysis | Subject, hook, chapters, arguments, emotional arc, numbers, quotes, revelations, sources, metaphors | `pipeline/stages/analysis.ts` |
| Storyboard | Meaning-based segments over whole sentences; visual kind per segment (image, typography, statistic, chart, headline, timeline, reuse…). Graphic and typographic scenes never call the image model | `analysis.ts`, `agents/prompts.ts` |
| Narration | One narrator, paragraph-sized sections, deliberate pauses (`[pause]`, `[pause 1.5s]`), silence trimming, level normalisation, one master track | `stages/narration.ts`, `audio/pcm.ts` |
| Alignment | Word timestamps (Whisper-compatible) aligned to the script with Needleman–Wunsch; deviations are reported | `alignment/align.ts` |
| Direction | 1–4 beats per segment anchored to spoken phrases; camera, transitions, typography, graphics, image reuse with crops, sound cues | `stages/direction.ts` |
| Assets | Images referenced by the direction; style-consistent prompts, deterministic seeds, request caching, bounded concurrency | `stages/assets.ts` |
| Timeline | Compiles everything into the versioned manifest, normalises it to the style's limits, then validates it with Zod and the effect registry | `timeline/compile.ts`, `manifest/validate.ts` |
| Render | Remotion → H.264/AAC/yuv420p MP4, plus the export bundle | `render/renderService.ts` |

**Persistence and resumption.** Each stage saves a checkpoint keyed by a hash of exactly what it consumes. After a crash, a pause or an edit, the pipeline re-runs only the stages whose inputs changed. Inside a stage, narration sections, transcriptions, scene directions and images are each cached on their own inputs, so successful work is never regenerated. Jobs use persistent claims with leases: a crashed worker's job is picked up by the next one.

**Costs.** Before any paid request goes out, its estimated cost is reserved against the hard budget. Production stops in `BUDGET_EXCEEDED` before the limit would be crossed. Every paid call is written to a ledger that keeps estimates apart from provider-confirmed charges. If a billed request times out mid-flight, it is marked *unknown* and **never resubmitted automatically**; you resolve it in the cost ledger first.

**Studio mode** stops for approval after the storyboard and after the images. Scenes can be edited, locked, regenerated or redirected by the AI before you continue.

## Effects

These are registered in `src/lib/effects/registry.ts`, each with a parameter schema, supported layer types, default duration, compatibility rules and a preview component:

- **Camera:** slow/fast zooms, pans, shake, depth parallax, focus reveal, static hold
- **Transitions:** cut, crossfade, fade to/from black, wipe, flash, blur, glitch
- **Typography:** 12 animations, including word/letter reveal, typewriter, kinetic, chapter title, lower third
- **Graphics:** counter, line/bar charts, timeline, progress, arrow, circle, underline, document and headline reveals, comparison
- **Image effects:** vignette, grain, desaturation, grade, blur, spotlight, gradient, scanlines
- **Layouts:** fullscreen, split screen, picture-in-picture, collage, image with text, document view, statistic card

All animation is frame-based (`src/lib/effects/math.ts`); nothing reads wall-clock time. The Studio preview (`@remotion/player`) and the final render use the same composition, `src/remotion/VideoComposition.tsx`.

Generated images flagged as depicting real events carry an "Illustrative image" label in the video, and headline and document cards are marked "Illustrative reconstruction".

## Outputs

`final.mp4` (1920×1080, 30 fps, H.264, AAC, yuv420p), `narration.wav`, `subtitles.srt`, `storyboard.json`, `manifest.json`, `production-report.json`, `assets/` (with source and licence index), `thumbnail.png`, `youtube-metadata.json` (title suggestions, description, chapters) and `chapters.txt`. Download them one by one or as a ZIP from the Studio.

## Configuration

See `.env.example`. Notable settings:

- `IMAGE_MODEL`: defaults to FLUX.1 [schnell] (Apache-2.0). At 1280×720 that is roughly $0.002 per image, so 60–100 images for a 12-minute video fit well inside $1–2.
- `IMAGE_REFERENCE_MODELS`: extra models that accept reference images.
- `IMAGE_CONCURRENCY`, `RENDER_CONCURRENCY`, `MAX_ACTIVE_PROJECTS`, `MAX_SCRIPT_CHARS`, `MAX_UPLOAD_BYTES`.

API keys stay on the server: they are read from the environment and never sent to the browser.

## Development

```bash
npm test          # unit, API-route, end-to-end pipeline (mock providers) and composition smoke tests
npm run typecheck
npm run remotion:studio
```

Architecture rules:

- Business logic depends only on the provider interfaces in `src/lib/providers/types.ts`, never on a vendor or model.
- Binary assets live on disk behind the `AssetStorage` interface (`src/lib/storage`), never in SQLite.
- The API is documented in [`docs/API.md`](docs/API.md).

## Notes before production use

- DeepInfra model ids, voice names and request fields are configured in `src/lib/providers/deepinfra/*`. They follow DeepInfra's OpenAI-compatible and inference APIs, but check them against your account before the first paid run.
- Check each image model's commercial terms (the UI shows a licence note per model).
- Remotion requires a company licence for some commercial uses. See remotion.dev/license.

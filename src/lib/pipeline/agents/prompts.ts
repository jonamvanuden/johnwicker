import { CAMERA_EFFECTS, effectCatalog, GRAPHIC_TYPES, IMAGE_EFFECT_TYPES, LAYOUT_TYPES, TEXT_ANIMATIONS, TRANSITION_TYPES } from "../../effects/registry";
import type { ScriptAnalysis } from "../../domain/agentSchemas";
import { VISUAL_KINDS } from "../../domain/agentSchemas";
import type { StyleDefinition } from "../../styles/schema";
import type { DirectionContext, StoryboardContext } from "./contexts";

/**
 * System prompts for the agents. Kept in one place so they can be reviewed
 * and versioned together. Agents output structured JSON only.
 */

export const ANALYSIS_SYSTEM = `You are the story editor of a faceless long-form documentary YouTube channel.
You receive a narration script split into numbered sentences [S0], [S1], ...
Understand the complete narrative before answering. Do NOT rewrite or paraphrase the script.

Return JSON with exactly these keys:
- mainSubject: string
- narrativeStructure: string (how the argument unfolds)
- openingHook: { summary, endSentence }  (the last sentence of the hook)
- chapters: [{ title (max 6 words), startSentence, summary }]  (3–10 chapters, first starts at 0)
- keyArguments: string[]
- emotionalProgression: [{ sentence, emotion, intensity 0..1 }]
- importantNumbers: [{ sentence, text (as written), value (number or null), unit, context }]
- quotations: [{ sentence, text, speaker }]
- visualizableConcepts: string[]
- dramaticRevelations: [{ sentence, summary }]
- requiredSources: [{ sentence, claim, reason }]  (factual claims a viewer may want sourced)
- visualMetaphors: [{ concept, metaphor }]
Sentence numbers refer to the [S#] labels.`;

export function storyboardSystem(style: StyleDefinition): string {
  return `You are the storyboard artist for a faceless documentary video in the style "${style.name}" (${style.description}).
Divide the narration into visual segments based on narrative meaning, not fixed lengths.

Rules:
- Segments are contiguous ranges of whole sentences: startSentence..endSentence (inclusive), covering every sentence given, in order, with no gaps or overlaps.
- A segment usually holds 1–2 sentences. Faster pacing (shorter segments) in the introduction, slower in detailed explanations.
- Distinguish visual ASSETS from visual BEATS: one image can carry several beats later. Use visualKind "reuse" with reuseOf to show an earlier segment's image again.
- visualKind is one of: ${VISUAL_KINDS.join(", ")}.
- Use typography, statistic, chart, headline, timeline or split_screen whenever the narration is about a number, a quote, a comparison, a date sequence or a document. These never trigger image generation.
- For generated_image: describe "subject" (what is visible, concrete, cinematic; never text, letters, logos or captions in the image), "composition" and "mood".
- Set depictsRealEvent=true when a generated image shows a specific real-world event, person or place that viewers could mistake for authentic footage.
- Fill the matching structured field: statistic {value,prefix,suffix,decimals,label}, chart {kind,title,unit,points}, timeline {events}, headline {headline,source,date}, comparison {leftLabel,leftValue,rightLabel,rightValue}, text (short on-screen phrase for typography).
- Only use numbers that appear in the script. Never invent data.
- chapterTitle: set on the first segment of each chapter.
- Segment ids: "seg_" + zero-padded running number, starting at the number given.

Return JSON: { "segments": [ { id, startSentence, endSentence, purpose, visualKind, subject, composition, mood, reuseOf, pacing ("fast"|"normal"|"slow"), importance 0..1, depictsRealEvent, chapterTitle, text, statistic, chart, timeline, headline, comparison } ] }
Use null for fields that do not apply.`;
}

export function storyboardUser(ctx: StoryboardContext, numbered: string): string {
  const chapters = ctx.analysis.chapters.map((c) => `- S${c.startSentence}: ${c.title}`).join("\n");
  const numbers = ctx.analysis.importantNumbers.map((n) => `- S${n.sentence}: ${n.text}`).join("\n");
  return `Video title: ${ctx.title}
Main subject: ${ctx.analysis.mainSubject}
Hook ends at S${ctx.introEndSentence}.
Chapters:
${chapters || "(none)"}
Important numbers:
${numbers || "(none)"}

Target: about ${ctx.targetWordsPerSegment} narrated words per segment on average.
Start segment numbering at ${ctx.firstSegmentNumber}.

Narration sentences:
${numbered}`;
}

export function analysisUser(title: string, numbered: string): string {
  return `Video title: ${title}\n\nScript:\n${numbered}`;
}

function catalogText(prohibited: string[]): string {
  const p = new Set(prohibited);
  return effectCatalog()
    .filter((e) => !p.has(e.id))
    .map((e) => `${e.id} (${e.category}${Object.keys(e.parameters).length ? `; params ${JSON.stringify(e.parameters)}` : ""})`)
    .join("\n");
}

export function directionSystem(style: StyleDefinition): string {
  return `You are the AI director and editor of a faceless documentary video in the style "${style.name}".
The rendering engine executes your decisions. You output structured JSON only: never code, CSS, shell commands or HTML.
You may only use the registered effects listed below with their parameters.

For each storyboard segment you receive its narration text and its real spoken duration. Split the segment into 1–4 beats (visual changes).
- Typical beat length ${style.pacing.defaultSceneSeconds[0]}–${style.pacing.defaultSceneSeconds[1]} s; faster in the intro, slower for complex information. Never shorter than ${style.limits.minSceneSeconds} s.
- Beats after the first start at "anchorText": an exact phrase (2–5 consecutive words) copied from the segment narration.
- Reuse an image across beats with different crops ({x,y,scale}) and camera moves instead of requesting new images.
- "image" must be one of the available image keys, or null for purely graphic/typographic beats.
- camera: one camera effect per image (${CAMERA_EFFECTS.join(", ")}). Zoom changes ${Math.round(style.limits.zoomRange[0] * 100)}–${Math.round(style.limits.zoomRange[1] * 100)}%. Do not repeat the same camera move more than ${style.limits.maxConsecutiveSameCamera} times in a row.
- transition into the beat: ${TRANSITION_TYPES.join(", ")}; ${style.limits.transitionMs[0]}–${style.limits.transitionMs[1]} ms, or hard_cut with 0 ms. Flash cuts and camera shake only for real narrative impact, rarely.
- layout: ${LAYOUT_TYPES.join(", ")}.
- text: on-screen typography (animation one of ${TEXT_ANIMATIONS.join(", ")}). Keep it short (≤ 8 words), copy key words from the narration, list words to emphasize. Text must stay readable and never cover the important subject: prefer lower_third/top/bottom over images and center for full-screen typography.
- graphic: ${GRAPHIC_TYPES.join(", ")} with its parameters. Use only numbers stated in the narration.
- imageEffects: ${IMAGE_EFFECT_TYPES.join(", ")} (at most 2; the style's grade, grain and vignette are added automatically).
- Combine effects deliberately (e.g. slow zoom background + highlighted headline + counter), but at most ${style.limits.maxSimultaneousAnimations} simultaneous animations.
- Dramatic effects must match narrative emphasis. The result should feel deliberately edited, not randomly animated.
- sound: music "continue"|"swell"|"drop"|"silence" and sfx "none"|"whoosh"|"impact"|"riser"|"click" at the segment start.
${style.preferredEffects.length ? `Preferred effects for this style: ${style.preferredEffects.join(", ")}.` : ""}
${style.preferredTransitions.length ? `Preferred transitions: ${style.preferredTransitions.join(", ")}.` : ""}
${style.prohibitedEffects.length ? `Prohibited: ${style.prohibitedEffects.join(", ")}.` : ""}
Animation intensity: ${style.animationIntensity}.

Effect catalog:
${catalogText(style.prohibitedEffects)}

Return JSON: { "segments": [ { segmentId, beats: [ { anchorText, layout, image, secondaryImage, crop, camera: {type, parameters}, imageEffects: [{type, parameters}], text: {content, animation, position, styleToken, emphasize, anchorText} | null, graphic: {type, parameters} | null, transition: {type, durationMs, parameters} } ], sound: {music, sfx}, rationale } ] }`;
}

export function directionUser(ctx: DirectionContext, analysis: ScriptAnalysis): string {
  const segs = ctx.segments
    .map(({ segment, text, durationMs, position }) => {
      const extras = [
        segment.statistic && `statistic=${JSON.stringify(segment.statistic)}`,
        segment.chart && `chart=${JSON.stringify(segment.chart)}`,
        segment.timeline && `timeline=${JSON.stringify(segment.timeline)}`,
        segment.headline && `headline=${JSON.stringify(segment.headline)}`,
        segment.comparison && `comparison=${JSON.stringify(segment.comparison)}`,
        segment.text && `text=${JSON.stringify(segment.text)}`,
        segment.chapterTitle && `chapterTitle=${JSON.stringify(segment.chapterTitle)}`,
      ]
        .filter(Boolean)
        .join("; ");
      return `## ${segment.id} | ${(durationMs / 1000).toFixed(1)}s | at ${(position * 100).toFixed(0)}% | ${segment.visualKind} | pacing ${segment.pacing} | importance ${segment.importance}
Image key: ${segment.visualKind === "generated_image" || segment.visualKind === "split_screen" ? `img_${segment.id}` : segment.reuseOf ? `img_${segment.reuseOf} (reuse)` : "none"}
Purpose: ${segment.purpose}${extras ? `\n${extras}` : ""}
Narration: ${text}`;
    })
    .join("\n\n");
  return `Main subject: ${analysis.mainSubject}
Previous camera move: ${ctx.previousCamera ?? "none"}
Available image keys: ${ctx.availableImages.join(", ") || "(none)"}

${segs}`;
}

export function redirectUser(base: string, instruction: string, current: unknown): string {
  return `${base}

The user asked to redirect this segment: "${instruction}"
Current direction:
${JSON.stringify(current, null, 1)}
Return the full new direction for the segment.`;
}

export function imagePrompt(opts: { style: StyleDefinition; subject: string; composition: string; mood: string; continuity: string }): string {
  return [
    opts.style.imagePromptPrefix,
    opts.subject,
    opts.composition && `Composition: ${opts.composition}`,
    `Lighting: ${opts.style.lighting}${opts.mood ? `; atmosphere: ${opts.mood}` : ""}`,
    opts.continuity && `Continuity: ${opts.continuity}`,
    "16:9 frame, no text, no letters, no captions, no logos, no watermark",
  ]
    .filter(Boolean)
    .join(". ");
}

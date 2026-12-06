import { z } from "zod";
import { getConfig } from "../config";
import { DirectedSegmentSchema, StoryboardSegmentSchema } from "../domain/agentSchemas";

/** Request schemas for the HTTP API (documented in docs/API.md). */

export const CreateProjectBody = z.object({
  title: z.string().trim().min(1).max(200),
  script: z
    .string()
    .trim()
    .min(20, "Script is too short")
    .refine((s) => s.length <= getConfig().limits.maxScriptChars, () => ({ message: `Script exceeds ${getConfig().limits.maxScriptChars} characters` })),
  mode: z.enum(["automatic", "studio"]).default("automatic"),
  language: z.string().min(2).max(10).default("en"),
  styleId: z.string().min(1).max(80).default("dark_documentary"),
  voice: z.string().min(1).max(100).optional(),
  imageModel: z.string().min(1).max(200).optional(),
  visualDensity: z.enum(["light", "standard", "dense"]).default("standard"),
  budgetUsd: z.number().min(0).max(1000).default(3),
  settings: z
    .object({
      imagesPerMinute: z.number().min(1).max(20).optional(),
      imageResolution: z.object({ width: z.number().int().min(256).max(2048).multipleOf(16), height: z.number().int().min(256).max(2048).multipleOf(16) }).optional(),
      seed: z.number().int().min(0).max(2_147_483_647).optional(),
      narration: z.object({ speed: z.number().min(0.5).max(2).optional(), deliveryStyle: z.string().max(200).optional(), emotionalIntensity: z.number().min(0).max(1).optional() }).optional(),
    })
    .default({}),
});

export const PatchProjectBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  script: z.string().trim().min(20).optional(),
  mode: z.enum(["automatic", "studio"]).optional(),
  language: z.string().min(2).max(10).optional(),
  styleId: z.string().min(1).max(80).optional(),
  voice: z.string().min(1).max(100).optional(),
  imageModel: z.string().min(1).max(200).optional(),
  visualDensity: z.enum(["light", "standard", "dense"]).optional(),
  budgetUsd: z.number().min(0).max(1000).optional(),
  settings: CreateProjectBody.shape.settings.removeDefault().optional(),
});

export const GenerateBody = z.object({
  /** Re-run from this stage (its checkpoint and downstream reuse is re-evaluated). */
  fromStage: z.enum(["SCRIPT_ANALYSIS", "STORYBOARD_GENERATION", "NARRATION_GENERATION", "AUDIO_ALIGNMENT", "DIRECTION", "ASSET_GENERATION", "TIMELINE_VALIDATION"]).optional(),
});

export const ResumeBody = z.object({ approve: z.boolean().default(false) });

export const PatchSceneBody = z.object({
  segment: StoryboardSegmentSchema.partial().omit({ id: true, startSentence: true, endSentence: true }).optional(),
  direction: DirectedSegmentSchema.omit({ segmentId: true }).optional(),
  locked: z.boolean().optional(),
  /** Rebuild the timeline after the edit (default true when a timeline exists). */
  recompile: z.boolean().default(true),
});

export const RegenerateImageBody = z.object({ prompt: z.string().trim().max(1500).nullable().optional() });
export const RedirectBody = z.object({ instruction: z.string().trim().min(3).max(1000) });
export const RenderBody = z.object({ preset: z.enum(["final", "preview"]).default("final") });

export const EstimateBody = z.object({
  script: z.string().max(200_000),
  visualDensity: z.enum(["light", "standard", "dense"]).default("standard"),
  imageModel: z.string().optional(),
  imagesPerMinute: z.number().min(1).max(20).optional(),
});

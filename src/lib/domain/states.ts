/** Ordered production stages. Each persists its own checkpoint. */
export const PIPELINE_STAGES = [
  "SCRIPT_ANALYSIS",
  "STORYBOARD_GENERATION",
  "NARRATION_GENERATION",
  "AUDIO_ALIGNMENT",
  "DIRECTION",
  "ASSET_GENERATION",
  "TIMELINE_VALIDATION",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const PROJECT_STATUSES = [
  "CREATED",
  ...PIPELINE_STAGES,
  "PREVIEW_READY",
  "RENDERING",
  "COMPLETED",
  "PAUSED",
  "FAILED",
  "CANCELLED",
  "AWAITING_APPROVAL",
  "BUDGET_EXCEEDED",
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Statuses during which a pipeline job is (or should be) actively running. */
export function isActiveStage(status: ProjectStatus): status is PipelineStage {
  return (PIPELINE_STAGES as readonly string[]).includes(status);
}

/** Statuses from which "resume" makes sense. */
export const RESUMABLE: ProjectStatus[] = ["PAUSED", "FAILED", "AWAITING_APPROVAL", "BUDGET_EXCEEDED", "CANCELLED"];

/**
 * Approval gates in Studio mode: after these stages the pipeline stops in
 * AWAITING_APPROVAL until the user approves.
 */
export const APPROVAL_GATES: Partial<Record<PipelineStage, "storyboard" | "assets">> = {
  STORYBOARD_GENERATION: "storyboard",
  ASSET_GENERATION: "assets",
};

export function nextStage(stage: PipelineStage): PipelineStage | undefined {
  const i = PIPELINE_STAGES.indexOf(stage);
  return PIPELINE_STAGES[i + 1];
}

export function stageIndex(stage: PipelineStage): number {
  return PIPELINE_STAGES.indexOf(stage);
}

/** Every stage that consumes the output of `stage`, directly or indirectly. */
export function downstreamOf(stage: PipelineStage): PipelineStage[] {
  return PIPELINE_STAGES.slice(stageIndex(stage) + 1);
}

export const STAGE_LABELS: Record<PipelineStage, string> = {
  SCRIPT_ANALYSIS: "Analyzing script",
  STORYBOARD_GENERATION: "Planning visual scenes",
  NARRATION_GENERATION: "Generating narration",
  AUDIO_ALIGNMENT: "Aligning speech",
  DIRECTION: "Directing scenes",
  ASSET_GENERATION: "Generating images",
  TIMELINE_VALIDATION: "Validating timeline",
};

import { MODEL_LABELS, ModelId } from '../types.js';

export type ChangeStage =
  | 'report_warning'
  | 'drafting'
  | 'finalizing'
  | 'approval'
  | 'done';

export interface AgentFileMeta {
  filename: string;
  content: string;
  lastModified: number;
}

export interface ReportFreshnessResult {
  ok: boolean;
  warning?: string;
}

export function checkReportFreshness(
  latestTask: AgentFileMeta | null,
  report: AgentFileMeta | null
): ReportFreshnessResult {
  if (!latestTask) {
    return {
      ok: false,
      warning:
        'No existing .agent/task-NNN.md file was found in this project folder. Run /build first, or continue anyway.',
    };
  }
  if (!report) {
    return {
      ok: false,
      warning: `.agent/report.md is missing (latest task is ${latestTask.filename}). Has the agent finished and written its report?`,
    };
  }
  if (report.lastModified < latestTask.lastModified) {
    return {
      ok: false,
      warning: `.agent/report.md is older than ${latestTask.filename}. It may be stale from an earlier task.`,
    };
  }
  return { ok: true };
}

export interface ChangeWorkflowState {
  id: string;
  request: string;
  stage: ChangeStage;
  drafter: ModelId;
  reviewer: ModelId;
  latestTask: AgentFileMeta | null;
  report: AgentFileMeta | null;
  nextTaskFilename: string;
  reportWarning?: string;
  draftStepId?: string;
  reviewStepId?: string;
  draftText?: string;
  reviewText?: string;
  finalStepId?: string;
  finalText?: string;
  writtenFilename?: string;
}

export function buildChangeDraftPrompt(
  request: string,
  latestTask: AgentFileMeta | null,
  report: AgentFileMeta | null
): string {
  return [
    'Draft a concise DELTA-ONLY coding prompt in Markdown for an AI coding agent (Antigravity) covering the requested change.',
    'Do NOT repeat unchanged work from the previous prompt — describe only what needs to change and how to verify it.',
    '',
    `## Change Request\n${request}`,
    '',
    latestTask
      ? `## Previous Prompt (${latestTask.filename})\n${latestTask.content}`
      : '## Previous Prompt\n(none)',
    '',
    report
      ? `## Context / Report\n${report.content}`
      : '## Context / Report\n(none attached)',
  ].join('\n');
}

export function buildChangeReviewPrompt(
  request: string,
  latestTask: AgentFileMeta | null,
  report: AgentFileMeta | null
): string {
  return [
    'Review this change request against the previous prompt and context.',
    'Provide at most 3 concrete risks, missing edge cases, or scope guardrails for the delta prompt (or "LGTM").',
    '',
    `## Change Request\n${request}`,
    '',
    latestTask
      ? `## Previous Prompt (${latestTask.filename})\n${latestTask.content}`
      : '## Previous Prompt\n(none)',
    '',
    report
      ? `## Context / Report\n${report.content}`
      : '## Context / Report\n(none attached)',
  ].join('\n');
}

export function buildChangeFinalizePrompt(
  draftDelta: string,
  reviewer: ModelId,
  reviewText: string
): string {
  return [
    'Finalize this delta-only coding prompt by incorporating any valid points from the reviewer.',
    'Output ONLY the final, clean, self-contained Markdown prompt ready to paste directly into Antigravity (no meta-commentary before or after).',
    '',
    '## Draft Delta Prompt',
    draftDelta,
    '',
    `## Review from ${MODEL_LABELS[reviewer]}`,
    reviewText,
  ].join('\n');
}

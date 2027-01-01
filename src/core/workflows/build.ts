import { MODEL_IDS, MODEL_LABELS, ModelId } from '../types.js';

export type BuildStage =
  | 'availability_check'
  | 'proposing'
  | 'ranking'
  | 'tiebreak'
  | 'drafting'
  | 'reviewing'
  | 'finalizing'
  | 'approval'
  | 'done';

export interface AnonymizedProposal {
  label: string; // 'Proposal A', 'Proposal B', ...
  model: ModelId;
  text: string;
}

export interface BuildWorkflowState {
  id: string;
  request: string;
  stage: BuildStage;
  participants: ModelId[];
  unavailableModels: ModelId[];
  drafter: ModelId;
  proposalStepIds: Partial<Record<ModelId, string>>;
  proposals: Partial<Record<ModelId, string>>;
  anonymized: AnonymizedProposal[];
  rankingStepIds: Partial<Record<ModelId, string>>;
  rankings: Partial<Record<ModelId, string>>;
  winnerLabel?: string;
  winnerModel?: ModelId;
  draftStepId?: string;
  draftText?: string;
  reviewStepIds: Partial<Record<ModelId, string>>;
  reviews: Partial<Record<ModelId, string>>;
  finalStepId?: string;
  finalText?: string;
  writtenFilename?: string;
}

export const REPORT_INSTRUCTION_FOOTER = `

---

## Reporting (Required)
When finished implementing this task, write \`.agent/report.md\` summarizing:
1. **What changed** (files created/modified and key decisions)
2. **What was tested** (exact commands run and results)
3. **What failed or was not verified** (any remaining issues or gaps)
`;

export function appendReportFooter(taskMarkdown: string): string {
  const trimmed = taskMarkdown.trim();
  if (trimmed.includes('.agent/report.md')) {
    return `${trimmed}\n`;
  }
  return `${trimmed}${REPORT_INSTRUCTION_FOOTER}`;
}

export function formatTaskFilename(num: number): string {
  return `task-${String(num).padStart(3, '0')}.md`;
}

export function parseTaskNumber(filename: string): number | null {
  const match = /^task-(\d{3,})\.md$/i.exec(filename);
  if (!match || !match[1]) return null;
  return Number.parseInt(match[1], 10);
}

export function createBuildWorkflow(
  request: string,
  connectedModels: ModelId[],
  now: number = Date.now()
): BuildWorkflowState {
  const participants = connectedModels.length > 0 ? [...connectedModels] : [...MODEL_IDS];
  const unavailableModels = MODEL_IDS.filter((m) => !participants.includes(m));
  const drafter: ModelId = participants.includes('claude')
    ? 'claude'
    : participants[0] ?? 'claude';

  return {
    id: `build-${now}`,
    request: request.trim(),
    stage: unavailableModels.length > 0 ? 'availability_check' : 'proposing',
    participants,
    unavailableModels,
    drafter,
    proposalStepIds: {},
    proposals: {},
    anonymized: [],
    rankingStepIds: {},
    rankings: {},
    reviewStepIds: {},
    reviews: {},
  };
}

export function buildProposalPrompt(request: string): string {
  return [
    'You are proposing an engineering approach independently (without seeing other models).',
    `Request: ${request}`,
    '',
    'Provide a concise, concrete technical proposal covering:',
    '1. Architecture & key files/components',
    '2. Data flow & edge cases',
    '3. Tradeoffs & main risks',
  ].join('\n');
}

export function anonymizeProposals(
  participants: ModelId[],
  proposals: Partial<Record<ModelId, string>>
): AnonymizedProposal[] {
  const letters = ['A', 'B', 'C', 'D'];
  const present = participants.filter((m) => Boolean(proposals[m]?.trim()));
  // Deterministic rotation so Claude isn't always Proposal A
  const offset = present.length > 1 ? 1 : 0;
  const rotated = [...present.slice(offset), ...present.slice(0, offset)];

  return rotated.map((model, idx) => ({
    label: `Proposal ${letters[idx] ?? idx + 1}`,
    model,
    text: proposals[model]!.trim(),
  }));
}

/**
 * Builds a blind peer-ranking prompt for `reviewerModel`.
 * Excludes `reviewerModel`'s own proposal and hides all model identities.
 */
export function buildBlindRankingPrompt(
  request: string,
  reviewerModel: ModelId,
  anonymized: AnonymizedProposal[]
): string {
  const others = anonymized.filter((p) => p.model !== reviewerModel);
  const blocks = others
    .map((p) => `### ${p.label}\n${p.text}`)
    .join('\n\n---\n\n');

  return [
    `Request: ${request}`,
    '',
    'Below are anonymized engineering proposals from other models (model names hidden).',
    'Rank them from best to worst. For each proposal, give concrete reasons and specific risks.',
    '',
    blocks,
  ].join('\n');
}

export function buildDraftTaskPrompt(
  request: string,
  winner: AnonymizedProposal,
  rankings: Partial<Record<ModelId, string>>
): string {
  const rankingNotes = Object.entries(rankings)
    .map(([m, text]) => `[${MODEL_LABELS[m as ModelId]} review]\n${text}`)
    .join('\n\n');

  return [
    'Draft a detailed, implementation-ready coding prompt for an AI coding agent (Antigravity) based on the winning approach below.',
    `Original request: ${request}`,
    '',
    `## Winning Approach (${winner.label})`,
    winner.text,
    '',
    rankingNotes ? `## Peer Ranking Notes & Risks\n${rankingNotes}\n` : '',
    'Include: Goal, exact files/modules to create or change, step-by-step implementation details, edge cases, constraints, and verification/test checklist.',
  ].join('\n');
}

export function buildSinglePassReviewPrompt(draftTask: string): string {
  return [
    'Review this coding prompt draft ONCE.',
    'Reply with AT MOST 3 concrete additions or fixes (bulleted, specific, actionable), OR reply with "LGTM" if no critical fixes are needed.',
    'Do not rewrite the whole document.',
    '',
    '## Draft Coding Prompt',
    draftTask,
  ].join('\n');
}

export function buildFinalizeTaskPrompt(
  draftTask: string,
  reviews: Partial<Record<ModelId, string>>
): string {
  const reviewBlocks = Object.entries(reviews)
    .map(([m, text]) => `### Review from ${MODEL_LABELS[m as ModelId]}\n${text}`)
    .join('\n\n');

  return [
    'Finalize the coding prompt below by incorporating valid concrete fixes from the peer reviews.',
    'Output ONLY the final, clean, self-contained Markdown prompt ready to paste directly into Antigravity for implementation (no meta-commentary before or after).',
    '',
    '## Draft Prompt',
    draftTask,
    '',
    '## Peer Reviews',
    reviewBlocks,
  ].join('\n');
}

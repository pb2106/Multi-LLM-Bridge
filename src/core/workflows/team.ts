import { MODEL_LABELS, ModelId } from '../types.js';

export type TeamStage =
  | 'planning'
  | 'plan_approval'
  | 'executing'
  | 'discussing'
  | 'synthesizing'
  | 'done';

export interface TeamAssignment {
  model: ModelId;
  role: string;
  task: string;
}

export interface TeamWorkflowState {
  id: string;
  goal: string;
  contextText?: string;
  stage: TeamStage;
  participants: ModelId[];
  lead: ModelId;
  planStepId?: string;
  assignments: TeamAssignment[];
  executionStepIds: Partial<Record<ModelId, string>>;
  workOutputs: Partial<Record<ModelId, string>>;
  discussionStepIds: Partial<Record<ModelId, string>>;
  discussionOutputs: Partial<Record<ModelId, string>>;
  synthesisStepId?: string;
  finalText?: string;
}

const DEFAULT_ROLES: Record<ModelId, string> = {
  claude: 'Lead Analyst & Strategist',
  gemini: 'Researcher & Fact-Checker',
  chatgpt: 'Creative & Practical Designer',
  grok: 'Red-Team Critic & Edge-Case Hunter',
};

export function createTeamWorkflow(
  goal: string,
  participants: ModelId[],
  contextText?: string,
  now: number = Date.now()
): TeamWorkflowState {
  const roster: ModelId[] =
    participants.length >= 2 ? [...participants] : ['claude', 'chatgpt', 'gemini'];
  const lead: ModelId = roster.includes('claude') ? 'claude' : roster[0]!;

  return {
    id: `team-${now}`,
    goal: goal.trim(),
    contextText: contextText?.trim() || undefined,
    stage: 'planning',
    participants: roster,
    lead,
    assignments: [],
    executionStepIds: {},
    workOutputs: {},
    discussionStepIds: {},
    discussionOutputs: {},
  };
}

export function buildTeamPlanPrompt(
  goal: string,
  participants: ModelId[],
  contextText?: string
): string {
  const rosterDesc = participants
    .map((m) => `- "${m}" (${MODEL_LABELS[m]} — strength: ${DEFAULT_ROLES[m]})`)
    .join('\n');

  return [
    'You are the Lead Planner for a multi-AI team working together on the user goal below.',
    'Divide the goal into distinct, complementary, non-overlapping sub-tasks—one per available team member.',
    '',
    'Available team members:',
    rosterDesc,
    '',
    `User Goal: ${goal}`,
    contextText ? `\nAttached Context:\n${contextText}\n` : '',
    'Reply ONLY with a JSON array inside a ```json fenced code block in this exact schema:',
    '```json',
    '[',
    '  { "model": "gemini", "role": "Short role title", "task": "Specific concrete sub-task" }',
    ']',
    '```',
    'Include exactly one entry for each available team member. Keep each task concise (1-2 sentences).',
  ].join('\n');
}

export function buildDefaultTeamAssignments(
  goal: string,
  participants: ModelId[]
): TeamAssignment[] {
  return participants.map((model) => {
    switch (model) {
      case 'gemini':
        return {
          model,
          role: DEFAULT_ROLES.gemini,
          task: `Research key facts, real-world benchmarks, and constraints for: ${goal}`,
        };
      case 'chatgpt':
        return {
          model,
          role: DEFAULT_ROLES.chatgpt,
          task: `Propose practical ideas, user-facing structure, and concrete actionable options for: ${goal}`,
        };
      case 'grok':
        return {
          model,
          role: DEFAULT_ROLES.grok,
          task: `Stress-test assumptions, identify hidden failure modes, and challenge weak points for: ${goal}`,
        };
      default:
        return {
          model,
          role: DEFAULT_ROLES.claude,
          task: `Analyze architecture, tradeoffs, and rigorous step-by-step reasoning for: ${goal}`,
        };
    }
  });
}

/**
 * Extracts proposed team assignments from Claude's planning reply for human review
 * and editing on the approval card (never auto-executed without user approval).
 */
export function parseTeamPlan(
  replyText: string,
  allowedModels: ModelId[],
  goal: string
): TeamAssignment[] {
  const allowed = new Set<ModelId>(allowedModels);
  const fenceMatch = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(replyText);
  const candidate = (fenceMatch?.[1] ?? replyText).trim();

  const arrayMatch = /\[[\s\S]*\]/.exec(candidate);
  if (arrayMatch) {
    try {
      const parsed = JSON.parse(arrayMatch[0]) as unknown;
      if (Array.isArray(parsed)) {
        const seen = new Set<ModelId>();
        const valid: TeamAssignment[] = [];
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const model = String(rec.model ?? '').toLowerCase().trim() as ModelId;
          const task = String(rec.task ?? '').trim();
          const role =
            String(rec.role ?? '').trim() || DEFAULT_ROLES[model] || 'Contributor';
          if (allowed.has(model) && !seen.has(model) && task) {
            seen.add(model);
            valid.push({ model, role, task });
          }
        }
        if (valid.length > 0) {
          return valid;
        }
      }
    } catch {
      // Fall back to default role assignments below
    }
  }

  return buildDefaultTeamAssignments(goal, allowedModels);
}

export function buildTeamExecutionPrompt(
  goal: string,
  assignment: TeamAssignment,
  allAssignments: TeamAssignment[],
  contextText?: string
): string {
  const teamOverview = allAssignments
    .map(
      (a) =>
        `- ${MODEL_LABELS[a.model]} (${a.role}): ${a.task}${a.model === assignment.model ? '  <-- YOU' : ''}`
    )
    .join('\n');

  return [
    `You are ${MODEL_LABELS[assignment.model]}, working as "${assignment.role}" on a multi-AI team.`,
    `Overall Goal: ${goal}`,
    '',
    'Team Work Split:',
    teamOverview,
    '',
    `Your Specific Assignment: ${assignment.task}`,
    contextText ? `\nAttached Context:\n${contextText}\n` : '',
    'Deliver a crisp, well-structured Markdown response covering your part only (avoid repeating other teammates\' sections).',
  ].join('\n');
}

export function buildTeamDiscussionPrompt(
  goal: string,
  reviewerModel: ModelId,
  workOutputs: Partial<Record<ModelId, string>>
): string {
  const teammateWork = Object.entries(workOutputs)
    .filter(([m, text]) => m !== reviewerModel && Boolean(text?.trim()))
    .map(([m, text]) => `### ${MODEL_LABELS[m as ModelId]}'s Work\n${text!.trim()}`)
    .join('\n\n---\n\n');

  return [
    `Team Discussion Round — Overall Goal: ${goal}`,
    'Below is what your AI teammates produced. Review their work and reply with AT MOST 3 concrete points:',
    '1. Any factual errors, blind spots, or contradictions to correct',
    '2. Any strong insights worth building on',
    '3. Concrete improvements for the final merged answer',
    'Keep it tight and direct — do not rewrite the whole report.',
    '',
    teammateWork,
  ].join('\n');
}

export function buildTeamSynthesisPrompt(
  goal: string,
  workOutputs: Partial<Record<ModelId, string>>,
  discussionOutputs: Partial<Record<ModelId, string>>
): string {
  const workBlocks = Object.entries(workOutputs)
    .filter(([, text]) => Boolean(text?.trim()))
    .map(([m, text]) => `### ${MODEL_LABELS[m as ModelId]}\n${text!.trim()}`)
    .join('\n\n');

  const discussionBlocks = Object.entries(discussionOutputs)
    .filter(([, text]) => Boolean(text?.trim()))
    .map(([m, text]) => `### ${MODEL_LABELS[m as ModelId]} (Discussion)\n${text!.trim()}`)
    .join('\n\n');

  return [
    'You are the Lead Synthesizer. Combine the team\'s work and discussion below into ONE clean, comprehensive, well-formatted Markdown final answer for the user.',
    'Resolve contradictions using the discussion feedback, remove duplication, and do not mention internal prompt mechanics.',
    '',
    `## Original Goal\n${goal}`,
    '',
    `## Team Work\n${workBlocks}`,
    '',
    discussionBlocks ? `## Team Discussion & Critiques\n${discussionBlocks}` : '',
  ].join('\n');
}

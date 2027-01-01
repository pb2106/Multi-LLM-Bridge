import { MODEL_LABELS, ModelId, ProjectHandoff } from './types.js';

export function createEmptyHandoff(now: number = Date.now()): ProjectHandoff {
  return {
    goal: '',
    decisions: '',
    currentTask: '',
    openIssues: '',
    lastReply: '',
    updatedAt: now,
  };
}

/**
 * Formats the project handoff into a concise brief for starting a new chat
 * or onboarding a reassigned model.
 */
export function formatHandoffBrief(handoff: ProjectHandoff): string {
  const sections: string[] = ['## Project Handoff Brief'];

  if (handoff.goal.trim()) {
    sections.push(`**Goal:** ${handoff.goal.trim()}`);
  }
  if (handoff.decisions.trim()) {
    sections.push(`**Decisions:**\n${handoff.decisions.trim()}`);
  }
  if (handoff.currentTask.trim()) {
    sections.push(`**Current Task:**\n${handoff.currentTask.trim()}`);
  }
  if (handoff.openIssues.trim()) {
    sections.push(`**Open Issues:**\n${handoff.openIssues.trim()}`);
  }
  if (handoff.lastReply.trim()) {
    sections.push(`**Last Reply:**\n${handoff.lastReply.trim()}`);
  }

  return sections.join('\n\n');
}

export function updateHandoffLastReply(
  handoff: ProjectHandoff,
  model: ModelId,
  replyText: string,
  now: number = Date.now()
): ProjectHandoff {
  const trimmed = replyText.trim();
  const snippet =
    trimmed.length > 1200 ? `${trimmed.slice(0, 1200)}\n...(trimmed)` : trimmed;
  return {
    ...handoff,
    lastReply: `[${MODEL_LABELS[model]}]\n${snippet}`,
    updatedAt: now,
  };
}

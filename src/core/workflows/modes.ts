import { ModelId } from '../types.js';

export type ComposerMode = 'chat' | 'council' | 'team' | 'build';

export const COMPOSER_MODE_PLACEHOLDERS: Record<ComposerMode, string> = {
  chat: 'Ask anything (Enter to send, Shift+Enter for new line)…',
  council: 'Ask a question — Claude, ChatGPT & Gemini answer in parallel, then Claude merges one final answer…',
  team: 'Describe your goal — Claude splits the work, the team executes & discusses, then delivers one answer…',
  build: 'Describe what to build — blind proposals → peer ranking → Claude generates your Antigravity prompt…',
};

/**
 * Returns the default multi-model roster. Excludes Grok when `grokFallbackToChatGPT`
 * is enabled so we don't duplicate ChatGPT in parallel runs.
 */
export function getActiveTeamModels(grokFallbackToChatGPT: boolean): ModelId[] {
  return grokFallbackToChatGPT
    ? ['claude', 'chatgpt', 'gemini']
    : ['claude', 'chatgpt', 'gemini', 'grok'];
}

/**
 * Deterministically expands a plain-English prompt into a parallel Council flow
 * followed by a single Claude synthesis step.
 */
export function expandCouncilMode(
  rawPrompt: string,
  participants: ModelId[],
  hasAttachedInput: boolean
): string {
  const prompt = rawPrompt.trim().replace(/\n+/g, ' ');
  const models: ModelId[] =
    participants.length > 0 ? participants : ['claude', 'chatgpt', 'gemini'];

  const inputSuffix =
    hasAttachedInput && !prompt.includes('{input}') ? ' Context: {input}' : '';

  const lines: string[] = [];
  const refs: string[] = [];

  for (const model of models) {
    const outName = `c_${model}`;
    refs.push(`{${outName}}`);
    lines.push(
      `@${model} Give a thorough, concrete, well-structured answer to: ${prompt}${inputSuffix} -> ${outName}`
    );
  }

  lines.push(
    `@claude You are synthesizing answers from multiple AI models to this question: "${prompt}". Compare ${refs.join(' ')}, resolve any contradictions, drop filler, and produce ONE clean, decisive Markdown answer.`
  );

  return lines.join('\n');
}

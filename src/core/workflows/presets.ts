export type PresetCommandName = 'audit' | 'brainstorm' | 'flow';

export interface PresetExpansion {
  command: PresetCommandName;
  flowText: string;
  /** True when the output is a drafted flow that must be approved before running. */
  isFlowDraftPrompt?: boolean;
}

/**
 * Expands explicit slash presets (/audit, /brainstorm, /flow).
 * Never auto-detects from normal prose — only runs when the user explicitly types the command.
 */
export function expandPresetCommand(rawInput: string): PresetExpansion | null {
  const trimmed = rawInput.trim();

  if (trimmed.startsWith('/audit')) {
    const rest = trimmed.slice('/audit'.length).trim();
    const subject = rest || '{input}';
    return {
      command: 'audit',
      flowText: [
        `@logic audit this carefully for bugs, edge cases, and risks: ${subject} -> a`,
        `@research audit this for factual accuracy, outdated assumptions, and missing context: ${subject} -> c`,
        `@create poke holes in {a} and suggest simpler alternatives -> b`,
        `@roast find why this will fail in production, no compliments: ${subject} -> r`,
        `@logic compare {a} {b} {c} {r} and give a prioritized action list`,
      ].join('\n'),
    };
  }

  if (trimmed.startsWith('/brainstorm')) {
    const rest = trimmed.slice('/brainstorm'.length).trim();
    const topic = rest || '{input}';
    return {
      command: 'brainstorm',
      flowText: [
        `@create brainstorm 5 creative angles or ideas for: ${topic} -> ideas`,
        `@research find real-world precedents, constraints, and facts relevant to: ${topic} -> facts`,
        `@roast tear apart the weakest ideas in {ideas} given {facts} -> critique`,
        `@logic synthesize the strongest 2-3 options from {ideas}, {facts}, and {critique}`,
      ].join('\n'),
    };
  }

  if (trimmed.startsWith('/flow')) {
    const request = trimmed.slice('/flow'.length).trim();
    if (!request) return null;
    const prompt = [
      'Convert the user request below into Multi-LLM Bridge flow lines.',
      'Rules:',
      '- Output ONLY valid flow lines inside a single fenced code block.',
      '- Available models/aliases: @claude (@logic), @gemini (@research), @chatgpt (@create), @grok (@roast).',
      '- Use `-> name` to save a reply and `{name}` to reference it on later lines. Use `{input}` only if the request refers to attached input.',
      '- Put independent steps on separate lines so they run in parallel.',
      '- Keep it concise (2-5 lines).',
      '',
      `User request: ${request}`,
    ].join('\n');

    return {
      command: 'flow',
      flowText: `@logic ${prompt.replace(/\n/g, ' ')}`,
      isFlowDraftPrompt: true,
    };
  }

  return null;
}

/**
 * Extracts flow lines from a fenced code block (or raw lines) in a /flow reply
 * ONLY when the user explicitly clicks "Load into Composer" to review & approve.
 */
export function extractDraftFlowForReview(replyText: string): string {
  const fenceMatch = /```(?:[a-zA-Z0-9_-]*)?\s*\n([\s\S]*?)```/.exec(replyText);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  return replyText.trim();
}

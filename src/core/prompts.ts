import { MODEL_LABELS, OutputEntry, SessionOutputs } from './types.js';

const PLACEHOLDER_RE = /\{([a-zA-Z_][a-zA-Z0-9_-]*)\}/g;

export function formatOutputEntries(entries: OutputEntry[]): string {
  if (entries.length === 0) return '';
  if (entries.length === 1) {
    return entries[0]!.text;
  }
  return entries
    .map((entry) => `[${MODEL_LABELS[entry.model]}]\n${entry.text}`)
    .join('\n\n');
}

/**
 * Single-pass template substitution so model replies containing `{other}`
 * are never recursively expanded or parsed.
 */
export function resolvePrompt(
  template: string,
  outputs: SessionOutputs,
  inputText?: string
): string {
  return template.replace(PLACEHOLDER_RE, (fullMatch, name: string) => {
    if (name === 'input') {
      return inputText ?? '';
    }
    const entries = outputs[name];
    if (!entries || entries.length === 0) {
      return fullMatch;
    }
    return formatOutputEntries(entries);
  });
}

export function makeStepPromptTag(stepId: string): string {
  return `[bridge:step-${stepId}]`;
}

export function tagPromptWithStepId(prompt: string, stepId: string): string {
  const tag = makeStepPromptTag(stepId);
  if (prompt.includes(tag)) {
    return prompt;
  }
  return `${prompt}\n\n${tag}`;
}

export interface PromptLengthCheck {
  tooLong: boolean;
  length: number;
  limit: number;
}

export function checkPromptLength(
  prompt: string,
  maxLength: number
): PromptLengthCheck {
  return {
    tooLong: maxLength > 0 && prompt.length > maxLength,
    length: prompt.length,
    limit: maxLength,
  };
}

import { describe, expect, it } from 'vitest';
import { buildStepsFromLines, getDownstreamStepIds } from '../../src/core/graph.js';
import { parseFlow } from '../../src/core/parser.js';
import { checkPromptLength, resolvePrompt } from '../../src/core/prompts.js';

describe('graph and prompt resolution', () => {
  it('wires dependencies to all parallel producers of a shared output name', () => {
    const { lines } = parseFlow(`
@claude @gemini draft ideas -> a
@chatgpt pick best from {a} -> b
@grok roast {b}
`);
    const steps = buildStepsFromLines(lines, 'run1', 1000);
    expect(steps).toHaveLength(4);

    const chatgptStep = steps.find((s) => s.model === 'chatgpt')!;
    const claudeStep = steps.find((s) => s.model === 'claude')!;
    const geminiStep = steps.find((s) => s.model === 'gemini')!;
    const grokStep = steps.find((s) => s.model === 'grok')!;

    expect(chatgptStep.dependencies).toEqual([claudeStep.id, geminiStep.id]);
    expect(grokStep.dependencies).toEqual([chatgptStep.id]);
    expect(getDownstreamStepIds(steps, claudeStep.id)).toEqual([
      chatgptStep.id,
      grokStep.id,
    ]);
  });

  it('labels multi-model outputs and never recursively expands model replies', () => {
    const resolved = resolvePrompt(
      'Compare:\n{a}\nAnd input: {input}',
      {
        a: [
          { model: 'claude', stepId: 's1', text: 'Claude says check {secret}' },
          { model: 'gemini', stepId: 's2', text: 'Gemini says ok' },
        ],
        secret: [{ model: 'grok', stepId: 's3', text: 'SHOULD_NOT_EXPAND' }],
      },
      'USER_INPUT'
    );

    expect(resolved).toContain('[Claude]\nClaude says check {secret}');
    expect(resolved).toContain('[Gemini]\nGemini says ok');
    expect(resolved).not.toContain('SHOULD_NOT_EXPAND');
    expect(resolved).toContain('And input: USER_INPUT');
  });

  it('checks prompt length without silently truncating', () => {
    const check = checkPromptLength('hello world', 5);
    expect(check).toEqual({ tooLong: true, length: 11, limit: 5 });
  });
});

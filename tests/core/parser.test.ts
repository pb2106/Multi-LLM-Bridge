import { describe, expect, it } from 'vitest';
import { parseFlow } from '../../src/core/parser.js';

describe('parseFlow', () => {
  it('parses the canonical 4-line flow', () => {
    const flow = `
@claude audit this: {input} -> a
@gemini audit this: {input} -> c
@chatgpt poke holes in {a} -> b
@claude compare {a} {b} {c}
`;
    const { lines, errors } = parseFlow(flow);
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(4);

    expect(lines[0]).toMatchObject({
      targets: [{ model: 'claude', rawTag: '@claude' }],
      promptTemplate: 'audit this: {input}',
      outputName: 'a',
      references: [],
      usesInput: true,
      isNormalChat: false,
    });

    expect(lines[2]).toMatchObject({
      targets: [{ model: 'chatgpt', rawTag: '@chatgpt' }],
      promptTemplate: 'poke holes in {a}',
      outputName: 'b',
      references: ['a'],
      usesInput: false,
    });

    expect(lines[3]).toMatchObject({
      targets: [{ model: 'claude', rawTag: '@claude' }],
      promptTemplate: 'compare {a} {b} {c}',
      outputName: undefined,
      references: ['a', 'b', 'c'],
    });
  });

  it('resolves default role aliases and multiple parallel tags on one line', () => {
    const { lines, errors } = parseFlow(
      '@logic @research @create @roast review {input} -> reviews'
    );
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.targets.map((t) => t.model)).toEqual([
      'claude',
      'gemini',
      'chatgpt',
      'grok',
    ]);
    expect(lines[0]!.targets.map((t) => t.alias)).toEqual([
      'logic',
      'research',
      'create',
      'roast',
    ]);
    expect(lines[0]!.outputName).toBe('reviews');
  });

  it('parses native tool syntax on models and aliases', () => {
    const { lines, errors } = parseFlow(
      '@gemini:video make a clip of sunset -> vid\n@create:image draw a bridge -> img'
    );
    expect(errors).toEqual([]);
    expect(lines[0]!.targets[0]).toMatchObject({
      model: 'gemini',
      tool: 'video',
    });
    expect(lines[1]!.targets[0]).toMatchObject({
      model: 'chatgpt',
      alias: 'create',
      tool: 'image',
    });
  });

  it('treats lines with no tags, references, or outputs as normal chat', () => {
    const { lines, errors } = parseFlow('Explain quicksort briefly', {
      defaultModel: 'gemini',
    });
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      isNormalChat: true,
      targets: [{ model: 'gemini', rawTag: '@gemini' }],
      promptTemplate: 'Explain quicksort briefly',
    });
  });

  it('ignores blank lines and # comment lines', () => {
    const { lines, errors } = parseFlow('# header comment\n\n@claude hi\n  # indented comment');
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
  });

  it('reports errors for unknown models, reserved output names, empty prompts, and untagged flow lines', () => {
    const res1 = parseFlow('@unknown hello');
    expect(res1.errors[0]?.code).toBe('UNKNOWN_MODEL');

    const res2 = parseFlow('@claude hello -> input');
    expect(res2.errors[0]?.code).toBe('INVALID_SYNTAX');

    const res3 = parseFlow('@claude -> a');
    expect(res3.errors[0]?.code).toBe('EMPTY_PROMPT');

    const res4 = parseFlow('summarize {a} -> b');
    expect(res4.errors[0]?.code).toBe('INVALID_SYNTAX');
  });
});

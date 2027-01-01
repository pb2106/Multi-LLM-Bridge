import { describe, expect, it } from 'vitest';
import { parseFlow } from '../../src/core/parser.js';
import { validateFlow } from '../../src/core/validator.js';

describe('validateFlow', () => {
  it('accepts a valid DAG with session name reuse', () => {
    const { lines, errors: parseErrors } = parseFlow(`
@claude critique {prev_summary} -> a
@chatgpt refine {a} -> b
`);
    expect(parseErrors).toEqual([]);
    const errors = validateFlow(lines, {
      existingSessionNames: ['prev_summary'],
    });
    expect(errors).toEqual([]);
  });

  it('rejects unknown references', () => {
    const { lines } = parseFlow('@claude compare {missing_name}');
    const errors = validateFlow(lines);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('UNKNOWN_REF');
    expect(errors[0]?.name).toBe('missing_name');
  });

  it('rejects duplicate output names across lines', () => {
    const { lines } = parseFlow(`
@claude first -> dup
@gemini second -> dup
`);
    const errors = validateFlow(lines);
    expect(errors.some((e) => e.code === 'DUPLICATE_OUTPUT' && e.name === 'dup')).toBe(
      true
    );
  });

  it('rejects direct self-cycles and multi-line cycles', () => {
    const selfCycle = parseFlow('@claude improve {a} -> a');
    expect(validateFlow(selfCycle.lines).some((e) => e.code === 'CYCLE')).toBe(true);

    const multiCycle = parseFlow(`
@claude step 1 {c} -> a
@gemini step 2 {a} -> b
@chatgpt step 3 {b} -> c
`);
    expect(validateFlow(multiCycle.lines).some((e) => e.code === 'CYCLE')).toBe(true);
  });

  it('rejects unavailable tools per site config', () => {
    const { lines } = parseFlow(`
@claude:video make a movie -> v1
@gemini:video make a movie -> v2
`);
    const errors = validateFlow(lines, {
      availableTools: {
        claude: ['artifacts'],
        chatgpt: ['image'],
        gemini: ['image', 'video', 'audio', 'research'],
        grok: ['image'],
      },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('UNAVAILABLE_TOOL');
    expect(errors[0]?.name).toBe('claude:video');
  });

  it('rejects {input} when no input is attached', () => {
    const { lines } = parseFlow('@claude audit {input} -> a');
    const errors = validateFlow(lines, { hasInput: false });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('MISSING_INPUT');
  });
});

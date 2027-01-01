import { describe, expect, it } from 'vitest';
import {
  buildTeamDiscussionPrompt,
  buildTeamExecutionPrompt,
  buildTeamPlanPrompt,
  buildTeamSynthesisPrompt,
  createTeamWorkflow,
  expandCouncilMode,
  getActiveTeamModels,
  parseFlow,
  parseTeamPlan,
  validateFlow,
} from '../../src/core/index.js';

describe('1-click Modes & Self-Organizing Team Workflow', () => {
  it('expands Council mode into a valid parallel flow with Claude synthesis', () => {
    const models = getActiveTeamModels(true);
    expect(models).toEqual(['claude', 'chatgpt', 'gemini']);

    const flowText = expandCouncilMode('Is ySense worth using?', models, false);
    const parsed = parseFlow(flowText);
    const errors = validateFlow(parsed.lines, {
      hasInput: false,
    });
    expect(errors).toEqual([]);
    expect(parsed.lines).toHaveLength(4);
    expect(parsed.lines[3]!.references).toEqual([
      'c_claude',
      'c_chatgpt',
      'c_gemini',
    ]);
  });

  it('includes {input} in Council mode when input text is attached', () => {
    const flowText = expandCouncilMode('Review this resume', ['claude', 'chatgpt'], true);
    expect(flowText).toContain('{input}');
  });

  it('parses fenced JSON work splits and filters out unknown or duplicate models', () => {
    const reply = [
      'Here is the work split:',
      '```json',
      '[',
      '  { "model": "gemini", "role": "Market Researcher", "task": "Check India pricing benchmarks" },',
      '  { "model": "chatgpt", "role": "Positioning", "task": "Draft landing page value prop" },',
      '  { "model": "unknown_ai", "role": "Fake", "task": "Should be ignored" },',
      '  { "model": "claude", "role": "Unit Economics", "task": "Model SaaS vs extension margins" }',
      ']',
      '```',
    ].join('\n');

    const assignments = parseTeamPlan(
      reply,
      ['claude', 'chatgpt', 'gemini'],
      'Compare SaaS vs Chrome extension'
    );
    expect(assignments).toHaveLength(3);
    expect(assignments.map((a) => a.model)).toEqual(['gemini', 'chatgpt', 'claude']);
    expect(assignments[0]!.role).toBe('Market Researcher');
  });

  it('falls back to sensible default role assignments if planning reply is malformed', () => {
    const assignments = parseTeamPlan(
      'Sorry I forgot to output JSON!',
      ['claude', 'chatgpt', 'gemini'],
      'Launch a micro-SaaS'
    );
    expect(assignments).toHaveLength(3);
    expect(assignments.map((a) => a.model)).toEqual(['claude', 'chatgpt', 'gemini']);
    expect(assignments.every((a) => a.task.includes('Launch a micro-SaaS'))).toBe(true);
  });

  it('builds team plan, execution, discussion (excluding self), and synthesis prompts', () => {
    const state = createTeamWorkflow('Build a launch plan', ['claude', 'chatgpt', 'gemini']);
    expect(state.stage).toBe('planning');
    expect(state.lead).toBe('claude');

    const planPrompt = buildTeamPlanPrompt(state.goal, state.participants);
    expect(planPrompt).toContain('```json');

    const assignments = parseTeamPlan('', state.participants, state.goal);
    const execPrompt = buildTeamExecutionPrompt(state.goal, assignments[0]!, assignments);
    expect(execPrompt).toContain('<-- YOU');

    const discussionPrompt = buildTeamDiscussionPrompt(state.goal, 'claude', {
      claude: 'Claude work',
      chatgpt: 'ChatGPT work',
      gemini: 'Gemini work',
    });
    expect(discussionPrompt).not.toContain('Claude work');
    expect(discussionPrompt).toContain('ChatGPT work');
    expect(discussionPrompt).toContain('Gemini work');

    const synthPrompt = buildTeamSynthesisPrompt(
      state.goal,
      { claude: 'Claude work', chatgpt: 'ChatGPT work' },
      { claude: 'Critique A', chatgpt: 'Critique B' }
    );
    expect(synthPrompt).toContain('Claude work');
    expect(synthPrompt).toContain('Critique B');
  });
});

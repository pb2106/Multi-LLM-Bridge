import { describe, expect, it } from 'vitest';
import {
  buildStepsFromLines,
  createEmptyHandoff,
  ExecutionState,
  expandPresetCommand,
  extractDraftFlowForReview,
  FlowScheduler,
  formatHandoffBrief,
  parseFlow,
  updateHandoffLastReply,
  validateFlow,
} from '../../src/core/index.js';
import { FakeStepExecutor } from '../../src/fake-adapter/index.js';

describe('Milestone 6: Presets, Handoff, Session Preamble, and Reassign with Brief', () => {
  it('expands /audit and /brainstorm into valid DAG flows and never auto-triggers on normal prose', () => {
    expect(expandPresetCommand('please audit my code')).toBeNull();
    expect(expandPresetCommand('brainstorm ideas for me')).toBeNull();

    const audit = expandPresetCommand('/audit my auth handler');
    expect(audit).not.toBeNull();
    const parsedAudit = parseFlow(audit!.flowText);
    expect(parsedAudit.errors).toEqual([]);
    expect(validateFlow(parsedAudit.lines)).toEqual([]);

    const brainstorm = expandPresetCommand('/brainstorm local-first note app');
    expect(brainstorm).not.toBeNull();
    const parsedBrainstorm = parseFlow(brainstorm!.flowText);
    expect(parsedBrainstorm.errors).toEqual([]);
    expect(validateFlow(parsedBrainstorm.lines)).toEqual([]);
  });

  it('extracts drafted flow lines from /flow reply for user review', () => {
    const draft = expandPresetCommand('/flow compare Claude and Gemini on SQL');
    expect(draft?.isFlowDraftPrompt).toBe(true);

    const modelReply =
      'Here are the flow lines:\n```text\n@claude explain SQL joins -> a\n@gemini explain SQL joins -> b\n@claude compare {a} {b}\n```';
    const extracted = extractDraftFlowForReview(modelReply);
    const parsed = parseFlow(extracted);
    expect(parsed.errors).toEqual([]);
    expect(parsed.lines).toHaveLength(3);
  });

  it('formats and updates ProjectHandoff cleanly', () => {
    let ho = createEmptyHandoff(1000);
    ho.goal = 'Build Multi-LLM Bridge';
    ho.decisions = '- Manifest V3\n- Fill-only default';
    ho = updateHandoffLastReply(ho, 'claude', 'All tests pass.', 2000);

    const brief = formatHandoffBrief(ho);
    expect(brief).toContain('## Project Handoff Brief');
    expect(brief).toContain('Build Multi-LLM Bridge');
    expect(brief).toContain('[Claude]\nAll tests pass.');
  });

  it('prepends session preamble ONLY on the first message per model in a session', async () => {
    const { lines } = parseFlow(`
@claude first msg -> a
@claude second msg {a}
@gemini hello
`);
    const state: ExecutionState = {
      sessionId: 'sess-p',
      runId: 'run-p',
      steps: buildStepsFromLines(lines, 'run-p', 1000),
      outputs: {},
      briefedModels: [],
      stopped: false,
      updatedAt: 1000,
    };

    const executor = new FakeStepExecutor({ defaultDelayMs: 5 });
    const scheduler = new FlowScheduler(state, {
      executor,
      settings: {
        sendMode: 'auto',
        sessionPreambleEnabled: true,
        sessionPreamble: 'PREAMBLE_MARKER',
      },
    });

    await scheduler.start();

    const claudeCalls = executor.fillCalls.filter((c) => c.model === 'claude');
    const geminiCalls = executor.fillCalls.filter((c) => c.model === 'gemini');
    expect(claudeCalls).toHaveLength(2);
    expect(claudeCalls[0]!.prompt).toContain('PREAMBLE_MARKER');
    expect(claudeCalls[1]!.prompt).not.toContain('PREAMBLE_MARKER');
    expect(geminiCalls[0]!.prompt).toContain('PREAMBLE_MARKER');
  });

  it('prepends handoff brief when reassigning a rate-limited step to another model', async () => {
    const { lines } = parseFlow('@claude write summary -> a');
    const state: ExecutionState = {
      sessionId: 'sess-r',
      runId: 'run-r',
      steps: buildStepsFromLines(lines, 'run-r', 1000),
      outputs: {},
      briefedModels: [],
      stopped: false,
      updatedAt: 1000,
    };

    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.model === 'claude') {
          return {
            kind: 'reply_error',
            error: { reason: 'rate_limit', message: 'Limit reached' },
          };
        }
        return { kind: 'reply', reply: { text: 'gemini summary' } };
      },
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto', sessionPreambleEnabled: false },
    });

    await scheduler.start();
    expect(scheduler.getState().steps[0]?.pauseReason).toBe('rate_limit');

    scheduler.reassignStep(
      state.steps[0]!.id,
      'gemini',
      '## Project Handoff Brief\n**Goal:** Ship extension'
    );
    await scheduler.waitUntilIdle();

    const geminiCall = executor.fillCalls.find((c) => c.model === 'gemini');
    expect(geminiCall?.prompt).toContain('## Project Handoff Brief');
    expect(scheduler.getState().steps[0]?.status).toBe('done');
  });
});

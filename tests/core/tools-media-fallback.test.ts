import { describe, expect, it } from 'vitest';
import {
  buildStepsFromLines,
  ExecutionState,
  FlowScheduler,
  parseFlow,
} from '../../src/core/index.js';
import { FakeStepExecutor } from '../../src/fake-adapter/index.js';

describe('Milestone 8 & 9: Grok->ChatGPT auto-fallback and native tools/media', () => {
  it('automatically falls back from Grok to ChatGPT when grokFallbackToChatGPT is enabled', async () => {
    const { lines } = parseFlow('@roast roast this idea -> r\n@claude summarize {r}');
    const state: ExecutionState = {
      sessionId: 'sess-gf',
      runId: 'run-gf',
      steps: buildStepsFromLines(lines, 'run-gf', 1000),
      outputs: {},
      briefedModels: [],
      stopped: false,
      updatedAt: 1000,
    };

    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.model === 'grok') {
          return {
            kind: 'fill_error',
            error: { reason: 'missing_selector', message: 'Grok textarea not found' },
          };
        }
        return { kind: 'reply', reply: { text: `reply-from-${step.model}` } };
      },
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: {
        sendMode: 'auto',
        grokFallbackToChatGPT: true,
        sessionPreambleEnabled: false,
      },
    });

    await scheduler.start();
    const finalState = scheduler.getState();

    expect(finalState.steps[0]?.model).toBe('chatgpt');
    expect(finalState.steps[0]?.status).toBe('done');
    expect(finalState.steps[0]?.reply).toBe('reply-from-chatgpt');
    expect(finalState.steps[1]?.status).toBe('done');
    expect(finalState.steps[1]?.resolvedPrompt).toBe('summarize reply-from-chatgpt');
  });

  it('pauses tool steps for manual tool confirmation and downstream steps for media attachment', async () => {
    const { lines } = parseFlow(`
@gemini:video create a 5s ocean clip -> vid
@claude write a caption for {vid}
`);
    const state: ExecutionState = {
      sessionId: 'sess-tm',
      runId: 'run-tm',
      steps: buildStepsFromLines(lines, 'run-tm', 1000),
      outputs: {},
      briefedModels: [],
      stopped: false,
      updatedAt: 1000,
    };

    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.tool === 'video') {
          return {
            kind: 'reply',
            reply: {
              text: 'Video ready',
              media: [{ kind: 'video', label: 'ocean.mp4', tabUrl: 'https://gemini.google.com/app' }],
            },
          };
        }
        return { kind: 'reply', reply: { text: 'Waves at sunset.' } };
      },
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto', sessionPreambleEnabled: false },
    });

    await scheduler.start();
    expect(scheduler.getState().steps[0]?.pauseReason).toBe('tool_confirm');

    scheduler.confirmToolReady(state.steps[0]!.id);
    await scheduler.waitUntilIdle();

    expect(scheduler.getState().steps[0]?.status).toBe('done');
    expect(scheduler.getState().steps[0]?.media?.[0]?.kind).toBe('video');
    expect(scheduler.getState().steps[1]?.pauseReason).toBe('media_attach');

    scheduler.confirmMediaAttached(state.steps[1]!.id);
    await scheduler.waitUntilIdle();
    expect(scheduler.getState().steps[1]?.status).toBe('done');
  });
});

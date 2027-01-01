import { describe, expect, it } from 'vitest';
import {
  buildStepsFromLines,
  ExecutionState,
  FlowScheduler,
  makeStepPromptTag,
  parseFlow,
} from '../../src/core/index.js';
import { FakeStepExecutor } from '../../src/fake-adapter/index.js';

function createFlowState(flowText: string): ExecutionState {
  const { lines } = parseFlow(flowText);
  return {
    sessionId: 'sess-rec',
    runId: 'run-rec',
    steps: buildStepsFromLines(lines, 'run-rec', 1000),
    outputs: {},
    stopped: false,
    updatedAt: 1000,
  };
}

describe('Milestone 3: Persistence, crash recovery, and tab-close recovery', () => {
  it('survives service worker kill while a reply is still streaming without resending', async () => {
    const initial = createFlowState(`
@claude draft plan -> a
@claude refine {a}
`);

    // Simulate serialized state saved to chrome.storage.local mid-generation
    const step1 = initial.steps[0]!;
    step1.status = 'generating';
    step1.promptTag = makeStepPromptTag(step1.id);
    const persistedJson = JSON.stringify(initial);

    // Worker restarts and deserializes state
    const restored = JSON.parse(persistedJson) as ExecutionState;
    const executor = new FakeStepExecutor({
      defaultDelayMs: 15,
      responder: (step) => ({
        kind: 'reply',
        reply: { text: `done:${step.id}` },
        delayMs: 15,
      }),
    });

    // Tab still has prompt1 and is still streaming (done: false)
    executor.seedTabRecord('claude', {
      stepId: step1.id,
      promptTag: step1.promptTag,
      prompt: 'draft plan',
      done: false,
    });

    const scheduler = new FlowScheduler(restored, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.resumeFromCrash();

    const finalState = scheduler.getState();
    expect(finalState.steps[0]?.status).toBe('done');
    expect(finalState.steps[1]?.status).toBe('done');
    // Step 1 must NOT have been filled or sent again; only step 2 was filled/sent
    expect(executor.fillCalls.map((c) => c.stepId)).toEqual([initial.steps[1]!.id]);
    expect(executor.sendCalls.map((c) => c.stepId)).toEqual([initial.steps[1]!.id]);
  });

  it('pauses on tab close and recovers via checkAndRecoverStep() once tab is reopened without resending', async () => {
    const initial = createFlowState(`
@claude step 1 -> a
@claude step 2 {a}
`);

    const step1 = initial.steps[0]!;
    step1.status = 'generating';
    step1.promptTag = makeStepPromptTag(step1.id);

    const executor = new FakeStepExecutor({ defaultDelayMs: 10 });
    const scheduler = new FlowScheduler(initial, {
      executor,
      settings: { sendMode: 'auto' },
    });

    // Tab was closed -> checkAlreadySent returns found: false -> step pauses safely
    await scheduler.resumeFromCrash();
    expect(scheduler.getState().steps[0]?.status).toBe('failed');
    expect(scheduler.getState().steps[0]?.pauseReason).toBe('manual_pause');
    expect(executor.fillCalls).toHaveLength(0);

    // User reopens the Claude chat tab where the reply actually finished!
    executor.seedTabRecord('claude', {
      stepId: step1.id,
      promptTag: step1.promptTag,
      prompt: 'step 1',
      done: true,
      reply: { text: 'recovered after reopening tab' },
    });

    const recovered = await scheduler.checkAndRecoverStep(step1.id);
    expect(recovered).toBe(true);
    await scheduler.waitUntilIdle();

    const finalState = scheduler.getState();
    expect(finalState.steps[0]?.status).toBe('done');
    expect(finalState.steps[0]?.reply).toBe('recovered after reopening tab');
    expect(finalState.steps[1]?.status).toBe('done');
    expect(finalState.steps[1]?.resolvedPrompt).toBe(
      'step 2 recovered after reopening tab'
    );
    // Step 1 was never resent
    expect(executor.fillCalls.map((c) => c.stepId)).toEqual([initial.steps[1]!.id]);
  });

  it('recovers from tab close via manual paste or retry and unblocks downstream steps', async () => {
    const initial = createFlowState(`
@claude step 1 -> a
@claude step 2 {a}
`);

    let failOnce = true;
    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.id === initial.steps[0]!.id && failOnce) {
          failOnce = false;
          return {
            kind: 'reply_error',
            error: { reason: 'manual_pause', message: 'Tab closed' },
          };
        }
        return { kind: 'reply', reply: { text: `ok-${step.id}` } };
      },
    });

    const scheduler = new FlowScheduler(initial, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.start();
    expect(scheduler.getState().steps[0]?.status).toBe('failed');
    expect(scheduler.getState().steps[1]?.status).toBe('waiting');

    // Retry step 1 -> both steps complete
    scheduler.retryStep(initial.steps[0]!.id);
    await scheduler.waitUntilIdle();
    expect(scheduler.getState().steps.every((s) => s.status === 'done')).toBe(true);
  });
});

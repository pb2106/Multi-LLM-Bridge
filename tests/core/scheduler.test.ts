import { describe, expect, it } from 'vitest';
import {
  buildStepsFromLines,
  ExecutionState,
  FlowScheduler,
  makeStepPromptTag,
  parseFlow,
  validateFlow,
} from '../../src/core/index.js';
import { FakeStepExecutor } from '../../src/fake-adapter/index.js';

function createInitialState(
  flowText: string,
  options: { inputText?: string; existingOutputs?: ExecutionState['outputs'] } = {}
): ExecutionState {
  const { lines, errors: parseErrors } = parseFlow(flowText);
  expect(parseErrors).toEqual([]);
  const valErrors = validateFlow(lines, {
    existingSessionNames: Object.keys(options.existingOutputs ?? {}),
    hasInput: options.inputText !== undefined,
  });
  expect(valErrors).toEqual([]);

  return {
    sessionId: 'sess-1',
    runId: 'run-1',
    inputText: options.inputText,
    steps: buildStepsFromLines(lines, 'run-1', 1000),
    outputs: options.existingOutputs ?? {},
    stopped: false,
    updatedAt: 1000,
  };
}

describe('FlowScheduler with FakeStepExecutor', () => {
  it('runs independent lines in parallel, serializes per site, and passes named outputs', async () => {
    const state = createInitialState(
      `
@claude audit this: {input} -> a
@gemini audit this: {input} -> c
@chatgpt poke holes in {a} -> b
@claude compare {a} {b} {c}
`,
      { inputText: 'my code' }
    );

    const executor = new FakeStepExecutor({
      defaultDelayMs: 25,
      responder: (step) => ({
        kind: 'reply',
        reply: { text: `${step.model}:${step.outputName ?? 'final'}` },
        delayMs: 25,
      }),
    });

    const snapshots: ExecutionState[] = [];
    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto' },
      onStateChange: (s) => snapshots.push(s),
    });

    await scheduler.start();

    const finalState = scheduler.getState();
    expect(finalState.steps.every((s) => s.status === 'done')).toBe(true);
    // Claude and Gemini should have run concurrently
    expect(executor.maxTotalConcurrent).toBeGreaterThanOrEqual(2);
    // No site ever has >1 prompt in flight
    for (const count of executor.maxConcurrentByModel.values()) {
      expect(count).toBeLessThanOrEqual(1);
    }
    // Final Claude step received resolved {a}, {b}, {c}
    const finalStep = finalState.steps[3]!;
    expect(finalStep.resolvedPrompt).toBe('compare claude:a chatgpt:b gemini:c');
    // Every state transition was emitted for persistence
    expect(snapshots.length).toBeGreaterThan(finalState.steps.length);
  });

  it('enforces one queue per site when multiple independent lines target the same model', async () => {
    const state = createInitialState(`
@claude task 1 -> a
@claude task 2 -> b
@claude task 3 -> c
`);
    const executor = new FakeStepExecutor({ defaultDelayMs: 20 });
    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.start();
    expect(executor.maxConcurrentByModel.get('claude')).toBe(1);
    expect(scheduler.getState().steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('supports fill-only mode (default) without calling send()', async () => {
    const state = createInitialState('@claude hello -> a');
    let schedulerRef: FlowScheduler | null = null;

    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      requireManualSendTrigger: true,
      onGenerating: (stepId) => schedulerRef?.markGenerating(stepId),
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'fill_only' },
    });
    schedulerRef = scheduler;

    const runPromise = scheduler.start();
    // Wait a tick for fill() to complete
    await new Promise((r) => setTimeout(r, 15));

    const midState = scheduler.getState();
    expect(executor.fillCalls).toHaveLength(1);
    expect(executor.sendCalls).toHaveLength(0);
    expect(midState.steps[0]?.status).toBe('sending');
    expect(midState.steps[0]?.paused).toBe(true);
    expect(midState.steps[0]?.pauseReason).toBe('fill_only_confirm');

    // User clicks Send in the tab
    executor.simulateUserSend(midState.steps[0]!.id);
    await runPromise;

    const endState = scheduler.getState();
    expect(endState.steps[0]?.status).toBe('done');
    expect(executor.sendCalls).toHaveLength(0);
  });

  it('pauses on rate limit and supports Retry, Paste manually, Skip, and Reassign', async () => {
    const state = createInitialState(`
@claude step 1 -> a
@chatgpt step 2 {a} -> b
`);

    let failFirst = true;
    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.model === 'claude' && failFirst) {
          failFirst = false;
          return {
            kind: 'reply_error',
            error: { reason: 'rate_limit', message: 'Claude limit reached' },
          };
        }
        return { kind: 'reply', reply: { text: `ok-${step.model}` } };
      },
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.start();
    const paused = scheduler.getState();
    expect(paused.steps[0]?.status).toBe('failed');
    expect(paused.steps[0]?.pauseReason).toBe('rate_limit');
    expect(paused.steps[1]?.status).toBe('waiting');

    // Reassign step 1 to gemini -> completes both steps!
    scheduler.reassignStep(paused.steps[0]!.id, 'gemini');
    await scheduler.waitUntilIdle();

    const done = scheduler.getState();
    expect(done.steps[0]?.model).toBe('gemini');
    expect(done.steps[0]?.status).toBe('done');
    expect(done.steps[1]?.status).toBe('done');
    expect(done.steps[1]?.resolvedPrompt).toBe('step 2 ok-gemini');
  });

  it('pauses dependents when an upstream step is skipped, and supports manual paste', async () => {
    const state = createInitialState(`
@claude first -> a
@chatgpt second {a} -> b
@grok third {b}
`);
    const executor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.model === 'claude') {
          return { kind: 'reply', reply: { text: '' } }; // empty reply triggers pause
        }
        return { kind: 'reply', reply: { text: `reply-${step.model}` } };
      },
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.start();
    expect(scheduler.getState().steps[0]?.pauseReason).toBe('empty_reply');

    // Skip step 1 -> pauses step 2 and step 3
    scheduler.skipStep(state.steps[0]!.id);
    const afterSkip = scheduler.getState();
    expect(afterSkip.steps[0]?.status).toBe('skipped');
    expect(afterSkip.steps[1]?.pauseReason).toBe('dependency_skipped');
    expect(afterSkip.steps[2]?.pauseReason).toBe('dependency_skipped');

    // Now test Paste manually on a fresh scheduler
    const state2 = createInitialState(`
@claude first -> a
@chatgpt second {a}
`);
    const scheduler2 = new FlowScheduler(state2, {
      executor,
      settings: { sendMode: 'auto' },
    });
    await scheduler2.start();
    expect(scheduler2.getState().steps[0]?.pauseReason).toBe('empty_reply');

    scheduler2.pasteManualReply(state2.steps[0]!.id, 'manual claude answer');
    await scheduler2.waitUntilIdle();
    const afterPaste = scheduler2.getState();
    expect(afterPaste.steps[0]?.status).toBe('done');
    expect(afterPaste.steps[1]?.status).toBe('done');
    expect(afterPaste.steps[1]?.resolvedPrompt).toBe('second manual claude answer');
  });

  it('edits a reply and reruns ONLY downstream dependents', async () => {
    const state = createInitialState(`
@claude branch A -> a
@gemini branch B -> b
@chatgpt combine {a} {b}
`);
    const executor = new FakeStepExecutor({ defaultDelayMs: 5 });
    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.start();
    expect(executor.fillCalls).toHaveLength(3);

    const claudeStepId = state.steps[0]!.id;
    scheduler.editAndRerunFrom(claudeStepId, 'EDITED_CLAUDE_REPLY');
    await scheduler.waitUntilIdle();

    // Only chatgpt (the dependent) should have been re-executed (total fillCalls = 4)
    expect(executor.fillCalls).toHaveLength(4);
    expect(executor.fillCalls[3]?.model).toBe('chatgpt');

    const finalState = scheduler.getState();
    expect(finalState.steps[0]?.editedReply).toBe('EDITED_CLAUDE_REPLY');
    expect(finalState.steps[2]?.resolvedPrompt).toContain('EDITED_CLAUDE_REPLY');
  });

  it('pauses on prompt length overflow, tool confirmation, and media attachment', async () => {
    // 1. Prompt too long
    const longState = createInitialState('@claude this prompt is way too long -> a');
    const executor = new FakeStepExecutor({ defaultDelayMs: 5 });
    const scheduler = new FlowScheduler(longState, {
      executor,
      settings: { sendMode: 'auto', maxPromptLength: 20 },
    });
    await scheduler.start();
    expect(scheduler.getState().steps[0]?.pauseReason).toBe('prompt_too_long');
    expect(executor.fillCalls).toHaveLength(0);

    scheduler.confirmOverLimit(longState.steps[0]!.id);
    await scheduler.waitUntilIdle();
    expect(scheduler.getState().steps[0]?.status).toBe('done');

    // 2. Tool confirmation + media attachment for downstream step
    const toolState = createInitialState(`
@chatgpt:image draw a cat -> img
@claude describe {img}
`);
    const mediaExecutor = new FakeStepExecutor({
      defaultDelayMs: 5,
      responder: (step) => {
        if (step.tool === 'image') {
          return {
            kind: 'reply',
            reply: {
              text: 'Generated image',
              media: [{ kind: 'image', label: 'cat.png', url: 'https://chatgpt.com/img/1' }],
            },
          };
        }
        return { kind: 'reply', reply: { text: 'Nice cat' } };
      },
    });
    const mediaScheduler = new FlowScheduler(toolState, {
      executor: mediaExecutor,
      settings: { sendMode: 'auto' },
    });

    await mediaScheduler.start();
    expect(mediaScheduler.getState().steps[0]?.pauseReason).toBe('tool_confirm');

    mediaScheduler.confirmToolReady(toolState.steps[0]!.id);
    await mediaScheduler.waitUntilIdle();
    expect(mediaScheduler.getState().steps[0]?.status).toBe('done');
    // Downstream step must pause until user attaches downloaded media file
    expect(mediaScheduler.getState().steps[1]?.pauseReason).toBe('media_attach');

    mediaScheduler.confirmMediaAttached(toolState.steps[1]!.id);
    await mediaScheduler.waitUntilIdle();
    expect(mediaScheduler.getState().steps[1]?.status).toBe('done');
  });

  it('recovers from a service worker crash without resending prompts', async () => {
    const state = createInitialState(`
@claude step 1 -> a
@gemini step 2 -> b
@chatgpt step 3 {a} {b}
`);
    // Simulate persisted state mid-run when worker died:
    // - claude was generating and already finished in the tab
    // - gemini was generating and prompt was lost (tab closed)
    const claudeStep = state.steps[0]!;
    claudeStep.status = 'generating';
    claudeStep.promptTag = makeStepPromptTag(claudeStep.id);

    const geminiStep = state.steps[1]!;
    geminiStep.status = 'generating';
    geminiStep.promptTag = makeStepPromptTag(geminiStep.id);

    const executor = new FakeStepExecutor({ defaultDelayMs: 5 });
    executor.seedTabRecord('claude', {
      stepId: claudeStep.id,
      promptTag: claudeStep.promptTag,
      prompt: 'step 1',
      done: true,
      reply: { text: 'recovered claude reply' },
    });

    const scheduler = new FlowScheduler(state, {
      executor,
      settings: { sendMode: 'auto' },
    });

    await scheduler.resumeFromCrash();

    // Neither claude nor gemini should have been resent automatically!
    expect(executor.fillCalls).toHaveLength(0);
    expect(executor.sendCalls).toHaveLength(0);
    expect(executor.checkCalls).toHaveLength(2);

    const resumed = scheduler.getState();
    expect(resumed.steps[0]?.status).toBe('done');
    expect(resumed.steps[0]?.reply).toBe('recovered claude reply');
    expect(resumed.steps[1]?.status).toBe('failed');
    expect(resumed.steps[1]?.pauseReason).toBe('manual_pause');
    expect(resumed.steps[2]?.status).toBe('waiting');
  });
});

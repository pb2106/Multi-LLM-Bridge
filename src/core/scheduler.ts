import { getDownstreamStepIds, hasMediaReference } from './graph.js';
import {
  checkPromptLength,
  makeStepPromptTag,
  resolvePrompt,
  tagPromptWithStepId,
} from './prompts.js';
import {
  DEFAULT_SCHEDULER_SETTINGS,
  ExecutionState,
  MediaItem,
  ModelId,
  OutputEntry,
  PauseReason,
  SchedulerSettings,
  Step,
  StepExecutor,
} from './types.js';

export type StateListener = (state: ExecutionState) => void;

export interface SchedulerOptions {
  executor: StepExecutor;
  settings?: Partial<SchedulerSettings>;
  onStateChange?: StateListener;
  now?: () => number;
}

function cloneState(state: ExecutionState): ExecutionState {
  return JSON.parse(JSON.stringify(state)) as ExecutionState;
}

export class FlowScheduler {
  private state: ExecutionState;
  private settings: SchedulerSettings;
  private readonly executor: StepExecutor;
  private readonly listeners = new Set<StateListener>();
  private readonly now: () => number;

  private readonly activeByModel = new Map<ModelId, string>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly confirmedOverLimit = new Set<string>();
  private readonly confirmedTool = new Set<string>();
  private readonly confirmedMedia = new Set<string>();
  private readonly runningPromises = new Set<Promise<void>>();

  constructor(initialState: ExecutionState, options: SchedulerOptions) {
    this.state = cloneState(initialState);
    this.executor = options.executor;
    this.settings = {
      ...DEFAULT_SCHEDULER_SETTINGS,
      ...options.settings,
    };
    this.now = options.now ?? (() => Date.now());
    if (options.onStateChange) {
      this.listeners.add(options.onStateChange);
    }
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getState(): ExecutionState {
    return cloneState(this.state);
  }

  public updateSettings(partial: Partial<SchedulerSettings>): void {
    this.settings = { ...this.settings, ...partial };
  }

  private emit(): void {
    this.state.updatedAt = this.now();
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private getStep(stepId: string): Step | undefined {
    return this.state.steps.find((s) => s.id === stepId);
  }

  /**
   * Starts scheduling all ready steps. Resolves once no more steps can make progress
   * (either all finished, or remaining steps are paused/failed/stopped).
   */
  public async start(): Promise<void> {
    this.state.stopped = false;
    this.tick();
    await this.waitUntilIdle();
  }

  /**
   * Resumes a persisted ExecutionState after a service worker restart or crash.
   * Checks tabs for any steps that were `sending` or `generating` before ever resending.
   */
  public async resumeFromCrash(): Promise<void> {
    this.state.stopped = false;
    const inFlightSteps = this.state.steps.filter(
      (s) => s.status === 'sending' || s.status === 'generating'
    );

    for (const step of inFlightSteps) {
      const promptTag = step.promptTag ?? makeStepPromptTag(step.id);
      const check = await this.executor.checkAlreadySent(
        step.model,
        step.id,
        promptTag
      );

      if (check.error) {
        this.pauseStepWithError(step, check.error.reason, check.error.message);
        continue;
      }

      if (check.found && check.done && check.reply) {
        this.completeStepWithReply(step, check.reply.text, check.reply.media, check.reply.truncated);
        continue;
      }

      if (check.found && !check.done) {
        // Still generating in the tab — attach listener without resending!
        this.activeByModel.set(step.model, step.id);
        step.status = 'generating';
        step.paused = false;
        step.pauseReason = undefined;
        step.updatedAt = this.now();
        this.emit();

        const p = this.awaitReplyAndFinalize(step).finally(() => {
          this.runningPromises.delete(p);
        });
        this.runningPromises.add(p);
        continue;
      }

      // Not found in the tab: never resend automatically after a crash
      this.pauseStepWithError(
        step,
        'manual_pause',
        'Step was interrupted before completion and prompt was not found in the tab. Choose Retry or Paste manually.'
      );
    }

    this.tick();
    await this.waitUntilIdle();
  }

  /**
   * Checks whether a paused/failed step's prompt is present in the tab
   * (e.g. after reopening a tab or recovering from a disconnect) without resending.
   */
  public async checkAndRecoverStep(stepId: string): Promise<boolean> {
    const step = this.getStep(stepId);
    if (!step) return false;

    const promptTag = step.promptTag ?? makeStepPromptTag(step.id);
    const check = await this.executor.checkAlreadySent(
      step.model,
      step.id,
      promptTag
    );

    if (check.error) {
      this.pauseStepWithError(step, check.error.reason, check.error.message);
      return false;
    }

    if (check.found && check.done && check.reply) {
      this.completeStepWithReply(
        step,
        check.reply.text,
        check.reply.media,
        check.reply.truncated
      );
      this.state.stopped = false;
      this.tick();
      return true;
    }

    if (check.found && !check.done) {
      this.cancelStepIfActive(step.id);
      this.activeByModel.set(step.model, step.id);
      step.status = 'generating';
      step.paused = false;
      step.pauseReason = undefined;
      step.error = undefined;
      step.updatedAt = this.now();
      this.state.stopped = false;
      this.emit();

      const p = this.awaitReplyAndFinalize(step).finally(() => {
        this.runningPromises.delete(p);
      });
      this.runningPromises.add(p);
      return true;
    }

    return false;
  }

  public async waitUntilIdle(): Promise<void> {
    while (this.runningPromises.size > 0) {
      await Promise.all(Array.from(this.runningPromises));
    }
  }

  /**
   * Called by an adapter (or UI) when it detects generation has started
   * (e.g., user clicked Send in fill-only mode and the stop button appeared).
   */
  public markGenerating(stepId: string): void {
    const step = this.getStep(stepId);
    if (!step || step.status !== 'sending') return;
    step.status = 'generating';
    step.paused = false;
    step.pauseReason = undefined;
    step.updatedAt = this.now();
    this.emit();
  }

  public confirmOverLimit(stepId: string): void {
    const step = this.getStep(stepId);
    if (!step || step.pauseReason !== 'prompt_too_long') return;
    this.confirmedOverLimit.add(stepId);
    step.paused = false;
    step.pauseReason = undefined;
    step.error = undefined;
    step.status = 'waiting';
    step.updatedAt = this.now();
    this.emit();
    this.tick();
  }

  public confirmToolReady(stepId: string): void {
    const step = this.getStep(stepId);
    if (!step || step.pauseReason !== 'tool_confirm') return;
    this.confirmedTool.add(stepId);
    step.paused = false;
    step.pauseReason = undefined;
    step.status = 'waiting';
    step.updatedAt = this.now();
    this.emit();
    this.tick();
  }

  public confirmMediaAttached(stepId: string): void {
    const step = this.getStep(stepId);
    if (!step || step.pauseReason !== 'media_attach') return;
    this.confirmedMedia.add(stepId);
    step.paused = false;
    step.pauseReason = undefined;
    step.status = 'waiting';
    step.updatedAt = this.now();
    this.emit();
    this.tick();
  }

  public retryStep(stepId: string): void {
    const step = this.getStep(stepId);
    if (!step) return;
    this.cancelStepIfActive(stepId);
    step.status = 'waiting';
    step.paused = false;
    step.pauseReason = undefined;
    step.error = undefined;
    step.updatedAt = this.now();
    this.state.stopped = false;
    this.emit();
    this.tick();
  }

  public pasteManualReply(stepId: string, text: string, media?: MediaItem[]): void {
    const step = this.getStep(stepId);
    if (!step) return;
    this.cancelStepIfActive(stepId);
    this.completeStepWithReply(step, text, media, false);
    this.state.stopped = false;
    this.tick();
  }

  public skipStep(stepId: string): void {
    const step = this.getStep(stepId);
    if (!step) return;
    this.cancelStepIfActive(stepId);
    step.status = 'skipped';
    step.paused = false;
    step.pauseReason = undefined;
    step.updatedAt = this.now();

    // Pause all transitive dependents
    const downstreamIds = getDownstreamStepIds(this.state.steps, stepId);
    for (const depId of downstreamIds) {
      const depStep = this.getStep(depId);
      if (depStep && depStep.status === 'waiting') {
        depStep.paused = true;
        depStep.pauseReason = 'dependency_skipped';
        depStep.error = `Upstream step "${stepId}" was skipped.`;
        depStep.updatedAt = this.now();
      }
    }

    this.emit();
    this.tick();
  }

  public reassignStep(
    stepId: string,
    newModel: ModelId,
    handoffBrief?: string
  ): void {
    const step = this.getStep(stepId);
    if (!step) return;
    this.cancelStepIfActive(stepId);
    step.model = newModel;
    if (handoffBrief && handoffBrief.trim()) {
      step.rawTemplate = `${handoffBrief.trim()}\n\n---\n\n${step.rawTemplate}`;
    }
    step.status = 'waiting';
    step.paused = false;
    step.pauseReason = undefined;
    step.error = undefined;
    step.updatedAt = this.now();
    this.state.stopped = false;
    this.emit();
    this.tick();
  }

  /**
   * Edits a completed step's reply and reruns ONLY its downstream dependent steps.
   */
  public editAndRerunFrom(stepId: string, newReply: string): void {
    const step = this.getStep(stepId);
    if (!step) return;

    step.editedReply = newReply;
    step.reply = newReply;
    step.status = 'done';
    step.paused = false;
    step.pauseReason = undefined;
    step.error = undefined;
    step.updatedAt = this.now();

    if (step.outputName) {
      this.upsertOutput(step.outputName, {
        model: step.model,
        stepId: step.id,
        text: newReply,
        media: step.media,
      });
    }

    const downstreamIds = getDownstreamStepIds(this.state.steps, stepId);
    for (const downId of downstreamIds) {
      const downStep = this.getStep(downId);
      if (!downStep) continue;
      this.cancelStepIfActive(downId);
      if (downStep.outputName) {
        this.removeOutputForStep(downStep.outputName, downStep.id);
      }
      downStep.status = 'waiting';
      downStep.paused = false;
      downStep.pauseReason = undefined;
      downStep.error = undefined;
      downStep.reply = undefined;
      downStep.editedReply = undefined;
      downStep.media = undefined;
      downStep.resolvedPrompt = undefined;
      downStep.updatedAt = this.now();
    }

    this.state.stopped = false;
    this.emit();
    this.tick();
  }

  public stopAll(): void {
    this.state.stopped = true;
    for (const [stepId, controller] of this.abortControllers.entries()) {
      controller.abort();
      const step = this.getStep(stepId);
      if (step && (step.status === 'sending' || step.status === 'generating')) {
        step.paused = true;
        step.pauseReason = 'manual_pause';
        step.error = 'Stopped by user.';
        step.updatedAt = this.now();
      }
    }
    this.abortControllers.clear();
    this.activeByModel.clear();
    this.emit();
  }

  private cancelStepIfActive(stepId: string): void {
    const controller = this.abortControllers.get(stepId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(stepId);
    }
    for (const [model, activeId] of this.activeByModel.entries()) {
      if (activeId === stepId) {
        this.activeByModel.delete(model);
      }
    }
  }

  private areDependenciesDone(step: Step): boolean {
    for (const depId of step.dependencies) {
      const dep = this.getStep(depId);
      if (!dep || dep.status !== 'done') {
        return false;
      }
    }
    return true;
  }

  private tick(): void {
    if (this.state.stopped) return;

    for (const step of this.state.steps) {
      if (step.status !== 'waiting' || step.paused) continue;
      if (this.activeByModel.has(step.model)) continue;
      if (!this.areDependenciesDone(step)) continue;

      // Check tool confirmation (v1: user enables tool in tab first)
      if (step.tool && !this.confirmedTool.has(step.id)) {
        step.paused = true;
        step.pauseReason = 'tool_confirm';
        step.updatedAt = this.now();
        this.emit();
        continue;
      }

      // Check media attachment requirement for downstream media references
      if (
        hasMediaReference(step, this.state.outputs) &&
        !this.confirmedMedia.has(step.id)
      ) {
        step.paused = true;
        step.pauseReason = 'media_attach';
        step.updatedAt = this.now();
        this.emit();
        continue;
      }

      // Resolve prompt and check length (never truncate silently)
      const resolved = resolvePrompt(
        step.rawTemplate,
        this.state.outputs,
        this.state.inputText
      );
      const briefed = this.state.briefedModels ?? [];
      const shouldPrependPreamble =
        this.settings.sessionPreambleEnabled &&
        this.settings.sessionPreamble.trim().length > 0 &&
        !briefed.includes(step.model);
      const withPreamble = shouldPrependPreamble
        ? `${this.settings.sessionPreamble.trim()}\n\n${resolved}`
        : resolved;
      const taggedPrompt = tagPromptWithStepId(withPreamble, step.id);
      const lengthCheck = checkPromptLength(
        taggedPrompt,
        this.settings.maxPromptLength
      );

      if (lengthCheck.tooLong && !this.confirmedOverLimit.has(step.id)) {
        step.resolvedPrompt = resolved;
        step.paused = true;
        step.pauseReason = 'prompt_too_long';
        step.error = `Prompt is ${lengthCheck.length} characters (limit: ${lengthCheck.limit}). Confirm to send anyway or edit.`;
        step.updatedAt = this.now();
        this.emit();
        continue;
      }

      // Reserve the site queue for this model and launch step
      this.activeByModel.set(step.model, step.id);
      step.resolvedPrompt = resolved;
      step.promptTag = makeStepPromptTag(step.id);

      const p = this.runStep(step, taggedPrompt, shouldPrependPreamble).finally(
        () => {
          this.runningPromises.delete(p);
        }
      );
      this.runningPromises.add(p);
    }
  }

  private async runStep(
    step: Step,
    taggedPrompt: string,
    usedPreamble: boolean
  ): Promise<void> {
    if (this.state.stopped) {
      this.releaseModel(step);
      return;
    }

    step.status = 'sending';
    step.paused = false;
    step.pauseReason = undefined;
    step.error = undefined;
    step.updatedAt = this.now();
    this.emit();

    const fillRes = await this.executor.fill(step.model, step, taggedPrompt);
    if (this.state.stopped) {
      this.releaseModel(step);
      return;
    }
    if (!fillRes.ok) {
      this.releaseModel(step);
      if (step.model === 'grok' && this.settings.grokFallbackToChatGPT) {
        step.model = 'chatgpt';
        step.status = 'waiting';
        step.paused = false;
        step.pauseReason = undefined;
        step.error = undefined;
        step.updatedAt = this.now();
        this.emit();
        this.tick();
        return;
      }
      this.pauseStepWithError(step, fillRes.error.reason, fillRes.error.message);
      this.tick();
      return;
    }

    if (usedPreamble) {
      const briefed = this.state.briefedModels ?? [];
      if (!briefed.includes(step.model)) {
        this.state.briefedModels = [...briefed, step.model];
      }
    }

    if (this.settings.sendMode === 'auto') {
      const sendRes = await this.executor.send(step.model, step);
      if (this.state.stopped) {
        this.releaseModel(step);
        return;
      }
      if (!sendRes.ok) {
        this.releaseModel(step);
        this.pauseStepWithError(step, sendRes.error.reason, sendRes.error.message);
        this.tick();
        return;
      }
      step.status = 'generating';
      step.paused = false;
      step.pauseReason = undefined;
      step.updatedAt = this.now();
      this.emit();
    } else {
      // Fill-only mode: input is filled; wait for user to press Send in the tab
      step.paused = true;
      step.pauseReason = 'fill_only_confirm';
      step.updatedAt = this.now();
      this.emit();
    }

    await this.awaitReplyAndFinalize(step);
  }

  private async awaitReplyAndFinalize(step: Step): Promise<void> {
    const controller = new AbortController();
    this.abortControllers.set(step.id, controller);

    try {
      const replyRes = await this.executor.waitForReply(
        step.model,
        step,
        controller.signal
      );

      if (this.state.stopped || controller.signal.aborted) {
        return;
      }

      this.releaseModel(step);

      if (!replyRes.ok) {
        this.pauseStepWithError(
          step,
          replyRes.error.reason,
          replyRes.error.message
        );
        this.tick();
        return;
      }

      this.completeStepWithReply(
        step,
        replyRes.reply.text,
        replyRes.reply.media,
        replyRes.reply.truncated
      );
      this.tick();
    } catch (err) {
      if (this.state.stopped || controller.signal.aborted) {
        return;
      }
      this.releaseModel(step);
      this.pauseStepWithError(
        step,
        'unknown_error',
        err instanceof Error ? err.message : String(err)
      );
      this.tick();
    } finally {
      this.abortControllers.delete(step.id);
    }
  }

  private releaseModel(step: Step): void {
    if (this.activeByModel.get(step.model) === step.id) {
      this.activeByModel.delete(step.model);
    }
  }

  private pauseStepWithError(
    step: Step,
    reason: PauseReason,
    message: string
  ): void {
    step.status = 'failed';
    step.paused = true;
    step.pauseReason = reason;
    step.error = message;
    step.updatedAt = this.now();
    this.emit();
  }

  private completeStepWithReply(
    step: Step,
    text: string,
    media?: MediaItem[],
    truncated?: boolean
  ): void {
    const hasMedia = Boolean(media && media.length > 0);
    if (!text.trim() && !hasMedia) {
      this.pauseStepWithError(
        step,
        'empty_reply',
        'Received an empty reply from the model.'
      );
      return;
    }

    if (truncated) {
      step.reply = text;
      step.media = media;
      this.pauseStepWithError(
        step,
        'truncated_reply',
        'Reply appears truncated. Choose Retry, Paste manually, or Skip.'
      );
      return;
    }

    step.reply = text;
    step.media = media;
    step.status = 'done';
    step.paused = false;
    step.pauseReason = undefined;
    step.error = undefined;
    step.updatedAt = this.now();

    if (step.outputName) {
      this.upsertOutput(step.outputName, {
        model: step.model,
        stepId: step.id,
        text,
        media,
      });
    }

    this.emit();
  }

  private upsertOutput(name: string, entry: OutputEntry): void {
    const existing = this.state.outputs[name] ?? [];
    const idx = existing.findIndex((e) => e.stepId === entry.stepId);
    if (idx >= 0) {
      existing[idx] = entry;
    } else {
      existing.push(entry);
    }
    this.state.outputs[name] = existing;
  }

  private removeOutputForStep(name: string, stepId: string): void {
    const existing = this.state.outputs[name];
    if (!existing) return;
    const filtered = existing.filter((e) => e.stepId !== stepId);
    if (filtered.length === 0) {
      delete this.state.outputs[name];
    } else {
      this.state.outputs[name] = filtered;
    }
  }
}

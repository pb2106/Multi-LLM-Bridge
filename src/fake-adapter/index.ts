import {
  AdapterErrorResult,
  AdapterReplyResult,
  ModelId,
  Step,
  StepExecutor,
} from '../core/types.js';

export type FakeStepOutcome =
  | { kind: 'reply'; reply: AdapterReplyResult; delayMs?: number }
  | { kind: 'fill_error'; error: AdapterErrorResult }
  | { kind: 'send_error'; error: AdapterErrorResult }
  | { kind: 'reply_error'; error: AdapterErrorResult; delayMs?: number };

export interface FakeTabRecord {
  stepId: string;
  promptTag: string;
  prompt: string;
  done: boolean;
  reply?: AdapterReplyResult;
  error?: AdapterErrorResult;
}

export interface FakeAdapterOptions {
  /** Default delay in ms before returning a reply. */
  defaultDelayMs?: number;
  /** Custom outcome generator per step. */
  responder?: (step: Step, taggedPrompt: string, attempt: number) => FakeStepOutcome;
  /** If true, waitForReply waits until `simulateUserSend(stepId)` is called. */
  requireManualSendTrigger?: boolean;
  /** Optional hook called when generation starts. */
  onGenerating?: (stepId: string) => void;
}

export class FakeStepExecutor implements StepExecutor {
  private readonly defaultDelayMs: number;
  private readonly responder?: FakeAdapterOptions['responder'];
  private readonly requireManualSendTrigger: boolean;
  private readonly onGenerating?: (stepId: string) => void;

  public readonly fillCalls: Array<{ model: ModelId; stepId: string; prompt: string }> = [];
  public readonly sendCalls: Array<{ model: ModelId; stepId: string }> = [];
  public readonly checkCalls: Array<{ model: ModelId; stepId: string; promptTag: string }> = [];

  public readonly activeByModel = new Map<ModelId, number>();
  public readonly maxConcurrentByModel = new Map<ModelId, number>();
  public maxTotalConcurrent = 0;
  private currentTotalConcurrent = 0;

  private readonly attempts = new Map<string, number>();
  private readonly attemptOutcomes = new Map<string, FakeStepOutcome>();
  private readonly filledPrompts = new Map<string, string>();
  private readonly manualSendResolvers = new Map<string, () => void>();
  private readonly tabRecords = new Map<ModelId, FakeTabRecord[]>();

  constructor(options: FakeAdapterOptions = {}) {
    this.defaultDelayMs = options.defaultDelayMs ?? 10;
    this.responder = options.responder;
    this.requireManualSendTrigger = options.requireManualSendTrigger ?? false;
    this.onGenerating = options.onGenerating;
  }

  public seedTabRecord(model: ModelId, record: FakeTabRecord): void {
    const list = this.tabRecords.get(model) ?? [];
    list.push(record);
    this.tabRecords.set(model, list);
  }

  public simulateUserSend(stepId: string): void {
    const resolver = this.manualSendResolvers.get(stepId);
    if (resolver) {
      this.manualSendResolvers.delete(stepId);
      this.onGenerating?.(stepId);
      resolver();
    }
  }

  public async checkAlreadySent(
    model: ModelId,
    stepId: string,
    promptTag: string
  ): Promise<{
    found: boolean;
    done: boolean;
    reply?: AdapterReplyResult;
    error?: AdapterErrorResult;
  }> {
    this.checkCalls.push({ model, stepId, promptTag });
    const records = this.tabRecords.get(model) ?? [];
    const found = records.find((r) => r.promptTag === promptTag);
    if (!found) {
      return { found: false, done: false };
    }
    return {
      found: true,
      done: found.done,
      reply: found.reply,
      error: found.error,
    };
  }

  public async fill(
    model: ModelId,
    step: Step,
    taggedPrompt: string
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }> {
    const attempt = (this.attempts.get(step.id) ?? 0) + 1;
    this.attempts.set(step.id, attempt);
    this.fillCalls.push({ model, stepId: step.id, prompt: taggedPrompt });
    this.filledPrompts.set(step.id, taggedPrompt);

    const outcome = this.getOutcome(step, taggedPrompt, attempt);
    this.attemptOutcomes.set(step.id, outcome);
    if (outcome.kind === 'fill_error') {
      return { ok: false, error: outcome.error };
    }
    return { ok: true };
  }

  public async send(
    model: ModelId,
    step: Step
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }> {
    this.sendCalls.push({ model, stepId: step.id });
    const attempt = this.attempts.get(step.id) ?? 1;
    const prompt = this.filledPrompts.get(step.id) ?? step.resolvedPrompt ?? '';
    const outcome =
      this.attemptOutcomes.get(step.id) ?? this.getOutcome(step, prompt, attempt);
    if (outcome.kind === 'send_error') {
      return { ok: false, error: outcome.error };
    }
    return { ok: true };
  }

  public async waitForReply(
    model: ModelId,
    step: Step,
    signal: AbortSignal
  ): Promise<
    { ok: true; reply: AdapterReplyResult } | { ok: false; error: AdapterErrorResult }
  > {
    if (signal.aborted) {
      return { ok: false, error: { reason: 'manual_pause', message: 'Aborted' } };
    }

    // Track concurrency
    const prevModel = this.activeByModel.get(model) ?? 0;
    const nextModel = prevModel + 1;
    this.activeByModel.set(model, nextModel);
    this.maxConcurrentByModel.set(
      model,
      Math.max(this.maxConcurrentByModel.get(model) ?? 0, nextModel)
    );
    this.currentTotalConcurrent += 1;
    this.maxTotalConcurrent = Math.max(
      this.maxTotalConcurrent,
      this.currentTotalConcurrent
    );

    try {
      if (this.requireManualSendTrigger && step.status === 'sending') {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            this.manualSendResolvers.delete(step.id);
            reject(new Error('Aborted'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          this.manualSendResolvers.set(step.id, () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          });
        });
      }

      const attempt = this.attempts.get(step.id) ?? 1;
      const prompt = this.filledPrompts.get(step.id) ?? step.resolvedPrompt ?? '';
      const outcome =
        this.attemptOutcomes.get(step.id) ?? this.getOutcome(step, prompt, attempt);

      const delay =
        outcome.kind === 'reply' || outcome.kind === 'reply_error'
          ? (outcome.delayMs ?? this.defaultDelayMs)
          : this.defaultDelayMs;

      if (delay > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, delay);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new Error('Aborted'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });
      }

      if (outcome.kind === 'reply_error') {
        return { ok: false, error: outcome.error };
      }

      if (outcome.kind === 'reply') {
        this.seedTabRecord(model, {
          stepId: step.id,
          promptTag: step.promptTag ?? '',
          prompt,
          done: true,
          reply: outcome.reply,
        });
        return { ok: true, reply: outcome.reply };
      }

      return {
        ok: true,
        reply: { text: `Reply from ${model} for ${step.id}` },
      };
    } finally {
      this.activeByModel.set(model, (this.activeByModel.get(model) ?? 1) - 1);
      this.currentTotalConcurrent -= 1;
    }
  }

  private getOutcome(
    step: Step,
    taggedPrompt: string,
    attempt: number
  ): FakeStepOutcome {
    if (this.responder) {
      return this.responder(step, taggedPrompt, attempt);
    }
    return {
      kind: 'reply',
      reply: { text: `[${step.model}] ${step.resolvedPrompt ?? taggedPrompt}` },
      delayMs: this.defaultDelayMs,
    };
  }
}

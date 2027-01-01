import {
  AdapterErrorResult,
  AdapterReplyResult,
  ModelId,
  Step,
  StepExecutor,
} from '../core/types.js';
import {
  ContentCheckSentResponse,
  ContentPollResponse,
} from './messages.js';
import { TabManager } from './tab-manager.js';

export interface ChromeRunnerOptions {
  tabManager: TabManager;
  /** Returns current runtime settings (stabilityMs, stepTimeoutMs, toolTimeoutMs). */
  getSettings: () => {
    stabilityMs: number;
    stepTimeoutMs: number;
    toolTimeoutMs: number;
  };
  /** Polling interval in ms. */
  pollIntervalMs?: number;
  /** Called as soon as generation starts (e.g., user pressed Send in fill-only mode). */
  onGenerating?: (stepId: string) => void;
}

export class ChromeStepExecutor implements StepExecutor {
  private readonly tabManager: TabManager;
  private readonly getSettings: () => {
    stabilityMs: number;
    stepTimeoutMs: number;
    toolTimeoutMs: number;
  };
  private readonly pollIntervalMs: number;
  private readonly onGenerating?: (stepId: string) => void;
  private readonly assistantCountBeforeByStep = new Map<string, number>();

  constructor(options: ChromeRunnerOptions) {
    this.tabManager = options.tabManager;
    this.getSettings = options.getSettings;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.onGenerating = options.onGenerating;
  }

  public async checkAlreadySent(
    model: ModelId,
    _stepId: string,
    promptTag: string
  ): Promise<{
    found: boolean;
    done: boolean;
    reply?: AdapterReplyResult;
    error?: AdapterErrorResult;
  }> {
    const res = await this.tabManager.sendToModelTab<ContentCheckSentResponse>(
      model,
      { type: 'CONTENT_CHECK_ALREADY_SENT', promptTag }
    );
    if (!res.ok) {
      return { found: false, done: false };
    }
    return res.data;
  }

  public async fill(
    model: ModelId,
    step: Step,
    taggedPrompt: string
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }> {
    let res = await this.tabManager.sendToModelTab<
      | { ok: true; assistantCountBefore: number }
      | { ok: false; error: AdapterErrorResult }
    >(model, { type: 'CONTENT_FILL', text: taggedPrompt }, { autoOpen: true });

    // Some SPAs (e.g. ChatGPT/Grok) unmount or hide their composer while in a background tab.
    // If missing_selector occurs, briefly activate the tab, retry fill, then restore the user's
    // previously active tab and re-collapse the Bridge tab group.
    if (res.ok && !res.data.ok && res.data.error.reason === 'missing_selector') {
      try {
        const targetTabId = res.tabId;
        const tab = await chrome.tabs.get(targetTabId);
        if (!tab.active && tab.windowId !== undefined) {
          const [prevActive] = await chrome.tabs.query({
            windowId: tab.windowId,
            active: true,
          });
          await chrome.tabs.update(targetTabId, { active: true });
          await new Promise((r) => setTimeout(r, 450));
          res = await this.tabManager.sendToModelTab<
            | { ok: true; assistantCountBefore: number }
            | { ok: false; error: AdapterErrorResult }
          >(model, { type: 'CONTENT_FILL', text: taggedPrompt });

          if (prevActive?.id !== undefined && prevActive.id !== targetTabId) {
            await chrome.tabs.update(prevActive.id, { active: true }).catch(() => {});
          }
          await this.tabManager.collapseBridgeGroup(tab.windowId);
        }
      } catch {
        // Ignore tab activation failure and return original error
      }
    }

    if (!res.ok) {
      return {
        ok: false,
        error: { reason: 'missing_selector', message: res.error },
      };
    }

    if (!res.data.ok) {
      return { ok: false, error: res.data.error };
    }

    this.assistantCountBeforeByStep.set(step.id, res.data.assistantCountBefore);
    return { ok: true };
  }

  public async send(
    model: ModelId,
    _step: Step
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }> {
    const res = await this.tabManager.sendToModelTab<
      { ok: true } | { ok: false; error: AdapterErrorResult }
    >(model, { type: 'CONTENT_SEND' });

    if (!res.ok) {
      return {
        ok: false,
        error: { reason: 'missing_selector', message: res.error },
      };
    }

    return res.data;
  }

  public async waitForReply(
    model: ModelId,
    step: Step,
    signal: AbortSignal
  ): Promise<
    { ok: true; reply: AdapterReplyResult } | { ok: false; error: AdapterErrorResult }
  > {
    const promptTag = step.promptTag ?? '';
    const assistantCountBefore =
      this.assistantCountBeforeByStep.get(step.id) ?? 0;

    let notifiedGenerating = step.status === 'generating';
    let generationStartedAt: number | null = notifiedGenerating ? Date.now() : null;
    let lastText = '';
    let lastTextChangedAt = Date.now();
    let doneObservedAt: number | null = null;

    while (!signal.aborted) {
      const poll = await this.tabManager.sendToModelTab<ContentPollResponse>(
        model,
        {
          type: 'CONTENT_POLL',
          promptTag,
          assistantCountBefore,
        }
      );

      if (signal.aborted) {
        return {
          ok: false,
          error: { reason: 'manual_pause', message: 'Aborted' },
        };
      }

      if (!poll.ok) {
        return {
          ok: false,
          error: { reason: 'manual_pause', message: poll.error },
        };
      }

      const data = poll.data;

      if (data.error) {
        return { ok: false, error: data.error };
      }

      if (data.hasStarted && !notifiedGenerating) {
        notifiedGenerating = true;
        generationStartedAt = Date.now();
        this.onGenerating?.(step.id);
      }

      if (data.hasStarted) {
        const currentText = data.reply?.text ?? '';
        const hasMedia = Boolean(data.reply?.media && data.reply.media.length > 0);

        if (currentText !== lastText) {
          lastText = currentText;
          lastTextChangedAt = Date.now();
          doneObservedAt = null;
        }

        const { stabilityMs, stepTimeoutMs, toolTimeoutMs } = this.getSettings();
        const effectiveTimeoutMs = step.tool ? toolTimeoutMs : stepTimeoutMs;

        if (data.isDone) {
          if (doneObservedAt === null) {
            doneObservedAt = Date.now();
          }
          const stableElapsed = Date.now() - Math.max(lastTextChangedAt, doneObservedAt);
          if (stableElapsed >= stabilityMs && (currentText.trim().length > 0 || hasMedia)) {
            return {
              ok: true,
              reply: {
                text: currentText,
                media: data.reply?.media,
                truncated: data.reply?.truncated,
              },
            };
          }
        } else {
          doneObservedAt = null;
        }

        if (
          generationStartedAt !== null &&
          Date.now() - generationStartedAt > effectiveTimeoutMs
        ) {
          return {
            ok: false,
            error: {
              reason: 'timeout',
              message: `Timed out waiting for ${model}${step.tool ? `:${step.tool}` : ''} reply after ${Math.round(effectiveTimeoutMs / 1000)}s. Never regenerated automatically.`,
            },
          };
        }
      }

      await sleepWithAbort(this.pollIntervalMs, signal);
    }

    return {
      ok: false,
      error: { reason: 'manual_pause', message: 'Aborted' },
    };
  }
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

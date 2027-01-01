import { AdapterErrorResult, MediaItem } from '../../core/types.js';
import {
  AdapterHealthResult,
  ReadReplyResult,
  SiteAdapter,
  TranscriptMatchResult,
} from '../base.js';
import {
  classifyErrorText,
  fillContentEditable,
  fillTextarea,
  isVisible,
  queryAllFirst,
  queryFirst,
  queryFirstVisible,
} from '../dom-utils.js';
import {
  findComposerInputHeuristic,
  findSendButtonHeuristic,
  findStopButtonHeuristic,
  findTurnByPromptTagHeuristic,
} from '../heuristics.js';
import { withOverride } from '../selector-overrides.js';
import { GEMINI_SELECTORS } from './selectors.js';

function extractReplyFromContainer(container: Element): ReadReplyResult {
  const text = (
    container instanceof HTMLElement
      ? container.innerText
      : container.textContent ?? ''
  ).trim();

  const media: MediaItem[] = [];
  const searchRoot = container.closest('.response-container') ?? container;

  for (const img of Array.from(searchRoot.querySelectorAll<HTMLImageElement>('img'))) {
    if (img.naturalWidth > 64 || img.width > 64) {
      media.push({
        kind: 'image',
        label: img.alt || 'Gemini generated image',
        url: img.src || undefined,
        tabUrl: window.location.href,
      });
    }
  }

  for (const video of Array.from(searchRoot.querySelectorAll<HTMLVideoElement>('video'))) {
    media.push({
      kind: 'video',
      label: 'Gemini generated video',
      url: video.currentSrc || video.src || undefined,
      tabUrl: window.location.href,
    });
  }

  for (const audio of Array.from(searchRoot.querySelectorAll<HTMLAudioElement>('audio'))) {
    media.push({
      kind: 'audio',
      label: 'Gemini generated audio',
      url: audio.currentSrc || audio.src || undefined,
      tabUrl: window.location.href,
    });
  }

  return { text, media };
}

export class GeminiAdapter implements SiteAdapter {
  public readonly model = 'gemini' as const;

  private findInput(): HTMLElement | null {
    return (
      queryFirstVisible<HTMLElement>(
        withOverride(this.model, 'inputBox', GEMINI_SELECTORS.inputBox)
      ) ?? findComposerInputHeuristic()
    );
  }

  public healthCheck(): AdapterHealthResult {
    const error = this.detectError();
    if (error && (error.reason === 'login_required' || error.reason === 'captcha')) {
      return { ok: false, error };
    }

    const input = this.findInput();
    if (!input || !isVisible(input)) {
      if (/accounts\.google\.com|\/signin/i.test(window.location.href)) {
        return {
          ok: false,
          error: {
            reason: 'login_required',
            message: 'Gemini requires login. Please sign in manually in the tab.',
          },
        };
      }
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message:
            'Could not find Gemini prompt input box. Use Auto-Detect / Pick Input or update src/adapters/gemini/selectors.ts.',
        },
      };
    }

    return { ok: true };
  }

  public async fill(
    text: string
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }> {
    const health = this.healthCheck();
    if (!health.ok && health.error) {
      return { ok: false, error: health.error };
    }

    const input = this.findInput();
    if (!input) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Gemini input box disappeared before filling.',
        },
      };
    }

    const ok =
      input instanceof HTMLTextAreaElement
        ? fillTextarea(input, text)
        : fillContentEditable(input, text);
    if (!ok) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Failed to insert text into Gemini composer.',
        },
      };
    }

    return { ok: true };
  }

  public async send(): Promise<
    { ok: true } | { ok: false; error: AdapterErrorResult }
  > {
    let btn: HTMLButtonElement | null = null;
    for (let i = 0; i < 8; i++) {
      btn =
        queryFirst<HTMLButtonElement>(
          withOverride(this.model, 'sendButton', GEMINI_SELECTORS.sendButton)
        ) ?? findSendButtonHeuristic(this.findInput());
      if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!btn) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Could not find Gemini Send button.',
        },
      };
    }

    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Gemini Send button is disabled after filling.',
        },
      };
    }

    btn.click();
    return { ok: true };
  }

  public isDone(): boolean {
    const stopBtn =
      queryFirst<HTMLElement>(
        withOverride(this.model, 'stopButton', GEMINI_SELECTORS.stopButton)
      ) ?? findStopButtonHeuristic(this.findInput());
    return !stopBtn || !isVisible(stopBtn);
  }

  public getAssistantMessageCount(): number {
    return queryAllFirst<HTMLElement>(
      withOverride(this.model, 'assistantMessage', GEMINI_SELECTORS.assistantMessage)
    ).length;
  }

  public readReply(): ReadReplyResult | null {
    const messages = queryAllFirst<HTMLElement>(
      withOverride(this.model, 'assistantMessage', GEMINI_SELECTORS.assistantMessage)
    );
    const last = messages[messages.length - 1];
    if (!last) return null;
    return extractReplyFromContainer(last);
  }

  public detectError(): AdapterErrorResult | null {
    if (/accounts\.google\.com|\/signin/i.test(window.location.href)) {
      return {
        reason: 'login_required',
        message: 'Gemini requires login. Please sign in manually in the tab.',
      };
    }

    for (const selector of GEMINI_SELECTORS.errorRegions) {
      const els = Array.from(document.querySelectorAll<HTMLElement>(selector));
      for (const el of els) {
        if (!isVisible(el)) continue;
        const text = (el.innerText || el.textContent || '').trim();
        const classified = classifyErrorText(text);
        if (classified) return classified;
      }
    }

    return null;
  }

  public findPromptInTranscript(promptTag: string): TranscriptMatchResult {
    if (!promptTag) {
      return { found: false, hasReplyAfter: false };
    }

    const userMessages = queryAllFirst<HTMLElement>(
      withOverride(this.model, 'userMessage', GEMINI_SELECTORS.userMessage)
    );
    let matchedUserEl: HTMLElement | null = null;
    for (let i = userMessages.length - 1; i >= 0; i--) {
      const el = userMessages[i]!;
      if ((el.textContent ?? '').includes(promptTag)) {
        matchedUserEl = el;
        break;
      }
    }

    if (matchedUserEl) {
      const assistantMessages = queryAllFirst<HTMLElement>(
        withOverride(this.model, 'assistantMessage', GEMINI_SELECTORS.assistantMessage)
      );
      const afterMessages = assistantMessages.filter((el) => {
        const pos = matchedUserEl!.compareDocumentPosition(el);
        return Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);
      });

      const latestAfter = afterMessages[afterMessages.length - 1];
      if (latestAfter) {
        return {
          found: true,
          hasReplyAfter: true,
          reply: extractReplyFromContainer(latestAfter),
        };
      }
    }

    const heuristic = findTurnByPromptTagHeuristic(promptTag);
    if (heuristic.userTurn) {
      return {
        found: true,
        hasReplyAfter: Boolean(heuristic.assistantTurn),
        reply: heuristic.assistantTurn
          ? { text: heuristic.text, media: heuristic.media }
          : undefined,
      };
    }

    return { found: false, hasReplyAfter: false };
  }
}

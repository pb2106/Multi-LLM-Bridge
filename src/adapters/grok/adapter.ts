import { AdapterErrorResult, MediaItem } from '../../core/types.js';
import {
  AdapterHealthResult,
  ReadReplyResult,
  SiteAdapter,
  TranscriptMatchResult,
} from '../base.js';
import {
  classifyErrorText,
  diagnoseVisibility,
  fillTextarea,
  isVisible,
  queryAllFirst,
  queryFirst,
  queryFirstVisible,
} from '../dom-utils.js';
import { GROK_SELECTORS } from './selectors.js';

function extractReplyFromContainer(container: Element): ReadReplyResult {
  const text = (
    container instanceof HTMLElement
      ? container.innerText
      : container.textContent ?? ''
  ).trim();

  const media: MediaItem[] = [];
  for (const img of Array.from(container.querySelectorAll<HTMLImageElement>('img'))) {
    if (img.naturalWidth > 64 || img.width > 64) {
      media.push({
        kind: 'image',
        label: img.alt || 'Grok generated image',
        url: img.src || undefined,
        tabUrl: window.location.href,
      });
    }
  }

  return { text, media };
}

export class GrokAdapter implements SiteAdapter {
  public readonly model = 'grok' as const;

  public healthCheck(): AdapterHealthResult {
    const error = this.detectError();
    if (error && (error.reason === 'login_required' || error.reason === 'captcha')) {
      return { ok: false, error };
    }

    const input = queryFirstVisible<HTMLTextAreaElement>(GROK_SELECTORS.inputBox);
    const reason = diagnoseVisibility(input);
    if (!input || reason) {
      if (/\/sign-in|\/login|accounts\.x\.ai/i.test(window.location.href)) {
        return {
          ok: false,
          error: {
            reason: 'login_required',
            message: 'Grok requires login. Please sign in manually in the tab.',
          },
        };
      }
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: `Could not find visible Grok prompt textarea on ${window.location.pathname} (${reason ?? 'unknown'}). Open grok.com or update src/adapters/grok/selectors.ts.`,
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

    const input = queryFirstVisible<HTMLTextAreaElement>(GROK_SELECTORS.inputBox);
    if (!input) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Grok textarea disappeared before filling.',
        },
      };
    }

    const ok = fillTextarea(input, text);
    if (!ok) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Failed to insert text into Grok textarea.',
        },
      };
    }

    return { ok: true };
  }

  public async send(): Promise<
    { ok: true } | { ok: false; error: AdapterErrorResult }
  > {
    let btn = queryFirst<HTMLButtonElement>(GROK_SELECTORS.sendButton);
    if (!btn) {
      await new Promise((r) => setTimeout(r, 150));
      btn = queryFirst<HTMLButtonElement>(GROK_SELECTORS.sendButton);
    }

    if (!btn) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Could not find Grok Send button ([data-testid="chat-submit"]).',
        },
      };
    }

    if (btn.disabled || btn.hasAttribute('data-trigger-disabled')) {
      await new Promise((r) => setTimeout(r, 150));
    }

    if (btn.disabled) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Grok Send button is disabled after filling.',
        },
      };
    }

    btn.click();
    return { ok: true };
  }

  public isDone(): boolean {
    const stopBtn = queryFirst<HTMLElement>(GROK_SELECTORS.stopButton);
    return !stopBtn || !isVisible(stopBtn);
  }

  public getAssistantMessageCount(): number {
    return queryAllFirst<HTMLElement>(GROK_SELECTORS.assistantMessage).length;
  }

  public readReply(): ReadReplyResult | null {
    const messages = queryAllFirst<HTMLElement>(GROK_SELECTORS.assistantMessage);
    const last = messages[messages.length - 1];
    if (!last) return null;
    return extractReplyFromContainer(last);
  }

  public detectError(): AdapterErrorResult | null {
    if (/\/sign-in|\/login|accounts\.x\.ai/i.test(window.location.href)) {
      return {
        reason: 'login_required',
        message: 'Grok requires login. Please sign in manually in the tab.',
      };
    }

    for (const selector of GROK_SELECTORS.errorRegions) {
      const els = Array.from(document.querySelectorAll<HTMLElement>(selector));
      for (const el of els) {
        if (!isVisible(el)) continue;
        const text = (el.innerText || el.textContent || '').trim();
        const classified = classifyErrorText(text);
        if (classified) return classified;
      }
    }

    const titleErr = classifyErrorText(document.title);
    if (titleErr && titleErr.reason === 'captcha') {
      return titleErr;
    }

    return null;
  }

  public findPromptInTranscript(promptTag: string): TranscriptMatchResult {
    if (!promptTag) {
      return { found: false, hasReplyAfter: false };
    }

    const userMessages = queryAllFirst<HTMLElement>(GROK_SELECTORS.userMessage);
    let matchedUserEl: HTMLElement | null = null;
    for (let i = userMessages.length - 1; i >= 0; i--) {
      const el = userMessages[i]!;
      if ((el.textContent ?? '').includes(promptTag)) {
        matchedUserEl = el;
        break;
      }
    }

    if (!matchedUserEl) {
      return { found: false, hasReplyAfter: false };
    }

    const assistantMessages = queryAllFirst<HTMLElement>(
      GROK_SELECTORS.assistantMessage
    );
    const afterMessages = assistantMessages.filter((el) => {
      const pos = matchedUserEl!.compareDocumentPosition(el);
      return Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);
    });

    const latestAfter = afterMessages[afterMessages.length - 1];
    if (!latestAfter) {
      return { found: true, hasReplyAfter: false };
    }

    return {
      found: true,
      hasReplyAfter: true,
      reply: extractReplyFromContainer(latestAfter),
    };
  }
}

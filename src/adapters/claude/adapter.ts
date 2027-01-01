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
  isVisible,
  queryAllFirst,
  queryFirst,
} from '../dom-utils.js';
import { CLAUDE_SELECTORS } from './selectors.js';

function extractReplyFromContainer(container: Element): ReadReplyResult {
  const proseParts = queryAllFirst<HTMLElement>(
    CLAUDE_SELECTORS.assistantProse,
    container
  );

  const text =
    proseParts.length > 0
      ? proseParts
          .map((el) => (el.innerText || el.textContent || '').trim())
          .filter(Boolean)
          .join('\n\n')
      : (container instanceof HTMLElement
          ? container.innerText
          : container.textContent ?? ''
        ).trim();

  const media: MediaItem[] = [];
  const fileCards = queryAllFirst<HTMLElement>(
    CLAUDE_SELECTORS.fileCard,
    container
  );
  for (const card of fileCards) {
    const titleEl = queryFirst<HTMLElement>(CLAUDE_SELECTORS.fileCardTitle, card);
    const label = (titleEl?.textContent ?? 'Claude artifact/file').trim();
    media.push({
      kind: 'file',
      label,
      tabUrl: window.location.href,
    });
  }

  return { text, media };
}

export class ClaudeAdapter implements SiteAdapter {
  public readonly model = 'claude' as const;

  public healthCheck(): AdapterHealthResult {
    const error = this.detectError();
    if (error && (error.reason === 'login_required' || error.reason === 'captcha')) {
      return { ok: false, error };
    }

    const input = queryFirst<HTMLElement>(CLAUDE_SELECTORS.inputBox);
    if (!input || !isVisible(input)) {
      // Check if we're on a login/auth page
      const url = window.location.href;
      if (/\/login|\/auth|\/signin/i.test(url)) {
        return {
          ok: false,
          error: {
            reason: 'login_required',
            message: 'Claude appears to be on a login page. Please sign in manually.',
          },
        };
      }
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message:
            'Could not find Claude prompt input box ([data-testid="chat-input"]). Open a Claude chat or update src/adapters/claude/selectors.ts.',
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

    const input = queryFirst<HTMLElement>(CLAUDE_SELECTORS.inputBox);
    if (!input) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Claude input box disappeared before filling.',
        },
      };
    }

    const ok = fillContentEditable(input, text);
    if (!ok) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Failed to insert text into Claude composer.',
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
      btn = queryFirst<HTMLButtonElement>(CLAUDE_SELECTORS.sendButton);
      if (btn && !btn.disabled && !btn.closest('[inert]')) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!btn) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Could not find Claude Send button ([data-testid="chat-input-send"]).',
        },
      };
    }

    if (btn.disabled) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Claude Send button is still disabled after filling.',
        },
      };
    }

    btn.click();
    return { ok: true };
  }

  public isDone(): boolean {
    const stopBtn = queryFirst<HTMLElement>(CLAUDE_SELECTORS.stopButton);
    return !stopBtn || !isVisible(stopBtn);
  }

  public getAssistantMessageCount(): number {
    return queryAllFirst<HTMLElement>(CLAUDE_SELECTORS.assistantMessage).length;
  }

  public readReply(): ReadReplyResult | null {
    const messages = queryAllFirst<HTMLElement>(CLAUDE_SELECTORS.assistantMessage);
    const last = messages[messages.length - 1];
    if (!last) return null;
    return extractReplyFromContainer(last);
  }

  public detectError(): AdapterErrorResult | null {
    // 1. Check URL for login redirects
    if (/\/login|\/auth|\/signin/i.test(window.location.href)) {
      return {
        reason: 'login_required',
        message: 'Claude requires login. Please sign in manually in the tab.',
      };
    }

    // 2. Check known Claude error/notice regions
    for (const selector of CLAUDE_SELECTORS.errorRegions) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) continue;
      const text = (el.innerText || el.textContent || '').trim();
      if (!text) continue;
      const classified = classifyErrorText(text);
      if (classified) return classified;
      if (selector.includes('failed-send') || selector.includes('failure')) {
        return { reason: 'unknown_error', message: text };
      }
    }

    // 3. Check page title for Cloudflare / captcha interstitial
    const titleError = classifyErrorText(document.title);
    if (titleError && titleError.reason === 'captcha') {
      return titleError;
    }

    return null;
  }

  public findPromptInTranscript(promptTag: string): TranscriptMatchResult {
    if (!promptTag) {
      return { found: false, hasReplyAfter: false };
    }

    const userMessages = queryAllFirst<HTMLElement>(CLAUDE_SELECTORS.userMessage);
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

    // Look for an assistant message that appears AFTER matchedUserEl in DOM order
    const assistantMessages = queryAllFirst<HTMLElement>(
      CLAUDE_SELECTORS.assistantMessage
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

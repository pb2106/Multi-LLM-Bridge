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
import { CHATGPT_SELECTORS } from './selectors.js';

function makeImageThumbnail(img: HTMLImageElement): string | undefined {
  if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
    return undefined;
  }
  try {
    const maxW = 420;
    const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.78);
  } catch {
    return undefined;
  }
}

function getAssistantTurnContainers(): HTMLElement[] {
  const selectors = [
    ...withOverride('chatgpt', 'assistantMessage', CHATGPT_SELECTORS.assistantMessage),
    CHATGPT_SELECTORS.generatedImageGallery,
  ];
  const combined: HTMLElement[] = [];
  for (const sel of selectors) {
    try {
      combined.push(...Array.from(document.querySelectorAll<HTMLElement>(sel)));
    } catch {
      // Ignore invalid user override selector
    }
  }
  if (combined.length === 0) return [];

  const turns: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  for (const el of combined) {
    const turn =
      el.closest<HTMLElement>('[data-message-author-role="assistant"], article') ?? el;
    if (!seen.has(turn)) {
      seen.add(turn);
      turns.push(turn);
    }
  }
  return turns;
}

function extractReplyFromContainer(container: Element): ReadReplyResult {
  const textRoot = container.querySelector<HTMLElement>('[data-dil-response]');
  let text = '';
  if (textRoot) {
    text = textRoot.innerText.trim();
  } else if (!container.matches(CHATGPT_SELECTORS.generatedImageGallery)) {
    const clone = container.cloneNode(true) as HTMLElement;
    for (const g of Array.from(clone.querySelectorAll(CHATGPT_SELECTORS.generatedImageGallery))) {
      g.remove();
    }
    text = (clone.innerText || clone.textContent || '').trim();
  }

  const scope =
    container.closest('[data-message-author-role="assistant"], article') ?? container;

  const media: MediaItem[] = [];
  const seenSrc = new Set<string>();
  const imgs = Array.from(
    scope.querySelectorAll<HTMLImageElement>(
      `${CHATGPT_SELECTORS.generatedImage}, img`
    )
  );
  for (const img of imgs) {
    const src = img.src || '';
    if (!src || seenSrc.has(src)) continue;
    const isGeneratedPreview = Boolean(
      img.closest('[data-testid="generated-image-preview"]')
    );
    if (isGeneratedPreview || img.naturalWidth > 64 || img.width > 64) {
      seenSrc.add(src);
      media.push({
        kind: 'image',
        label: img.alt || 'ChatGPT generated image',
        url: src,
        tabUrl: window.location.href,
        previewDataUrl: makeImageThumbnail(img),
      });
    }
  }

  return { text, media };
}

export class ChatGPTAdapter implements SiteAdapter {
  public readonly model = 'chatgpt' as const;

  private findInput(): HTMLElement | null {
    return (
      queryFirstVisible<HTMLElement>(
        withOverride(this.model, 'inputBox', CHATGPT_SELECTORS.inputBox)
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
      if (/\/auth|\/login/i.test(window.location.href)) {
        return {
          ok: false,
          error: {
            reason: 'login_required',
            message: 'ChatGPT requires login. Please sign in manually in the tab.',
          },
        };
      }
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: `Could not find visible ChatGPT prompt input box on ${window.location.pathname}. Use Auto-Detect / Pick Input or update src/adapters/chatgpt/selectors.ts.`,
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
          message: 'ChatGPT input box disappeared before filling.',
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
          message: 'Failed to insert text into ChatGPT composer.',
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
          withOverride(this.model, 'sendButton', CHATGPT_SELECTORS.sendButton)
        ) ?? findSendButtonHeuristic(this.findInput());
      if (btn && !btn.disabled) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!btn) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'Could not find ChatGPT Send button.',
        },
      };
    }

    if (btn.disabled) {
      return {
        ok: false,
        error: {
          reason: 'missing_selector',
          message: 'ChatGPT Send button is disabled after filling.',
        },
      };
    }

    btn.click();
    return { ok: true };
  }

  public isDone(): boolean {
    const stopBtn =
      queryFirst<HTMLElement>(
        withOverride(this.model, 'stopButton', CHATGPT_SELECTORS.stopButton)
      ) ?? findStopButtonHeuristic(this.findInput());
    return !stopBtn || !isVisible(stopBtn);
  }

  public getAssistantMessageCount(): number {
    return getAssistantTurnContainers().length;
  }

  public readReply(): ReadReplyResult | null {
    const messages = getAssistantTurnContainers();
    const last = messages[messages.length - 1];
    if (!last) return null;
    return extractReplyFromContainer(last);
  }

  public detectError(): AdapterErrorResult | null {
    if (/\/auth|\/login/i.test(window.location.href)) {
      return {
        reason: 'login_required',
        message: 'ChatGPT requires login. Please sign in manually in the tab.',
      };
    }

    for (const selector of CHATGPT_SELECTORS.errorRegions) {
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

    const userMessages = queryAllFirst<HTMLElement>(
      withOverride(this.model, 'userMessage', CHATGPT_SELECTORS.userMessage)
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
      const assistantMessages = getAssistantTurnContainers();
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

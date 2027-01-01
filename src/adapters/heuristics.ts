import { MediaItem } from '../core/types.js';
import { domToMarkdown, isVisible } from './dom-utils.js';

const SEARCH_LABEL_RE = /\b(search|filter|find)\b/i;
const SEND_LABEL_RE = /\b(send|submit|ask)\b/i;
const SEND_EXCLUDE_RE = /\b(stop|cancel|abort|attach|upload|file|mic|voice|record|delete|trash|menu|close|share|copy|edit)\b/i;
const STOP_LABEL_RE = /\b(stop|cancel|abort)\b/i;

/**
 * Detects obfuscated/hashed CSS class names (e.g. `grok-3ajldb`, `KwIAr_uZ`, `css-1a2b3c`)
 * so generated selectors never depend on fragile build hashes.
 */
export function isHashedClassName(cls: string): boolean {
  if (!cls || cls.length > 36) return true;
  if (/^(grok|css|sc|tw)-[a-z0-9]{4,}$/i.test(cls)) return true;
  // Mixed-case random tokens with underscores or digits (CSS Modules / styled-components)
  if (/[A-Z]/.test(cls) && /[a-z]/.test(cls) && (/[0-9_]/.test(cls) || cls.length <= 10)) {
    return true;
  }
  if (/^[a-z0-9_-]*[0-9]{3,}[a-z0-9_-]*$/i.test(cls)) return true;
  return false;
}

function escapeAttrValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Generates a clean, stable CSS selector for an element, preferring semantic
 * attributes (`data-testid`, `aria-label`, `role`+`contenteditable`, `id`, `placeholder`)
 * and avoiding hashed CSS class names.
 */
export function generateStableSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();

  const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
  const testAttr = el.hasAttribute('data-testid') ? 'data-testid' : 'data-test-id';
  if (testId && testId.trim()) {
    return `${tag}[${testAttr}="${escapeAttrValue(testId.trim())}"]`;
  }

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim() && ariaLabel.trim().length <= 60) {
    return `${tag}[aria-label="${escapeAttrValue(ariaLabel.trim())}"]`;
  }

  const role = el.getAttribute('role');
  const contentEditable = el.getAttribute('contenteditable');
  if (contentEditable === 'true' && role) {
    return `${tag}[contenteditable="true"][role="${escapeAttrValue(role)}"]`;
  }

  const authorRole = el.getAttribute('data-message-author-role');
  if (authorRole) {
    return `[data-message-author-role="${escapeAttrValue(authorRole)}"]`;
  }

  const id = el.getAttribute('id');
  if (id && id.trim() && !isHashedClassName(id.trim()) && !/^\d/.test(id.trim())) {
    return `#${id.trim()}`;
  }

  const placeholder = el.getAttribute('placeholder');
  if (placeholder && placeholder.trim() && placeholder.trim().length <= 60) {
    return `${tag}[placeholder="${escapeAttrValue(placeholder.trim())}"]`;
  }

  if (tag === 'button' && el.getAttribute('type') === 'submit') {
    return 'button[type="submit"]';
  }

  const stableClasses = Array.from(el.classList ?? [])
    .filter((c) => !isHashedClassName(c) && /^[a-z][a-z0-9-]{2,}$/.test(c))
    .slice(0, 2);

  if (stableClasses.length > 0) {
    return `${tag}.${stableClasses.join('.')}`;
  }

  if (role) {
    return `${tag}[role="${escapeAttrValue(role)}"]`;
  }

  return tag;
}

export function isLikelySearchInput(el: Element): boolean {
  const aria = el.getAttribute('aria-label') ?? '';
  const placeholder = el.getAttribute('placeholder') ?? '';
  const role = el.getAttribute('role') ?? '';
  const type = el.getAttribute('type') ?? '';
  return (
    role === 'searchbox' ||
    type === 'search' ||
    SEARCH_LABEL_RE.test(aria) ||
    SEARCH_LABEL_RE.test(placeholder)
  );
}

/**
 * Layer 1 Heuristic: finds the main chat composer input when static selectors miss.
 * Prefers visible textareas or contenteditable textboxes in the lower half of the viewport.
 */
export function findComposerInputHeuristic(
  root: ParentNode = document
): HTMLElement | null {
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      'textarea, [contenteditable="true"][role="textbox"], div[contenteditable="true"]'
    )
  );

  let best: HTMLElement | null = null;
  let bestScore = -Infinity;
  const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;

  for (const el of candidates) {
    if (!isVisible(el)) continue;
    if (isLikelySearchInput(el)) continue;

    const rect = el.getBoundingClientRect();
    // Skip hidden autosize mirror textareas with no aria/placeholder and 0 height
    if (
      el.tagName === 'TEXTAREA' &&
      !el.getAttribute('aria-label') &&
      !el.getAttribute('placeholder') &&
      rect.height <= 0
    ) {
      continue;
    }

    let score = 0;
    if (rect.width >= 150) score += 20;
    if (rect.height >= 20) score += 10;
    if (rect.bottom > vh * 0.45) score += 30;
    if (el.getAttribute('aria-label') || el.getAttribute('placeholder')) score += 15;
    if (el.getAttribute('role') === 'textbox') score += 10;
    if (el.closest('form')) score += 15;
    score += Math.min(rect.width / 50, 20);

    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

function getButtonLabel(btn: Element): string {
  return [
    btn.getAttribute('aria-label') ?? '',
    btn.getAttribute('title') ?? '',
    btn.getAttribute('data-testid') ?? '',
    btn.textContent ?? '',
  ]
    .join(' ')
    .trim();
}

function findComposerContainer(inputEl: HTMLElement | null): ParentNode {
  if (!inputEl) return document;
  const form = inputEl.closest('form');
  if (form) return form;

  let cur: HTMLElement | null = inputEl;
  for (let i = 0; i < 6 && cur?.parentElement; i++) {
    cur = cur.parentElement;
    if (cur.querySelector('button')) {
      return cur;
    }
  }
  return document;
}

export function isLikelySendButton(btn: HTMLButtonElement): boolean {
  const label = getButtonLabel(btn);
  if (SEND_EXCLUDE_RE.test(label)) return false;
  if (btn.type === 'submit') return true;
  return SEND_LABEL_RE.test(label);
}

export function isLikelyStopButton(btn: HTMLButtonElement): boolean {
  const label = getButtonLabel(btn);
  return STOP_LABEL_RE.test(label);
}

/**
 * Layer 1 Heuristic: finds the composer's Send button safely.
 * Scoped to the composer container and explicitly excludes destructive/attach/stop buttons.
 */
export function findSendButtonHeuristic(
  inputEl: HTMLElement | null
): HTMLButtonElement | null {
  const container = findComposerContainer(inputEl);
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));

  let fallback: HTMLButtonElement | null = null;
  for (const btn of buttons) {
    if (!isVisible(btn)) continue;
    if (!isLikelySendButton(btn)) continue;
    if (!btn.disabled) return btn;
    if (!fallback) fallback = btn;
  }
  return fallback;
}

/**
 * Layer 1 Heuristic: finds the composer's Stop-streaming button.
 */
export function findStopButtonHeuristic(
  inputEl: HTMLElement | null
): HTMLButtonElement | null {
  const container = findComposerContainer(inputEl);
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));

  for (const btn of buttons) {
    if (!isVisible(btn)) continue;
    if (isLikelyStopButton(btn)) return btn;
  }
  return null;
}

/**
 * Layer 1 Heuristic: locates a sent prompt in the transcript by its unique
 * `[bridge:step-...]` tag, then walks up to the turn container to find the
 * immediately following assistant response element — works even if every
 * `data-testid` changes.
 */
export function findTurnByPromptTagHeuristic(promptTag: string): {
  userTurn: HTMLElement | null;
  assistantTurn: HTMLElement | null;
  text: string;
  media: MediaItem[];
} {
  if (!promptTag || typeof document === 'undefined' || !document.body) {
    return { userTurn: null, assistantTurn: null, text: '', media: [] };
  }

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let matchedEl: HTMLElement | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes(promptTag)) {
      const parent = node.parentElement;
      if (parent && !parent.closest('textarea, [contenteditable="true"]')) {
        matchedEl = parent;
      }
    }
  }

  if (!matchedEl) {
    return { userTurn: null, assistantTurn: null, text: '', media: [] };
  }

  // Walk up until we find a container whose next sibling is a substantial turn block
  let cur: HTMLElement | null = matchedEl;
  for (let depth = 0; depth < 12 && cur && cur !== document.body; depth++) {
    let sibling = cur.nextElementSibling as HTMLElement | null;
    while (sibling) {
      const sibText = (sibling.innerText || sibling.textContent || '').trim();
      const sibImgs = Array.from(sibling.querySelectorAll<HTMLImageElement>('img')).filter(
        (img) => img.naturalWidth > 64 || img.width > 64
      );
      if (
        (sibText.length > 0 || sibImgs.length > 0) &&
        !sibText.includes(promptTag) &&
        !sibling.querySelector('textarea, [contenteditable="true"]')
      ) {
        const media: MediaItem[] = sibImgs.map((img) => ({
          kind: 'image',
          label: img.alt || 'Generated image',
          url: img.src || undefined,
          tabUrl: typeof window !== 'undefined' ? window.location.href : undefined,
        }));
        return {
          userTurn: cur,
          assistantTurn: sibling,
          text: domToMarkdown(sibling),
          media,
        };
      }
      sibling = sibling.nextElementSibling as HTMLElement | null;
    }
    cur = cur.parentElement;
  }

  return { userTurn: matchedEl, assistantTurn: null, text: '', media: [] };
}

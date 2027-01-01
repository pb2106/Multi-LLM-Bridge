import { AdapterErrorResult } from '../core/types.js';

export function queryFirst<T extends Element = HTMLElement>(
  selectors: readonly string[],
  root: ParentNode = document
): T | null {
  for (const selector of selectors) {
    try {
      const el = root.querySelector<T>(selector);
      if (el) return el;
    } catch {
      // Ignore invalid selector syntax
    }
  }
  return null;
}

export function queryAllFirst<T extends Element = HTMLElement>(
  selectors: readonly string[],
  root: ParentNode = document
): T[] {
  for (const selector of selectors) {
    try {
      const list = Array.from(root.querySelectorAll<T>(selector));
      if (list.length > 0) return list;
    } catch {
      // Ignore invalid selector syntax
    }
  }
  return [];
}

export function queryFirstVisible<T extends Element = HTMLElement>(
  selectors: readonly string[],
  root: ParentNode = document
): T | null {
  let fallback: T | null = null;
  for (const selector of selectors) {
    try {
      const list = Array.from(root.querySelectorAll<T>(selector));
      for (const el of list) {
        if (!fallback) fallback = el;
        if (isVisible(el)) return el;
      }
    } catch {
      // Ignore invalid selector syntax
    }
  }
  return fallback;
}

export function diagnoseVisibility(el: Element | null): string | null {
  if (!el) return 'element not found in DOM';
  if (!(el instanceof HTMLElement)) return null;
  if (el.hidden) return 'element has [hidden]';
  const hiddenAncestor = el.closest('[hidden], [inert]');
  if (hiddenAncestor) {
    return `ancestor has [hidden] or [inert] (${hiddenAncestor.tagName.toLowerCase()})`;
  }

  // Walk ancestors for display:none / visibility:hidden (works reliably even in background tabs)
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    if (style.display === 'none') {
      return `display:none on ${cur.tagName.toLowerCase()}`;
    }
    if (style.visibility === 'hidden' && !(cur === el && el.tagName === 'TEXTAREA')) {
      return `visibility:hidden on ${cur.tagName.toLowerCase()}`;
    }
    cur = cur.parentElement;
  }

  if (document.visibilityState === 'hidden') {
    return null;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return `zero-size rect (${Math.round(rect.width)}x${Math.round(rect.height)})`;
  }
  return null;
}

export function isVisible(el: Element | null): boolean {
  return diagnoseVisibility(el) === null;
}

/**
 * Fills a ProseMirror / TipTap / contenteditable editor cleanly so framework state updates
 * and the site's Send button becomes enabled.
 */
export function fillContentEditable(el: HTMLElement, text: string): boolean {
  el.focus();

  // Select existing content
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  // Try execCommand('insertText') first — ProseMirror & TipTap handle this when tab is focused
  let inserted = false;
  const snippet = text.slice(0, Math.min(20, text.length));
  try {
    inserted = document.execCommand('insertText', false, text);
  } catch {
    inserted = false;
  }

  // Second attempt: synthetic paste event (updates ProseMirror & Quill state even in background tabs)
  if (!inserted || !(el.textContent ?? '').includes(snippet)) {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(pasteEvent);
    } catch {
      // Ignore if ClipboardEvent constructor is restricted
    }
  }

  // Final fallback: replace paragraphs directly and dispatch beforeinput + input events
  if (!(el.textContent ?? '').includes(snippet)) {
    el.textContent = '';
    const lines = text.split('\n');
    for (const line of lines) {
      const p = document.createElement('p');
      if (line.length === 0) {
        p.appendChild(document.createElement('br'));
      } else {
        p.textContent = line;
      }
      el.appendChild(p);
    }
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: text,
      })
    );
  }

  return (el.textContent ?? '').trim().length > 0;
}

/**
 * Fills a React/framework-controlled <textarea> using the native value setter
 * so synthetic onChange/input handlers update and enable the Send button.
 */
export function fillTextarea(el: HTMLTextAreaElement, text: string): boolean {
  el.focus();
  const nativeSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value'
  )?.set;

  if (nativeSetter) {
    nativeSetter.call(el, text);
  } else {
    el.value = text;
  }

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value.trim().length > 0;
}

const RATE_LIMIT_PATTERNS = [
  /usage limit/i,
  /message limit/i,
  /rate limit/i,
  /too many requests/i,
  /limit reached/i,
  /try again later/i,
  /capacity constraints/i,
  /hit your limit/i,
];

const CAPTCHA_PATTERNS = [
  /verify you are human/i,
  /cloudflare/i,
  /captcha/i,
  /security check/i,
];

const LOGIN_PATTERNS = [
  /log in/i,
  /sign in/i,
  /continue with google/i,
  /session expired/i,
];

export function classifyErrorText(text: string): AdapterErrorResult | null {
  const cleaned = text.trim();
  if (!cleaned) return null;

  for (const re of RATE_LIMIT_PATTERNS) {
    if (re.test(cleaned)) {
      return { reason: 'rate_limit', message: cleaned };
    }
  }
  for (const re of CAPTCHA_PATTERNS) {
    if (re.test(cleaned)) {
      return { reason: 'captcha', message: cleaned };
    }
  }
  for (const re of LOGIN_PATTERNS) {
    if (re.test(cleaned)) {
      return { reason: 'login_required', message: cleaned };
    }
  }
  return null;
}

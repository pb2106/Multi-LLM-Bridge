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

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
]);

const BLOCK_TAGS = new Set([
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'MAIN',
  'NAV',
  'DL',
  'DT',
  'DD',
  'FIGURE',
  'FIGCAPTION',
  'DETAILS',
  'SUMMARY',
]);

function collapseInlineSpaces(text: string): string {
  return text.replace(/[ \t\r\n]+/g, ' ');
}

function serializeTable(tableEl: Element): string {
  const rows: string[][] = [];
  const trList = Array.from(tableEl.querySelectorAll('tr'));
  for (const tr of trList) {
    const cells = Array.from(tr.children).filter(
      (c) => c.tagName === 'TH' || c.tagName === 'TD'
    );
    if (cells.length === 0) continue;
    rows.push(
      cells.map((cell) =>
        serializeNode(cell, 0)
          .replace(/\n+/g, ' ')
          .replace(/\|/g, '\\|')
          .trim()
      )
    );
  }

  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount === 0) return '';

  const padRow = (r: string[]): string => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };

  const header = padRow(rows[0]!);
  const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = rows.slice(1).map(padRow);
  return `\n\n${[header, sep, ...body].join('\n')}\n\n`;
}

function serializeList(listEl: Element, depth: number, ordered: boolean): string {
  const items = Array.from(listEl.children).filter((c) => c.tagName === 'LI');
  if (items.length === 0) return '';

  const indent = '  '.repeat(depth);
  const lines: string[] = [];

  items.forEach((li, idx) => {
    const bullet = ordered ? `${idx + 1}. ` : '- ';
    const parts: string[] = [];
    for (const child of Array.from(li.childNodes)) {
      if (child.nodeType === 1) {
        const childEl = child as Element;
        if (childEl.tagName === 'UL') {
          parts.push(serializeList(childEl, depth + 1, false).trimEnd());
          continue;
        }
        if (childEl.tagName === 'OL') {
          parts.push(serializeList(childEl, depth + 1, true).trimEnd());
          continue;
        }
      }
      parts.push(serializeNode(child, depth + 1));
    }
    const content = parts
      .join('')
      .replace(/^\n+|\n+$/g, '')
      .replace(/\n{3,}/g, '\n\n');
    if (content) {
      lines.push(`${indent}${bullet}${content}`);
    }
  });

  if (lines.length === 0) return '';
  return depth === 0 ? `\n\n${lines.join('\n')}\n\n` : `\n${lines.join('\n')}`;
}

function serializeChildren(el: Element, listDepth: number): string {
  let out = '';
  for (const child of Array.from(el.childNodes)) {
    out += serializeNode(child, listDepth);
  }
  return out;
}

function serializeNode(node: Node, listDepth: number): string {
  // Text node
  if (node.nodeType === 3) {
    return collapseInlineSpaces(node.nodeValue ?? '');
  }

  // Element node
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = el.tagName;

  if (SKIP_TAGS.has(tag)) return '';
  if (el.getAttribute?.('aria-hidden') === 'true') return '';
  if (el.getAttribute?.('data-testid') === 'generated-image-gallery') return '';

  // Headings
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = serializeChildren(el, listDepth).trim();
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
  }

  if (tag === 'BR') return '\n';
  if (tag === 'HR') return '\n\n---\n\n';

  if (tag === 'PRE') {
    const codeEl = el.querySelector?.('code') ?? el;
    const className = codeEl.getAttribute?.('class') ?? '';
    const langMatch = /language-([a-z0-9_+-]+)/i.exec(className);
    const lang = langMatch?.[1] ?? '';
    const code = (codeEl.textContent ?? '').replace(/\n$/, '');
    return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
  }

  if (tag === 'CODE') {
    const raw = (el.textContent ?? '').trim();
    if (!raw) return '';
    return raw.includes('`') ? `\`\` ${raw} \`\`` : `\`${raw}\``;
  }

  if (tag === 'STRONG' || tag === 'B') {
    const inner = serializeChildren(el, listDepth).trim();
    return inner ? `**${inner}**` : '';
  }

  if (tag === 'EM' || tag === 'I') {
    const inner = serializeChildren(el, listDepth).trim();
    return inner ? `*${inner}*` : '';
  }

  if (tag === 'DEL' || tag === 'S') {
    const inner = serializeChildren(el, listDepth).trim();
    return inner ? `~~${inner}~~` : '';
  }

  if (tag === 'A') {
    const inner = serializeChildren(el, listDepth).trim();
    const href = el.getAttribute?.('href') ?? '';
    if (inner && /^(https?:|mailto:)/i.test(href)) {
      return `[${inner}](${href})`;
    }
    return inner;
  }

  if (tag === 'BLOCKQUOTE') {
    const inner = serializeChildren(el, listDepth).trim();
    if (!inner) return '';
    const quoted = inner
      .split('\n')
      .map((line) => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
    return `\n\n${quoted}\n\n`;
  }

  if (tag === 'UL') return serializeList(el, listDepth, false);
  if (tag === 'OL') return serializeList(el, listDepth, true);
  if (tag === 'TABLE') return serializeTable(el);

  if (tag === 'P') {
    const inner = serializeChildren(el, listDepth).trim();
    return inner ? `\n\n${inner}\n\n` : '';
  }

  if (BLOCK_TAGS.has(tag)) {
    const inner = serializeChildren(el, listDepth).trim();
    return inner ? `\n${inner}\n` : '';
  }

  return serializeChildren(el, listDepth);
}

/**
 * Converts a rendered AI reply DOM container into clean GitHub-Flavored Markdown,
 * preserving headings, lists, tables, code blocks, inline styles, and block separation.
 */
export function domToMarkdown(container: Element): string {
  const raw = serializeNode(container, 0);
  const normalized = raw
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+(?![ \t]*[-*0-9])/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (normalized) return normalized;

  // Fallback to innerText/textContent if DOM had no structured nodes
  return (
    container instanceof HTMLElement
      ? container.innerText
      : container.textContent ?? ''
  ).trim();
}

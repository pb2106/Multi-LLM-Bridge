import {
  findComposerInputHeuristic,
  findSendButtonHeuristic,
  findStopButtonHeuristic,
  generateStableSelector,
} from '../adapters/heuristics.js';
import { SelectorSlot, SiteSelectorOverrides } from '../adapters/selector-overrides.js';

export interface AutoDetectResult {
  detected: SiteSelectorOverrides;
  notes: Partial<Record<SelectorSlot, string>>;
}

export interface PickerResult {
  ok: boolean;
  selector?: string;
  cancelled?: boolean;
}

const HIGHLIGHT_COLORS: Record<SelectorSlot, string> = {
  inputBox: '#3b82f6',
  sendButton: '#10b981',
  stopButton: '#f59e0b',
  assistantMessage: '#a855f7',
  userMessage: '#14b8a6',
};

function flashHighlights(entries: Array<{ el: Element; slot: SelectorSlot; label: string }>): void {
  const overlays: HTMLElement[] = [];

  for (const { el, slot, label } of entries) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    const color = HIGHLIGHT_COLORS[slot];
    const box = document.createElement('div');
    box.style.cssText = [
      'position:fixed',
      `left:${rect.left}px`,
      `top:${rect.top}px`,
      `width:${rect.width}px`,
      `height:${rect.height}px`,
      `border:2px solid ${color}`,
      'border-radius:6px',
      'pointer-events:none',
      'z-index:2147483646',
      'box-sizing:border-box',
    ].join(';');

    const tag = document.createElement('span');
    tag.textContent = label;
    tag.style.cssText = [
      'position:absolute',
      'top:-20px',
      'left:0',
      `background:${color}`,
      'color:#09090b',
      'font:600 10px/1.4 -apple-system,BlinkMacSystemFont,sans-serif',
      'padding:1px 6px',
      'border-radius:4px',
      'white-space:nowrap',
    ].join(';');

    box.appendChild(tag);
    document.documentElement.appendChild(box);
    overlays.push(box);
  }

  setTimeout(() => {
    for (const o of overlays) o.remove();
  }, 3000);
}

function findMessagePairHeuristic(): {
  userEl: Element | null;
  assistantEl: Element | null;
} {
  const userEl =
    document.querySelector('[data-message-author-role="user"]') ??
    document.querySelector('[data-user-message-bubble="true"]') ??
    document.querySelector('[data-testid="user-message"]') ??
    document.querySelector('user-query-content .query-text');

  const assistantCandidates = document.querySelectorAll(
    '[data-message-author-role="assistant"], [data-dil-response], [data-testid="assistant-message"], [data-response-markdown="true"], model-response-content .markdown-main-panel'
  );
  const assistantEl =
    assistantCandidates.length > 0
      ? assistantCandidates[assistantCandidates.length - 1]!
      : null;

  return { userEl, assistantEl };
}

/**
 * Scans the live page with semantic heuristics, highlights matched elements for 3s,
 * and returns generated stable CSS selectors for each slot.
 */
export function autoDetectSiteSelectors(): AutoDetectResult {
  const detected: SiteSelectorOverrides = {};
  const notes: Partial<Record<SelectorSlot, string>> = {};
  const toHighlight: Array<{ el: Element; slot: SelectorSlot; label: string }> = [];

  const inputEl = findComposerInputHeuristic();
  if (inputEl) {
    detected.inputBox = generateStableSelector(inputEl);
    toHighlight.push({ el: inputEl, slot: 'inputBox', label: 'Input Box' });
  } else {
    notes.inputBox = 'Not found (make sure a chat composer is visible)';
  }

  const sendEl = findSendButtonHeuristic(inputEl);
  if (sendEl) {
    detected.sendButton = generateStableSelector(sendEl);
    toHighlight.push({ el: sendEl, slot: 'sendButton', label: 'Send' });
  } else {
    notes.sendButton = 'Not visible (may appear only after typing text)';
  }

  const stopEl = findStopButtonHeuristic(inputEl);
  if (stopEl) {
    detected.stopButton = generateStableSelector(stopEl);
    toHighlight.push({ el: stopEl, slot: 'stopButton', label: 'Stop' });
  } else {
    notes.stopButton = 'Idle (only visible while streaming)';
  }

  const { userEl, assistantEl } = findMessagePairHeuristic();
  if (assistantEl) {
    detected.assistantMessage = generateStableSelector(assistantEl);
    toHighlight.push({ el: assistantEl, slot: 'assistantMessage', label: 'Reply' });
  } else {
    notes.assistantMessage = 'No reply on page yet';
  }

  if (userEl) {
    detected.userMessage = generateStableSelector(userEl);
    toHighlight.push({ el: userEl, slot: 'userMessage', label: 'User Msg' });
  } else {
    notes.userMessage = 'No user message on page yet';
  }

  flashHighlights(toHighlight);
  return { detected, notes };
}

let activePickerCleanup: (() => void) | null = null;

/**
 * Interactive DevTools-style element picker inside the active AI tab.
 * Click any element to capture its stable CSS selector; press Esc to cancel.
 */
export function startElementPicker(promptLabel: string): Promise<PickerResult> {
  if (activePickerCleanup) {
    activePickerCleanup();
    activePickerCleanup = null;
  }

  return new Promise((resolve) => {
    const banner = document.createElement('div');
    banner.textContent = `Bridge Picker: Click the ${promptLabel} (Esc to cancel)`;
    banner.style.cssText = [
      'position:fixed',
      'top:14px',
      'left:50%',
      'transform:translateX(-50%)',
      'background:#09090b',
      'color:#fafafa',
      'border:1px solid rgba(255,255,255,0.2)',
      'border-radius:999px',
      'padding:7px 14px',
      'font:500 12px/1.3 -apple-system,BlinkMacSystemFont,sans-serif',
      'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
      'z-index:2147483647',
      'pointer-events:none',
    ].join(';');

    const hoverBox = document.createElement('div');
    hoverBox.style.cssText = [
      'position:fixed',
      'border:2px solid #3b82f6',
      'background:rgba(59,130,246,0.12)',
      'border-radius:5px',
      'pointer-events:none',
      'z-index:2147483646',
      'display:none',
      'box-sizing:border-box',
    ].join(';');

    document.documentElement.append(banner, hoverBox);

    const cleanup = (): void => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      banner.remove();
      hoverBox.remove();
      if (activePickerCleanup === cleanup) {
        activePickerCleanup = null;
      }
    };

    activePickerCleanup = cleanup;

    const onMove = (e: MouseEvent): void => {
      const target = e.target as Element | null;
      if (!target || target === banner || target === hoverBox) return;
      const rect = target.getBoundingClientRect();
      hoverBox.style.display = 'block';
      hoverBox.style.left = `${rect.left}px`;
      hoverBox.style.top = `${rect.top}px`;
      hoverBox.style.width = `${rect.width}px`;
      hoverBox.style.height = `${rect.height}px`;
    };

    const onClick = (e: MouseEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const target = e.target as Element | null;
      cleanup();
      if (!target) {
        resolve({ ok: false, cancelled: true });
        return;
      }
      resolve({ ok: true, selector: generateStableSelector(target) });
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cleanup();
        resolve({ ok: false, cancelled: true });
      }
    };

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
  });
}

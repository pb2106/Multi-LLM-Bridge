import { describe, expect, it } from 'vitest';
import {
  generateStableSelector,
  isHashedClassName,
  isLikelySearchInput,
  isLikelySendButton,
  isLikelyStopButton,
} from '../../src/adapters/heuristics.js';
import {
  mergeSelectors,
  setCachedSelectorOverrides,
  withOverride,
} from '../../src/adapters/selector-overrides.js';

function mockEl(
  tagName: string,
  attrs: Record<string, string> = {},
  options: { classes?: string[]; textContent?: string; type?: string } = {}
): Element {
  const map = new Map(Object.entries(attrs));
  return {
    tagName: tagName.toUpperCase(),
    getAttribute: (name: string) => map.get(name) ?? null,
    hasAttribute: (name: string) => map.has(name),
    classList: options.classes ?? [],
    textContent: options.textContent ?? '',
    type: options.type ?? attrs.type ?? '',
  } as unknown as Element;
}

describe('Selector overrides & heuristics', () => {
  it('prepends runtime override ahead of static selectors without duplicates', () => {
    expect(mergeSelectors(undefined, ['a', 'b'])).toEqual(['a', 'b']);
    expect(mergeSelectors('  ', ['a', 'b'])).toEqual(['a', 'b']);
    expect(mergeSelectors('custom', ['a', 'b'])).toEqual(['custom', 'a', 'b']);
    expect(mergeSelectors('b', ['a', 'b'])).toEqual(['b', 'a']);

    setCachedSelectorOverrides({ grok: { inputBox: 'textarea[aria-label="New Grok"]' } });
    expect(withOverride('grok', 'inputBox', ['textarea[aria-label="Ask Grok anything"]'])).toEqual([
      'textarea[aria-label="New Grok"]',
      'textarea[aria-label="Ask Grok anything"]',
    ]);
    setCachedSelectorOverrides({});
  });

  it('detects hashed CSS class names and skips them when generating selectors', () => {
    expect(isHashedClassName('grok-3ajldb')).toBe(true);
    expect(isHashedClassName('KwIAr_uZ')).toBe(true);
    expect(isHashedClassName('css-1a2b3c')).toBe(true);
    expect(isHashedClassName('markdown-main-panel')).toBe(false);
    expect(isHashedClassName('ql-editor')).toBe(false);
  });

  it('prefers data-testid, aria-label, and role+contenteditable in generateStableSelector', () => {
    const withTestId = mockEl('button', {
      'data-testid': 'chat-submit',
      'aria-label': 'Send',
    });
    expect(generateStableSelector(withTestId)).toBe('button[data-testid="chat-submit"]');

    const withAria = mockEl(
      'textarea',
      { 'aria-label': 'Ask Grok anything' },
      { classes: ['grok-3ajldb', 'grok-12ycb6n'] }
    );
    expect(generateStableSelector(withAria)).toBe('textarea[aria-label="Ask Grok anything"]');

    const withEditableRole = mockEl(
      'div',
      { contenteditable: 'true', role: 'textbox' },
      { classes: ['KwIAr_uZ'] }
    );
    expect(generateStableSelector(withEditableRole)).toBe(
      'div[contenteditable="true"][role="textbox"]'
    );

    const withStableClass = mockEl('div', {}, { classes: ['KwIAr_uZ', 'markdown-main-panel'] });
    expect(generateStableSelector(withStableClass)).toBe('div.markdown-main-panel');
  });

  it('filters search inputs and distinguishes send vs stop vs unsafe buttons', () => {
    expect(isLikelySearchInput(mockEl('input', { 'aria-label': 'Search chats' }))).toBe(true);
    expect(isLikelySearchInput(mockEl('textarea', { 'aria-label': 'Ask Grok anything' }))).toBe(
      false
    );

    expect(
      isLikelySendButton(
        mockEl('button', { 'aria-label': 'Send message' }) as HTMLButtonElement
      )
    ).toBe(true);
    expect(
      isLikelySendButton(
        mockEl('button', { type: 'submit' }, { type: 'submit' }) as HTMLButtonElement
      )
    ).toBe(true);
    expect(
      isLikelySendButton(
        mockEl('button', { 'aria-label': 'Attach file' }) as HTMLButtonElement
      )
    ).toBe(false);
    expect(
      isLikelySendButton(
        mockEl('button', { 'aria-label': 'Delete chat' }) as HTMLButtonElement
      )
    ).toBe(false);
    expect(
      isLikelySendButton(
        mockEl('button', { 'aria-label': 'Stop streaming' }) as HTMLButtonElement
      )
    ).toBe(false);

    expect(
      isLikelyStopButton(
        mockEl('button', { 'aria-label': 'Stop response' }) as HTMLButtonElement
      )
    ).toBe(true);
    expect(
      isLikelyStopButton(
        mockEl('button', { 'aria-label': 'Send message' }) as HTMLButtonElement
      )
    ).toBe(false);
  });
});

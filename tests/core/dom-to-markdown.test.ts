import { describe, expect, it } from 'vitest';
import { domToMarkdown } from '../../src/adapters/dom-utils.js';

interface MockNode {
  nodeType: number;
  nodeValue?: string;
  tagName?: string;
  childNodes?: MockNode[];
  children?: MockNode[];
  textContent?: string;
  getAttribute?: (name: string) => string | null;
  querySelector?: (sel: string) => MockNode | null;
  querySelectorAll?: (sel: string) => MockNode[];
}

function txt(value: string): MockNode {
  return { nodeType: 3, nodeValue: value, textContent: value };
}

function el(
  tag: string,
  children: Array<MockNode | string> = [],
  attrs: Record<string, string> = {}
): MockNode {
  const childNodes = children.map((c) => (typeof c === 'string' ? txt(c) : c));
  const elementChildren = childNodes.filter((c) => c.nodeType === 1);
  const fullText = childNodes.map((c) => c.textContent ?? '').join('');

  const findAll = (selector: string): MockNode[] => {
    const target = selector.toUpperCase();
    const out: MockNode[] = [];
    for (const c of elementChildren) {
      if (c.tagName === target) out.push(c);
      if (c.querySelectorAll) out.push(...c.querySelectorAll(selector));
    }
    return out;
  };

  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    childNodes,
    children: elementChildren,
    textContent: fullText,
    getAttribute: (name: string) => attrs[name] ?? null,
    querySelector: (sel: string) => findAll(sel)[0] ?? null,
    querySelectorAll: findAll,
  };
}

describe('domToMarkdown', () => {
  it('preserves headings, paragraphs, bold, italic, and links', () => {
    const root = el('div', [
      el('h1', ['ySense Report']),
      el('p', [
        'This is ',
        el('strong', ['legitimate']),
        ' with ',
        el('em', ['moderate']),
        ' risk. See ',
        el('a', ['docs'], { href: 'https://example.com' }),
        '.',
      ]),
    ]);

    const md = domToMarkdown(root as unknown as Element);
    expect(md).toBe(
      '# ySense Report\n\nThis is **legitimate** with *moderate* risk. See [docs](https://example.com).'
    );
  });

  it('preserves unordered, ordered, and nested lists', () => {
    const root = el('div', [
      el('h2', ['Major concerns']),
      el('ul', [
        el('li', [el('strong', ['Account suspension:']), ' Complaints around withdrawal.']),
        el('li', [
          'Nested item',
          el('ul', [el('li', ['Sub-point A']), el('li', ['Sub-point B'])]),
        ]),
      ]),
      el('ol', [el('li', ['First']), el('li', ['Second'])]),
    ]);

    const md = domToMarkdown(root as unknown as Element);
    expect(md).toContain('## Major concerns');
    expect(md).toContain('- **Account suspension:** Complaints around withdrawal.');
    expect(md).toContain('  - Sub-point A');
    expect(md).toContain('  - Sub-point B');
    expect(md).toContain('1. First\n2. Second');
  });

  it('converts HTML tables into GitHub-Flavored Markdown tables', () => {
    const root = el('div', [
      el('table', [
        el('thead', [el('tr', [el('th', ['Category']), el('th', ['Assessment'])])]),
        el('tbody', [
          el('tr', [el('td', ['Platform legitimacy']), el('td', ['8/10'])]),
          el('tr', [el('td', ['Earning | India']), el('td', ['3/10'])]),
        ]),
      ]),
    ]);

    const md = domToMarkdown(root as unknown as Element);
    expect(md).toBe(
      [
        '| Category | Assessment |',
        '| --- | --- |',
        '| Platform legitimacy | 8/10 |',
        '| Earning \\| India | 3/10 |',
      ].join('\n')
    );
  });

  it('preserves fenced code blocks, inline code, blockquotes, and skips button/svg chrome', () => {
    const root = el('div', [
      el('button', ['Copy code']),
      el('svg', ['ignored icon']),
      el('pre', [el('code', ['const x = 1;\n'], { class: 'language-ts' })]),
      el('p', ['Run ', el('code', ['npm test']), ' to verify.']),
      el('blockquote', [el('p', ['Important note'])]),
    ]);

    const md = domToMarkdown(root as unknown as Element);
    expect(md).not.toContain('Copy code');
    expect(md).not.toContain('ignored icon');
    expect(md).toContain('```ts\nconst x = 1;\n```');
    expect(md).toContain('Run `npm test` to verify.');
    expect(md).toContain('> Important note');
  });

  it('separates adjacent block-level KPI cards instead of gluing text together', () => {
    const root = el('div', [
      el('div', [el('div', ['5.5/10']), el('div', ['Overall rating'])]),
      el('div', [el('div', ['Legitimate']), el('div', ['Platform status'])]),
    ]);

    const md = domToMarkdown(root as unknown as Element);
    expect(md).not.toContain('5.5/10Overall');
    expect(md).toMatch(/5\.5\/10\n+Overall rating/);
    expect(md).toMatch(/Legitimate\n+Platform status/);
  });
});

import { expect, test } from 'bun:test';
import { splitFrontmatter } from '../src/frontmatter.ts';
import { FrontmatterPanel } from '../src/frontmatter-panel.ts';

class FakeClassList {
  private readonly values = new Set<string>();
  get valuesList() { return [...this.values]; }
  toString() { return [...this.values].join(' '); }
  reset(value: string) {
    this.values.clear();
    for (const name of value.split(/\s+/).filter(Boolean)) this.values.add(name);
  }
  add(...names: string[]) { names.forEach(name => this.values.add(name)); }
  remove(...names: string[]) { names.forEach(name => this.values.delete(name)); }
  contains(name: string) { return this.values.has(name); }
  toggle(name: string, force?: boolean) {
    const next = force ?? !this.values.has(name);
    if (next) this.values.add(name);
    else this.values.delete(name);
    return next;
  }
}

class FakeElement {
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  classList = new FakeClassList();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<(event: any) => void>>();
  hidden = false;
  inert = false;
  readOnly = false;
  disabled = false;
  tabIndex = 0;
  id = '';
  type = '';
  value = '';
  title = '';
  placeholder = '';
  innerHTML = '';
  private text = '';

  constructor(public tagName = 'div') {}

  get className() { return this.classList.toString(); }
  set className(value: string) { this.classList.reset(value); }

  get textContent() { return this.text; }
  set textContent(value: string) {
    this.text = String(value);
    if (this.text) this.children = [];
  }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]) {
    this.children = [];
    this.text = '';
    this.append(...nodes);
  }

  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
  }

  addEventListener(type: string, listener: (event: any) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: any = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      const match = selector.startsWith('.')
        ? node.classList.contains(selector.slice(1))
        : selector === '[data-action]' && node.dataset.action !== undefined;
      if (match) return node;
      node = node.parentElement;
    }
    return null;
  }
}

const walk = (root: FakeElement): FakeElement[] =>
  [root, ...root.children.flatMap(child => walk(child))];

test('read-only frontmatter keeps collapsible values and removes editing controls', () => {
  const originalDocument = globalThis.document;
  Object.assign(globalThis, {
    document: {
      createElement: (tag: string) => new FakeElement(tag),
      body: new FakeElement('body'),
    },
  });
  try {
    const host = new FakeElement('div');
    const parts = splitFrontmatter(
      '---\ntitle: Hello\ndate: 2026-01-02\ndone: true\ntags: [a, b]\nnested:\n  a: 1\n---\n# Body\n',
    );
    let changes = 0;
    const panel = new FrontmatterPanel({
      host: host as unknown as HTMLElement,
      parts,
      readOnly: true,
      onChange: () => { changes += 1; },
      onBodyFocus: () => {},
    });
    const root = host.children[0]!;
    expect(root.classList.contains('wedit-fm')).toBe(true);
    expect(root.dataset.readonly).toBe('true');
    expect(root.classList.contains('is-readonly')).toBe(true);

    const all = walk(root);
    const addBtn = all.find(el => el.classList.contains('wedit-fm-add'))!;
    expect(addBtn.hidden).toBe(true);
    expect(all.some(el =>
      ['type-menu', 'delete', 'remove-tag', 'toggle-bool'].includes(el.dataset.action ?? ''),
    )).toBe(false);
    expect(all.some(el => el.classList.contains('wedit-fm-tags-input'))).toBe(false);

    const keyInputs = all.filter(el => el.classList.contains('wedit-fm-key-input'));
    const valueInputs = all.filter(el => el.classList.contains('wedit-fm-value-input'));
    expect(keyInputs).toHaveLength(5);
    expect(valueInputs).toHaveLength(2);
    expect([...keyInputs, ...valueInputs].every(input => input.readOnly)).toBe(true);
    expect(all.filter(el => el.classList.contains('wedit-fm-pill'))).toHaveLength(2);
    expect(all.find(el => el.classList.contains('wedit-fm-switch'))?.tagName).toBe('span');

    const toggle = all.find(el => el.classList.contains('wedit-fm-toggle'))!;
    const collapse = all.find(el => el.id === 'wedit-fm-collapse')!;
    expect(root.dataset.expanded).toBe('false');
    expect(collapse.inert).toBe(true);
    toggle.dispatch('click');
    expect(root.dataset.expanded).toBe('true');
    expect(collapse.inert).toBe(false);
    toggle.dispatch('click');
    expect(root.dataset.expanded).toBe('false');

    for (const input of [...keyInputs, ...valueInputs]) {
      input.dispatch('input', { target: input });
    }
    (panel as any).setFrontmatter(splitFrontmatter('---\ntitle: Updated\n---\n# Body\n'));
    expect(walk(root).filter(el => el.classList.contains('wedit-fm-key-input'))[0]?.value).toBe('title');
    expect(changes).toBe(0);
    expect(root.dataset.expanded).toBe('false');
    panel.destroy();
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

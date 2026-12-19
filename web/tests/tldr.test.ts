import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { FilePayload } from '../src/api.ts';
import { extensions } from '../src/extensions/index.ts';
import {
  mountReadOnly, prefersSourceEditing, resolveTextPreview, sourceEditingUrl,
} from '../src/viewer.ts';
import type { TextPreview, TextPreviewContext } from '../src/viewers/registry.ts';

const textFile: FilePayload = {
  filename: 'board.tldr', path: '/board.tldr', asset_key: 'key', version: 'v1',
  mtime_ms: 1, read_only: false, content: '{"shapes":[]}',
};

test('only non-empty .tldr text matches a registered text preview', () => {
  expect(resolveTextPreview(textFile)).toBeUndefined();
  expect(resolveTextPreview({ ...textFile, filename: 'notes.txt' }, extensions)).toBeUndefined();
  expect(resolveTextPreview({ ...textFile, content: '' }, extensions)).toBeUndefined();
  expect(resolveTextPreview({ ...textFile, content: ' \n\t' }, extensions)).toBeUndefined();
  expect(resolveTextPreview(textFile, extensions)?.id).toBe('tldr');
  expect(resolveTextPreview({ ...textFile, filename: 'BOARD.TLDR' }, extensions)?.id).toBe('tldr');
  expect(resolveTextPreview({ ...textFile, version: 'missing' }, extensions)).toBeUndefined();
});

test('source editing query keeps the launch fragment and other parameters', () => {
  expect(prefersSourceEditing('')).toBe(false);
  expect(prefersSourceEditing('?source=0')).toBe(false);
  expect(prefersSourceEditing('?source=1')).toBe(true);
  const url = new URL(sourceEditingUrl('https://example.com/s/abc/?theme=dark#abcdefghij'));
  expect(url.pathname).toBe('/s/abc/');
  expect(url.searchParams.get('theme')).toBe('dark');
  expect(url.searchParams.get('source')).toBe('1');
  expect(url.hash).toBe('#abcdefghij');
});

class FakeElement {
  children: Array<FakeElement | string> = [];
  className = '';
  href = '';
  textContent = '';
  innerHTML = '';
  constructor(public tagName = 'div') {}
  append(...nodes: Array<FakeElement | string>) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: Array<FakeElement | string>) {
    this.children = nodes;
  }
  remove() {}
  addEventListener() {}
  setAttribute() {}
}

const walk = (root: FakeElement): FakeElement[] =>
  [root, ...root.children.flatMap(child => typeof child === 'string' ? [] : walk(child))];

const original = {
  document: globalThis.document,
  window: globalThis.window,
  WebSocket: globalThis.WebSocket,
  fetch: globalThis.fetch,
};
let sockets: FakeSocket[];

class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  constructor(public url: string, public protocols?: string[]) { super(); sockets.push(this); }
  send() {}
  close() {}
  receive(message: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

beforeEach(() => {
  sockets = [];
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    document: { createElement: (tag: string) => new FakeElement(tag) },
    window: Object.assign(new EventTarget(), {
      weditAccessKey: 'abcdefghij',
      location: new URL('http://localhost:4101/s/abc/#abcdefghij'),
      close() {},
      setTimeout() { return 0; },
      clearTimeout() {},
    }),
  });
});

afterEach(() => {
  Object.assign(globalThis, original);
});

test('text preview mounts from loaded content, adds source link, and refreshes without raw reads', async () => {
  const contexts: TextPreviewContext[] = [];
  const releases = mock();
  const entry: TextPreview = {
    id: 'tldr',
    text: true,
    matches: file => file.filename.endsWith('.tldr'),
    load: () => context => {
      contexts.push(context);
      const frame = new FakeElement('canvas');
      context.show(frame as unknown as HTMLElement);
      return releases;
    },
  };
  const requests: string[] = [];
  Object.assign(globalThis, {
    fetch: async (url: string) => {
      requests.push(url);
      return Response.json({ ...textFile, version: 'v2', content: '{"shapes":[1]}' });
    },
  });
  const host = new FakeElement();
  mountReadOnly(textFile, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement, [entry]);
  expect(contexts).toHaveLength(1);
  expect(contexts[0].file.content).toBe('{"shapes":[]}');
  const link = walk(host).find(node => node.className.includes('wedit-source-link'))!;
  const url = new URL(link.href);
  expect(url.searchParams.get('source')).toBe('1');
  expect(url.hash).toBe('#abcdefghij');
  expect(requests).toEqual([]);

  sockets[0].receive({ type: 'file_changed', version: 'v2' });
  await Bun.sleep(0);
  expect(contexts).toHaveLength(2);
  expect(contexts[1].file.content).toBe('{"shapes":[1]}');
  expect(releases).toHaveBeenCalledTimes(1);
  expect(requests).toEqual(['api/file']);
});

test('preview load failures keep the source editing entry', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const failing: TextPreview = {
      id: 'tldr',
      text: true,
      matches: () => true,
      load: () => {
        throw new Error('preview unavailable');
      },
    };
    const host = new FakeElement();
    mountReadOnly(textFile, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement, [failing]);
    const link = walk(host).find(node => node.className.includes('wedit-source-link'))!;
    expect(link).toBeDefined();
    const url = new URL(link.href);
    expect(url.searchParams.get('source')).toBe('1');
    expect(url.hash).toBe('#abcdefghij');
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

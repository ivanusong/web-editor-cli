import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { FilePayload } from '../src/api.ts';
import { extensions } from '../src/extensions/index.ts';
import {
  mountReadOnly, prefersSourceEditing, resolveTextPreview, sourceEditingUrl,
} from '../src/viewer.ts';
import type { TextPreview, TextPreviewContext } from '../src/viewers/registry.ts';

const file: FilePayload = {
  filename: 'board.excalidraw', path: '/board.excalidraw', asset_key: 'key', version: 'v1',
  mtime_ms: 1, read_only: false, content: '{"type":"excalidraw","elements":[]}',
};

test('only non-empty .excalidraw text matches a registered preview', () => {
  expect(resolveTextPreview(file)).toBeUndefined();
  expect(resolveTextPreview({ ...file, filename: 'notes.txt' }, extensions)).toBeUndefined();
  expect(resolveTextPreview({ ...file, content: '' }, extensions)).toBeUndefined();
  expect(resolveTextPreview({ ...file, content: ' \n\t' }, extensions)).toBeUndefined();
  expect(resolveTextPreview(file, extensions)?.id).toBe('excalidraw');
  expect(resolveTextPreview({ ...file, filename: 'BOARD.EXCALIDRAW' }, extensions)?.id).toBe('excalidraw');
  expect(resolveTextPreview({ ...file, version: 'missing' }, extensions)).toBeUndefined();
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

test('excalidraw preview mounts from loaded content, adds source link, and refreshes without raw reads', async () => {
  const contexts: TextPreviewContext[] = [];
  const releases = mock();
  const entry: TextPreview = {
    id: 'excalidraw',
    text: true,
    matches: file => file.filename.toLowerCase().endsWith('.excalidraw'),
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
      return Response.json({ ...file, version: 'v2', content: '{"type":"excalidraw","elements":[{"id":"a"}]}' });
    },
  });
  const host = new FakeElement();
  mountReadOnly(file, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement, [entry]);
  expect(contexts).toHaveLength(1);
  expect(contexts[0].file.content).toBe('{"type":"excalidraw","elements":[]}');
  const link = walk(host).find(node => node.className.includes('wedit-source-link'))!;
  const url = new URL(link.href);
  expect(url.searchParams.get('source')).toBe('1');
  expect(url.hash).toBe('#abcdefghij');
  expect(requests).toEqual([]);

  sockets[0].receive({ type: 'file_changed', version: 'v2' });
  await Bun.sleep(0);
  expect(contexts).toHaveLength(2);
  expect(contexts[1].file.content).toBe('{"type":"excalidraw","elements":[{"id":"a"}]}');
  expect(releases).toHaveBeenCalledTimes(1);
  expect(requests).toEqual(['api/file']);
});

test('invalid scenes fall back to source before importing the drawing SDK', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { mount } = await import('../src/extensions/excalidraw.ts');
    for (const content of ['{', '{"type":"excalidrawlib","elements":[]}']) {
      const fallback = mock();
      const show = mock();
      const dispose = mount({ file: { ...file, content }, meta: document.createElement('span'), show, fallback });
      await Promise.resolve();
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(show).not.toHaveBeenCalled();
      expect(window).not.toHaveProperty('EXCALIDRAW_ASSET_PATH');
      dispose?.();
    }
  } finally {
    warn.mockRestore();
  }
});

test('a missing snapshot releases a temporary binary preview without opening an empty editor', async () => {
  const reload = mock();
  const release = mock();
  Object.assign(window.location, { reload });
  Object.assign(globalThis, {
    fetch: async () => Response.json({ ...file, version: 'missing', content: '' }),
  });
  const host = new FakeElement();
  mountReadOnly(
    { ...file, read_only: true, kind: 'binary', mime: 'application/zip', size: 42 },
    host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement,
    [{ id: 'binary', matches: () => true, load: () => () => release }],
  );
  sockets[0].receive({ type: 'file_changed' });
  await Bun.sleep(0);
  expect(reload).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toBe('');
});

test('a repeated notification for the displayed version cannot strand a refresh', async () => {
  const versions: string[] = [];
  const entry: TextPreview = {
    id: 'drawing', text: true, matches: () => true,
    load: () => ctx => { versions.push(ctx.file.version); },
  };
  Object.assign(globalThis, {
    fetch: async () => Response.json({ ...file, version: 'v2' }),
  });
  mountReadOnly(file, new FakeElement() as unknown as HTMLElement, new EventTarget() as HTMLButtonElement, [entry]);
  sockets[0].receive({ type: 'file_changed', version: 'v2' });
  sockets[0].receive({ type: 'file_changed', version: 'v1' });
  await Bun.sleep(0);
  expect(versions).toEqual(['v1', 'v2']);
});

test('drawing fallback offers both source and original download', () => {
  const host = new FakeElement();
  const entry: TextPreview = {
    id: 'drawing', text: true, matches: () => true,
    load: () => ctx => ctx.fallback('invalid'),
  };
  mountReadOnly(file, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement, [entry]);
  const links = walk(host).map(el => el.href);
  expect(links.some(url => url.includes('source=1'))).toBe(true);
  expect(links).toContain('api/raw?s=key&download=1');
});

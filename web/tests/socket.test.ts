import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  AccessKeyError,
  abortFileSocket,
  connectFileSocket,
  customCssUrl,
  exitSession,
  downloadUrl,
  fetchFile,
  rawUrl,
  resolveAssetUrl,
  saveFile,
  uploadFile,
} from '../src/api.ts';
import { mountReadOnly } from '../src/viewer.ts';
import { text } from '../src/i18n.ts';

const original = { window: globalThis.window, WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
const html = await Bun.file(new URL('../index.html', import.meta.url)).text();
const preload = new Function('fetch', html.split('<script>')[1].split('</script>')[0]);
let actions: string[];
let reconnect: (() => void) | undefined;
let sockets: Socket[];

class Socket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  onmessage?: (event: MessageEvent) => void;
  onclose?: (event: CloseEvent) => void;
  protocols?: string[];
  constructor(public url: string, protocols?: string | string[]) {
    super();
    this.protocols = typeof protocols === 'string' ? [protocols] : protocols;
    sockets.push(this);
  }
  receive(msg: object) {
    const event = new MessageEvent('message', { data: JSON.stringify(msg) });
    this.onmessage?.(event);
    this.dispatchEvent(event);
  }
  send(data: string) { actions.push(data); }
  close(_code?: number, reason?: string) { actions.push(reason ?? 'close'); }
}

beforeEach(() => {
  actions = [];
  sockets = [];
  reconnect = undefined;
  Object.assign(globalThis, {
    WebSocket: Socket,
    window: Object.assign(new EventTarget(), {
      location: new URL('http://localhost:4101/#abcdefghij'),
      setTimeout(cb: () => void) { reconnect = cb; },
      clearTimeout() { reconnect = undefined; },
      close() { actions.push('window.close'); },
    }),
  });
  preload(() => Promise.resolve(null));
});

afterEach(() => {
  Object.assign(globalThis, original);
});

function attach(dirty = true) {
  return connectFileSocket({
    onFileChanged: version => actions.push(String(version)),
    onCursor: msg => actions.push(String(msg.line)),
    onShutdown: () => actions.push('shutdown'),
    hasUnsavedChanges: () => dirty,
  });
}

test('reuses early connection and only replays latest updates', () => {
  const ws = sockets[0];
  ws.receive({ type: 'file_changed' });
  ws.receive({ type: 'cursor', line: 1, total_lines: 9 });
  ws.receive({ type: 'cursor', line: 3, total_lines: 9 });
  ws.receive({ type: 'file_changed', version: 'v2' });
  attach();
  expect(sockets).toHaveLength(1);
  expect(sockets[0].protocols).toEqual(['wedit', 'key.abcdefghij']);
  expect(actions).toEqual(['v2', '3']);
  window.dispatchEvent(new Event('pagehide'));
  expect(actions.at(-1)).toBe('pagehide-dirty');
  expect(reconnect).toBeUndefined();
});

test('handles the initial bare file_changed', () => {
  attach();
  sockets[0].receive({ type: 'file_changed' });
  expect(actions).toEqual(['undefined']);
  sockets[0].receive({ type: 'file_changed', version: 'v2' });
  expect(actions).toEqual(['undefined', 'v2']);
});

test('acknowledges shutdown immediately even before the editor loads', () => {
  sockets[0].receive({ type: 'shutdown' });
  expect(actions).toEqual(['shutdown_ack', 'window.close']);
  attach();
  expect(actions).toEqual(['shutdown_ack', 'window.close', 'shutdown', 'close']);
});

test('acknowledges shutdown with dirty flag when editor has unsaved work', () => {
  attach(true);
  sockets[0].receive({ type: 'shutdown' });
  expect(actions).toEqual(['shutdown_ack_dirty', 'shutdown', 'close']);
});

test('acknowledges shutdown cleanly when editor has no unsaved work', () => {
  attach(false);
  sockets[0].receive({ type: 'shutdown' });
  expect(actions).toEqual(['shutdown_ack', 'shutdown', 'close']);
});

test('reconnects after early network failure with only the startup key', () => {
  sockets[0].onclose?.({ code: 1006 } as CloseEvent);
  attach();
  reconnect?.();
  expect(sockets[1].url).toBe('ws://localhost:4101/ws');
  expect(sockets[1].protocols).toEqual(['wedit', 'key.abcdefghij']);
});

test('cleans up preconnection on init failure', () => {
  abortFileSocket();
  expect(actions).toEqual(['init-failed']);
  expect(window.weditInitialSocket).toBeUndefined();
});

test('resolves API, asset and WebSocket URLs relative to a reverse-proxy subpath', async () => {
  sockets = [];
  const fetched: string[] = [];
  Object.assign(window, {
    location: new URL('https://edit.example.com/s/abc123/#zyxwvutsrq'),
  });
  preload((url: string) => {
    fetched.push(url);
    return Promise.resolve(new Response(JSON.stringify({
      asset_key: 'asset-key', version: 'v1', path: '/a.md', filename: 'a.md', content: '', mtime_ms: 0,
    }), { status: 200 }));
  });

  expect(fetched).toEqual(['api/file']);
  await fetchFile();
  expect(sockets[0].url).toBe('wss://edit.example.com/s/abc123/ws');
  expect(sockets[0].protocols).toEqual(['wedit', 'key.zyxwvutsrq']);

  sockets[0].onclose?.({ code: 1006 } as CloseEvent);
  attach();
  reconnect?.();
  expect(sockets[1].url).toBe('wss://edit.example.com/s/abc123/ws');

  expect(resolveAssetUrl('./img/demo.png')).toBe('api/assets/img/demo.png?s=asset-key');
  expect(resolveAssetUrl('img/demo.png#top')).toBe('api/assets/img/demo.png?s=asset-key#top');
  expect(resolveAssetUrl('img/demo.png?v=2#top')).toBe('api/assets/img/demo.png?v=2&s=asset-key#top');
  expect(resolveAssetUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
  expect(resolveAssetUrl('/abs/a.png')).toBe('/abs/a.png');
});

test('prefetches with the startup key header, keeps the fragment, and captures the key', () => {
  sockets = [];
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  window.location.hash = '#ab12cd34ef';
  preload((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(null);
  });
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('api/file');
  expect(new Headers(calls[0].init?.headers).get('X-Wedit-Key')).toBe('ab12cd34ef');
  expect(window.location.hash).toBe('#ab12cd34ef');
  expect(sockets[0].protocols).toEqual(['wedit', 'key.ab12cd34ef']);

  window.location.hash = '#changed123';
  sockets[0].onclose?.({ code: 1006 } as CloseEvent);
  attach();
  reconnect?.();
  expect(sockets[1].protocols).toEqual(['wedit', 'key.ab12cd34ef']);
});

test('shows safe no-request state when the launch key is missing or malformed', async () => {
  for (const hash of ['', '#abcdefgh', '#Ab12cd34ef', '#ab12_-34ef']) {
    sockets = [];
    const calls: string[] = [];
    window.location.hash = hash;
    preload((url: string) => {
      calls.push(url);
      return Promise.resolve(null);
    });
    expect(calls).toEqual([]);
    expect(sockets).toEqual([]);
    expect(window.weditAccessKey).toBeNull();
  }
  delete window.weditInitialFile;
  await expect(fetchFile()).rejects.toBeInstanceOf(AccessKeyError);
  await expect(fetchFile()).rejects.toThrow(text.missingAccessKey);
});

test('rejects a server access-key failure with a friendly error', async () => {
  for (const status of [401, 403]) {
    delete window.weditInitialFile;
    Object.assign(globalThis, {
      fetch: async () => new Response('{}', { status }),
    });
    await expect(fetchFile()).rejects.toBeInstanceOf(AccessKeyError);
    await expect(fetchFile()).rejects.toThrow(text.invalidAccessKey);
  }
});

test('sends only X-Wedit-Key on API requests and uses asset_key for asset and custom CSS URLs', async () => {
  delete window.weditInitialFile;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  Object.assign(globalThis, {
    fetch: async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      if (url === 'api/exit') return new Response(null, { status: 204 });
      if (url.startsWith('api/upload')) {
        return new Response(JSON.stringify({ url: 'a.png', filename: 'a.png', bytes: 1 }), { status: 200 });
      }
      if (init?.method === 'PUT') {
        return new Response(JSON.stringify({ version: 'v2', ok: true, mtime_ms: 1, bytes: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({
        asset_key: 'asset-key', version: 'v1', path: '/a.md', filename: 'a.md', content: '', mtime_ms: 0,
      }), { status: 200 });
    },
  });

  await fetchFile();
  await saveFile('x', 'v1');
  await exitSession();
  await uploadFile(new File(['x'], 'a.png', { type: 'image/png' }));

  expect(requests.map(r => r.url)).toEqual([
    'api/file',
    'api/file',
    'api/exit',
    'api/upload?filename=a.png',
  ]);
  for (const request of requests) {
    expect(new Headers(request.init?.headers).get('X-Wedit-Key')).toBe('abcdefghij');
    expect(request.url).not.toContain('abcdefgh');
  }
  expect(customCssUrl()).toBe('api/custom.css?s=asset-key');
  expect(resolveAssetUrl('img/a.png')).toBe('api/assets/img/a.png?s=asset-key');
  expect(resolveAssetUrl('img/a.png?v=2#top')).toBe('api/assets/img/a.png?v=2&s=asset-key#top');
  expect(resolveAssetUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
  expect(resolveAssetUrl('api/assets/a.png')).not.toContain('abcdefgh');
});

test('a failed reconnect retries offline but stops when the port belongs to a new instance', async () => {
  const probes: RequestInit[] = [];
  Object.assign(globalThis, {
    fetch: async (_url: string, init: RequestInit) => {
      probes.push(init);
      if (probes.length === 1) throw new TypeError('offline');
      return new Response(null, { status: 403 });
    },
  });
  attach();
  for (let i = 0; i < 3; i++) {
    sockets[i].dispatchEvent(new CloseEvent('close', { code: 1006 }));
    await Bun.sleep(0);
    reconnect?.();
  }
  expect(sockets).toHaveLength(3);
  expect(probes.map(p => p.method)).toEqual(['HEAD', 'HEAD']);
  expect(new Headers(probes[1].headers).get('X-Wedit-Key')).toBe('abcdefghij');
  expect(actions).toEqual(['shutdown']);
  expect(reconnect).toBeUndefined();
});

test('saving with a stale key signals lost access, conflicts remain recoverable', async () => {
  for (const status of [401, 403, 409]) {
    Object.assign(globalThis, { fetch: async () => new Response(null, { status }) });
    const result = saveFile('unsaved', 'old');
    if (status === 409) expect(await result).toBeNull();
    else await expect(result).rejects.toBeInstanceOf(AccessKeyError);
  }
});

test('read-only view ignores stale metadata after deletion and refreshes on restoration', async () => {
  const originalDocument = globalThis.document;
  const file = {
    filename: 'data.bin', path: '/data.bin', asset_key: 'key', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'application/octet-stream', size: 5,
  } as const;
  const host = new FakeElement();
  const pending = Promise.withResolvers<Response>();
  let requests = 0;
  Object.assign(globalThis, {
    document: { createElement: () => new FakeElement() },
    fetch: () => ++requests === 1 ? pending.promise : Promise.resolve(Response.json({ ...file, version: 'v3', size: 1024 })),
  });
  try {
    mountReadOnly(file, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    const changed = (version: string) => sockets[0].receive({ type: 'file_changed', version });
    changed('v1');
    expect(requests).toBe(0);
    expect(host.textContent).toContain('5 B');
    changed('v2');
    changed('missing');
    pending.resolve(Response.json({ ...file, version: 'v2', size: 12 }));
    await Bun.sleep(0);
    expect(host.textContent).toBe(text.fileMissing);
    changed('v3');
    await Bun.sleep(0);
    expect(host.textContent).toContain('1 KiB');
    expect(requests).toBe(2);
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

class FakeElement {
  children: FakeElement[] = [];
  parent?: FakeElement;
  constructor(public tagName = '') {}
  hidden = false;
  src = '';
  title = '';
  href = '';
  download = '';
  #text = '';
  // Nested viewer nodes (file card, footer) carry their text in children.
  get textContent() {
    return this.#text + this.children.map(child => typeof child === 'string' ? child : child.textContent).join('');
  }
  set textContent(value: string) { this.#text = value; this.children = []; }
  controls = false;
  preload = '';
  playsInline = false;
  autoplay = false;
  calls: string[] = [];
  naturalWidth = 800;
  naturalHeight = 600;
  actual = false;
  classList = { toggle: () => this.actual = !this.actual };
  onerror?: () => void;
  onload?: () => void;
  onclick?: () => void;
  play() { this.calls.push('play'); }
  pause() { this.calls.push('pause'); }
  load() { this.calls.push('load'); }
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
    this.calls.push(`removeAttribute:${name}`);
  }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) if (node instanceof FakeElement) node.parent = this;
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]) {
    for (const node of nodes) if (node instanceof FakeElement) node.parent = this;
    this.children = nodes;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = undefined;
  }
}

const tree = (root: FakeElement): FakeElement[] =>
  [root, ...root.children.flatMap(child => child instanceof FakeElement ? tree(child) : [])];

test('read-only image preview falls back to download on error and refreshes on new version', async () => {
  const originalDocument = globalThis.document;
  const file = {
    filename: 'pixel.png', path: '/pixel.png', asset_key: 'key+1', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'image/png', size: 128,
  } as const;
  const host = new FakeElement();
  let requests = 0;
  Object.assign(globalThis, {
    document: { createElement: () => new FakeElement() },
    fetch: () => {
      requests++;
      return Promise.resolve(Response.json({ ...file, version: 'v2', size: 256 }));
    },
  });
  // host children: [image frame, footer]; footer children: [meta, actions].
  const download = () => host.children[1].children[1].children[1];
  try {
    mountReadOnly(file, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    const first = host.children[0].children[0];
    expect(first.src).toBe(rawUrl(file));
    first.onerror!();
    expect(host.children[0].children).not.toContain(first);
    expect(download().href).toBe(downloadUrl(file));
    expect(download().download).toBe(file.filename);

    sockets[0].receive({ type: 'file_changed', version: 'v2' });
    await Bun.sleep(0);
    expect(requests).toBe(1);
    const [frame, footer] = host.children;
    const [details, actions] = footer.children;
    const image = frame.children[0];
    expect(image.src).toBe(rawUrl({ ...file, version: 'v2' }));
    image.onload!();
    expect(details.textContent).toContain('800 × 600');
    const zoom = actions.children[0];
    expect(zoom.hidden).toBe(false);
    zoom.onclick!();
    expect(frame.actual).toBe(true);
    expect(zoom.textContent).toBe(text.fitImage);
    zoom.onclick!();
    expect(frame.actual).toBe(false);
    expect(zoom.textContent).toBe(text.actualSize);
    expect(download().href).toBe(downloadUrl(file));
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

test('a failed metadata refresh keeps the preview and download, and retry recovers', async () => {
  const originalDocument = globalThis.document;
  const file = {
    filename: 'pixel.png', path: '/pixel.png', asset_key: 'key', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'image/png', size: 128,
  } as const;
  const host = new FakeElement();
  let offline = true;
  Object.assign(globalThis, {
    document: { createElement: () => new FakeElement() },
    fetch: () => offline
      ? Promise.reject(new TypeError('offline'))
      : Promise.resolve(Response.json({ ...file, version: 'v2', size: 256 })),
  });
  try {
    mountReadOnly(file, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    const [frame, footer] = host.children;
    const actions = footer.children[1];
    sockets[0].receive({ type: 'file_changed', version: 'v2' });
    await Bun.sleep(0);
    // The transient failure must not destroy the preview or the download fallback.
    expect(host.children).toHaveLength(3);
    expect(host.children[0]).toBe(frame);
    expect(actions.children[1].href).toBe(downloadUrl(file));
    const notice = host.children[2];
    expect(notice.children[0]).toContain(text.loadFailed);
    const retry = notice.children.at(-1) as FakeElement;
    expect(retry.textContent).toBe(text.retryRead);
    // Retrying recovers the new version and removes the notice.
    offline = false;
    retry.onclick!();
    await Bun.sleep(0);
    expect(host.children).toHaveLength(2);
    expect(host.children[0].children[0].src).toBe(rawUrl({ ...file, version: 'v2' }));
    expect(host.children[1].children[0].textContent).toContain('256 B');
    // A failing refresh replaces the notice instead of stacking another.
    offline = true;
    sockets[0].receive({ type: 'file_changed', version: 'v3' });
    await Bun.sleep(0);
    expect(host.children).toHaveLength(3);
    // Deletion clears the preview and the notice together.
    sockets[0].receive({ type: 'file_changed', version: 'missing' });
    expect(host.children).toHaveLength(0);
    expect(host.textContent).toBe(text.fileMissing);
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

test('native media players configure, stop on refresh/deletion, and keep download on error', async () => {
  const originalDocument = globalThis.document;
  const audio = {
    filename: 'song.mp3', path: '/song.mp3', asset_key: 'key+1', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'audio/mpeg', size: 128,
  } as const;
  const video = { ...audio, filename: 'clip.mp4', path: '/clip.mp4', mime: 'video/mp4', size: 1024 };
  Object.assign(globalThis, {
    document: { createElement: (tag: string) => new FakeElement(tag) },
    fetch: async () => Response.json({ ...video, version: 'v2' }),
  });
  const host = new FakeElement();
  const download = (root: FakeElement, filename: string) =>
    tree(root).find(el => el.download === filename);
  try {
    mountReadOnly(audio, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    const audioPlayer = tree(host).find(el => el.tagName === 'audio')!;
    expect(audioPlayer.controls).toBe(true);
    expect(audioPlayer.preload).toBe('metadata');
    expect(audioPlayer.autoplay).toBeFalsy();
    expect(audioPlayer.calls).not.toContain('play');
    expect(audioPlayer.src).toBe(rawUrl(audio));
    expect(download(host, audio.filename)?.href).toBe(downloadUrl(audio));

    sockets[0].receive({ type: 'file_changed', version: 'v2' });
    await Bun.sleep(0);
    expect(audioPlayer.calls).toEqual(['pause', 'removeAttribute:src', 'load']);
    expect(audioPlayer.src).toBe('');
    const videoPlayer = tree(host).find(el => el.tagName === 'video')!;
    expect(videoPlayer.controls).toBe(true);
    expect(videoPlayer.preload).toBe('metadata');
    expect(videoPlayer.playsInline).toBe(true);
    expect(videoPlayer.autoplay).toBeFalsy();
    expect(videoPlayer.calls).not.toContain('play');
    expect(videoPlayer.src).toBe(rawUrl({ ...video, version: 'v2' }));
    expect(download(host, video.filename)?.href).toBe(downloadUrl(video));

    sockets[0].receive({ type: 'file_changed', version: 'missing' });
    await Bun.sleep(0);
    expect(videoPlayer.calls).toEqual(['pause', 'removeAttribute:src', 'load']);
    expect(host.textContent).toBe(text.fileMissing);

    const errorHost = new FakeElement();
    mountReadOnly(video, errorHost as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    const errorPlayer = tree(errorHost).find(el => el.tagName === 'video')!;
    errorPlayer.onerror!();
    expect(tree(errorHost)).not.toContain(errorPlayer);
    expect(download(errorHost, video.filename)?.href).toBe(downloadUrl(video));
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

test('PDF preview embeds an iframe unless the browser disables it, always keeping download', async () => {
  const originalDocument = globalThis.document;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'pdfViewerEnabled');
  const file = {
    filename: 'paper.pdf', path: '/paper.pdf', asset_key: 'key+1', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'application/pdf', size: 128,
  } as const;
  Object.assign(globalThis, { document: { createElement: (tag: string) => new FakeElement(tag) } });
  const setEnabled = (value: boolean) => Object.defineProperty(globalThis.navigator, 'pdfViewerEnabled', {
    configurable: true, value,
  });
  try {
    setEnabled(true);
    const legacy = new FakeElement();
    mountReadOnly(file, legacy as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    expect(tree(legacy).find(el => el.tagName === 'iframe')).toBeUndefined();
    expect(tree(legacy).find(el => el.download === file.filename)?.href).toBe(downloadUrl(file));

    const capable = { ...file, can_embed: true };
    const host = new FakeElement();
    mountReadOnly(capable, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    const frame = tree(host).find(el => el.tagName === 'iframe')!;
    expect(frame.src).toBe(rawUrl(file));
    expect(frame.title).toBe(file.filename);
    expect(tree(host).find(el => el.download === file.filename)?.href).toBe(downloadUrl(file));

    setEnabled(false);
    const fallbackHost = new FakeElement();
    mountReadOnly(capable, fallbackHost as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    expect(tree(fallbackHost).find(el => el.tagName === 'iframe')).toBeUndefined();
    expect(tree(fallbackHost).find(el => el.download === file.filename)?.href).toBe(downloadUrl(file));
  } finally {
    Object.assign(globalThis, { document: originalDocument });
    if (descriptor) Object.defineProperty(globalThis.navigator, 'pdfViewerEnabled', descriptor);
    else delete (globalThis.navigator as any).pdfViewerEnabled;
  }
});

class FakeFontFace {
  load = () => new Promise<FakeFontFace>((resolve, reject) => {
    this.settle = { resolve: () => resolve(this), reject };
  });
  settle!: { resolve: () => void; reject: (error: Error) => void };
  constructor(public family: string, public source: string) {
    faces.push(this);
  }
}

let faces: FakeFontFace[];

test('font preview registers loaded faces, ignores late loads, and releases on refresh/delete', async () => {
  const originalDocument = globalThis.document;
  const originalFontFace = globalThis.FontFace;
  const font = {
    filename: 'demo.ttf', path: '/demo.ttf', asset_key: 'key+1', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'font/ttf', size: 128,
  } as const;
  const added: FakeFontFace[] = [];
  const deleted: FakeFontFace[] = [];
  faces = [];
  Object.assign(globalThis, {
    FontFace: FakeFontFace,
    document: {
      createElement: (tag: string) => new FakeElement(tag),
      fonts: { add: (face: FakeFontFace) => added.push(face), delete: (face: FakeFontFace) => deleted.push(face) },
    },
    fetch: async () => Response.json({ ...font, version: 'v2' }),
  });
  const host = new FakeElement();
  const download = () => tree(host).find(el => el.download === font.filename);
  try {
    mountReadOnly(font, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    expect(faces).toHaveLength(1);
    expect(download()?.href).toBe(downloadUrl(font));

    // A newer version arrives before the first face settles; its late result must be ignored.
    sockets[0].receive({ type: 'file_changed', version: 'v2' });
    await Bun.sleep(0);
    expect(faces).toHaveLength(2);
    faces[0].settle.resolve();
    await Bun.sleep(0);
    expect(added).toEqual([]);
    faces[1].settle.resolve();
    await Bun.sleep(0);
    expect(added).toEqual([faces[1]]);
    expect(faces[1].source).toContain('api/raw?s=key%2B1&v=v2');
    expect(tree(host).some(el => el.tagName === 'textarea')).toBe(true);
    expect(download()?.href).toBe(downloadUrl(font));

    sockets[0].receive({ type: 'file_changed', version: 'missing' });
    await Bun.sleep(0);
    expect(deleted).toContain(faces[1]);
    expect(host.textContent).toBe(text.fileMissing);
  } finally {
    Object.assign(globalThis, { document: originalDocument, FontFace: originalFontFace });
  }
});

test('font preview keeps the download when face loading fails', async () => {
  const originalDocument = globalThis.document;
  const originalFontFace = globalThis.FontFace;
  const font = {
    filename: 'broken.woff2', path: '/broken.woff2', asset_key: 'key+1', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'font/woff2', size: 128,
  } as const;
  const added: FakeFontFace[] = [];
  faces = [];
  Object.assign(globalThis, {
    FontFace: FakeFontFace,
    document: {
      createElement: (tag: string) => new FakeElement(tag),
      fonts: { add: (face: FakeFontFace) => added.push(face), delete() {} },
    },
  });
  const host = new FakeElement();
  try {
    mountReadOnly(font, host as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    faces[0].settle.reject(new Error('bad font'));
    await Bun.sleep(0);
    expect(added).toEqual([]);
    expect(tree(host).find(el => el.download === font.filename)?.href).toBe(downloadUrl(font));
  } finally {
    Object.assign(globalThis, { document: originalDocument, FontFace: originalFontFace });
  }
});

test('read-only PUT refreshes the disk state instead of invalidating the key', async () => {
  Object.assign(globalThis, { fetch: async () => Response.json({ error: 'read-only file' }, { status: 403 }) });
  expect(await saveFile('draft', 'old')).toBeNull();
});

test('read-only PUT recognizes the stable code even when the message wording changes', async () => {
  Object.assign(globalThis, { fetch: async () => Response.json({ error: 'future wording', code: 'read_only' }, { status: 403 }) });
  expect(await saveFile('draft', 'old')).toBeNull();
});

test('a temporary preview reloads when the server restores editable text', async () => {
  const originalDocument = globalThis.document;
  const file = {
    filename: 'note.md', path: '/note.md', asset_key: 'key', version: 'v1',
    mtime_ms: 1, kind: 'binary', read_only: true, mime: 'application/octet-stream', size: 5,
  } as const;
  Object.assign(window.location, { reload: () => actions.push('reload') });
  Object.assign(globalThis, {
    document: { createElement: () => new FakeElement() },
    fetch: async () => Response.json({ ...file, version: 'v2', read_only: false, content: 'restored' }),
  });
  try {
    mountReadOnly(file, new FakeElement() as unknown as HTMLElement, new EventTarget() as HTMLButtonElement);
    sockets[0].receive({ type: 'file_changed', version: 'v2' });
    await Bun.sleep(0);
    expect(actions).toContain('reload');
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

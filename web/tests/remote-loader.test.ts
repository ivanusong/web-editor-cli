import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { loadRemoteOrEmbedded } from '../src/remote-loader.ts';

const source = 'https://static.example.com/wedit';
const manifest = {
  version: '0.1.0', protocol: 1, entry: './assets/editor.js',
  styles: ['./assets/base.css', './assets/theme.css'],
};
const readOnlyManifest = { ...manifest, capabilities: ['read-only'] };
const original = { document: globalThis.document, fetch: globalThis.fetch };
const remote = { startEditor: mock(async () => {}) };
const embedded = { startEditor: mock(async () => {}) };
const fallback = mock(async () => embedded);
const importModule = mock(async (_url: string) => remote);
const entryBody = 'export function startEditor() {}';
const cacheHeaders = { 'cache-control': 'public, max-age=31536000, immutable' };
const links: HTMLLinkElement[] = [];
let respond: () => Promise<Response>;
let respondEntry: (url: URL | string, init: RequestInit) => Promise<Response>;
const request = mock((url: URL | string, init: RequestInit) =>
  String(url).endsWith('/manifest.json') ? respond() : respondEntry(url, init));
const manifestRequests = () => request.mock.calls.filter(([url]) => String(url).endsWith('/manifest.json')).length;
let append: (link: HTMLLinkElement) => void;

beforeEach(() => {
  spyOn(console, 'warn').mockImplementation(() => {});
  respond = async () => Response.json(manifest);
  respondEntry = async () => new Response(entryBody, { headers: cacheHeaders });
  append = link => link.onload?.(new Event('load'));
  Object.assign(globalThis, {
    fetch: request,
    document: {
      createElement: () => ({ remove: mock(() => {}) }),
      head: { append(link: HTMLLinkElement) { links.push(link); append(link); } },
    },
  });
});

afterEach(() => {
  Object.assign(globalThis, original);
  links.length = 0;
  mock.restore();
  mock.clearAllMocks();
});

test('resolves assets under the deployment directory and waits for all styles', async () => {
  const ready = Promise.withResolvers<void>();
  append = link => {
    if (links.length === 2) ready.resolve();
    else link.onload?.(new Event('load'));
  };
  const pending = loadRemoteOrEmbedded([source], fallback, { importModule });
  await ready.promise;
  await Bun.sleep(0);
  expect(fetch).toHaveBeenCalledWith(new URL(source + '/manifest.json'),
    expect.objectContaining({ credentials: 'omit', cache: 'no-cache' }));
  expect(importModule).toHaveBeenCalledWith(source + '/assets/editor.js');
  expect(links.map(link => link.href)).toEqual([source + '/assets/base.css', source + '/assets/theme.css']);
  expect(links.every(link => link.media === 'not all')).toBe(true);
  links[1].onload?.(new Event('load'));
  expect(await pending).toBe(remote);
  expect(links.every(link => link.media === 'all')).toBe(true);
  expect(fallback).not.toHaveBeenCalled();
  expect(remote.startEditor).not.toHaveBeenCalled();
});

test('prewarms a cacheable entry with an abortable fetch before importing the real URL', async () => {
  let entryUrl: URL | string | undefined;
  let entryInit: RequestInit | undefined;
  respondEntry = async (url, init) => {
    entryUrl = url;
    entryInit = init;
    return new Response(entryBody, { headers: cacheHeaders });
  };
  expect(await loadRemoteOrEmbedded([source], fallback, { importModule })).toBe(remote);
  expect(entryUrl).toBe(source + '/assets/editor.js');
  expect(entryInit?.mode).toBe('cors');
  expect(entryInit?.signal).toBeInstanceOf(AbortSignal);
  expect(importModule).toHaveBeenCalledTimes(1);
  expect(importModule).toHaveBeenCalledWith(source + '/assets/editor.js');
  expect(fallback).not.toHaveBeenCalled();
});

test('timeout aborts the entry prewarm download', async () => {
  const aborted = Promise.withResolvers<void>();
  let entrySignal: AbortSignal | undefined;
  respondEntry = async (_url, init) => {
    entrySignal = init.signal ?? undefined;
    const stream = new ReadableStream({
      start(controller) {
        init.signal?.addEventListener('abort', () => {
          controller.error(new DOMException('Aborted', 'AbortError'));
          aborted.resolve();
        });
      },
    });
    return new Response(stream, { headers: cacheHeaders });
  };
  expect(await loadRemoteOrEmbedded([source], fallback, { timeoutMs: 10, importModule })).toBe(embedded);
  await aborted.promise;
  expect(entrySignal?.aborted).toBe(true);
  expect(importModule).not.toHaveBeenCalled();
  expect(fallback).toHaveBeenCalledTimes(1);
});

for (const cacheControl of [undefined, 'no-cache', 'no-store', 'max-age=0']) {
  test(`uncacheable entry response (${cacheControl ?? 'missing'}) skips prewarm and imports directly`, async () => {
    let canceled = 0;
    let entryCalls = 0;
    respondEntry = async () => {
      entryCalls++;
      const stream = new ReadableStream({ cancel() { canceled++; } });
      return new Response(stream, cacheControl ? { headers: { 'cache-control': cacheControl } } : undefined);
    };
    expect(await loadRemoteOrEmbedded([source], fallback, { importModule })).toBe(remote);
    expect(entryCalls).toBe(1);
    expect(canceled).toBe(1);
    expect(importModule).toHaveBeenCalledTimes(1);
    expect(importModule).toHaveBeenCalledWith(source + '/assets/editor.js');
    expect(fallback).not.toHaveBeenCalled();
  });
}

test('entry prewarm HTTP error discards the candidate and retries the backup', async () => {
  respondEntry = async url => String(url).startsWith(source)
    ? new Response(null, { status: 502, headers: cacheHeaders })
    : new Response(entryBody, { headers: cacheHeaders });
  expect(await loadRemoteOrEmbedded([source, backup], fallback, { importModule })).toBe(remote);
  expect(importModule).toHaveBeenCalledTimes(1);
  expect(importModule).toHaveBeenCalledWith(backup + '/assets/editor.js');
  expect(links).toHaveLength(4);
  for (const link of links.slice(0, 2)) expect(link.remove).toHaveBeenCalledTimes(1);
  expect(fallback).not.toHaveBeenCalled();
});

for (const [name, response] of [
  ['offline', () => Promise.reject(new Error('offline'))],
  ['HTTP error', async () => new Response(null, { status: 404 })],
  ['invalid JSON', async () => new Response('!')],
  ['incompatible protocol', async () => Response.json({ ...manifest, protocol: 2 })],
  ['absolute entry', async () => Response.json({ ...manifest, entry: 'https://other.example/app.js' })],
  ['missing entry', async () => Response.json({ ...manifest, entry: null })],
  ['non-array capabilities', async () => Response.json({ ...manifest, capabilities: 'read-only' })],
  ['non-string capability', async () => Response.json({ ...manifest, capabilities: [1] })],
] as const) {
  test(`${name} falls back before requesting assets`, async () => {
    respond = response;
    expect(await loadRemoteOrEmbedded([source], fallback, { importModule })).toBe(embedded);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(importModule).not.toHaveBeenCalled();
    expect(links).toHaveLength(0);
  });
}

for (const failure of ['CSS', 'JS', 'missing export', 'timeout']) {
  test(`${failure} removes remote styles and selects the embedded editor once`, async () => {
    const late = Promise.withResolvers<typeof remote>();
    if (failure === 'CSS') append = link => link.onerror?.(new Event('error'));
    const editor = await loadRemoteOrEmbedded([source], fallback, {
      timeoutMs: failure === 'timeout' ? 10 : 5000,
      importModule: async () => {
        if (failure === 'JS') throw new Error('import failed');
        if (failure === 'missing export') return {};
        return failure === 'timeout' ? late.promise : remote;
      },
    });
    expect(editor).toBe(embedded);
    await editor.startEditor();
    late.resolve(remote);
    await Bun.sleep(0);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(remote.startEditor).not.toHaveBeenCalled();
    expect(embedded.startEditor).toHaveBeenCalledTimes(1);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.remove).toHaveBeenCalledTimes(1);
      expect(link.media).toBe('not all');
    }
  });
}

test('a manifest arriving after timeout cannot start resource loading', async () => {
  const late = Promise.withResolvers<Response>();
  respond = () => late.promise;
  expect(await loadRemoteOrEmbedded([source], fallback, { timeoutMs: 10, importModule })).toBe(embedded);
  late.resolve(Response.json(manifest));
  await Bun.sleep(0);
  expect(importModule).not.toHaveBeenCalled();
  expect(links).toHaveLength(0);
});

test('an embedded failure propagates to the startup error handler without a retry', async () => {
  respond = async () => new Response(null, { status: 503 });
  const failure = new Error('embedded editor unavailable');
  const fail = mock(async () => { throw failure; });
  await expect(loadRemoteOrEmbedded([source], fail)).rejects.toBe(failure);
  expect(fail).toHaveBeenCalledTimes(1);
});

const backup = 'https://backup.example.com/app';

test('a fast primary avoids probing the backup', async () => {
  expect(await loadRemoteOrEmbedded([source, backup], fallback, { importModule })).toBe(remote);
  expect(manifestRequests()).toBe(1);
});

test('a slow primary loses the staggered race and cannot mount a late bundle', async () => {
  const late = Promise.withResolvers<Response>();
  const times: number[] = [];
  respond = async () => {
    times.push(performance.now());
    return times.length === 1 ? late.promise : Response.json(manifest);
  };
  const result = await loadRemoteOrEmbedded([source, backup, 'https://unused.example'], fallback, { importModule });
  expect(result).toBe(remote);
  expect(times).toHaveLength(2);
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(290);
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
  late.resolve(Response.json(manifest));
  await Bun.sleep(0);
  expect(importModule).toHaveBeenCalledTimes(1);
  expect(importModule).toHaveBeenCalledWith(backup + '/assets/editor.js');
});

test('incompatible metadata advances immediately even with a short total budget', async () => {
  let attempts = 0;
  respond = async () => Response.json({ ...manifest, protocol: ++attempts === 1 ? 9 : 1 });
  expect(await loadRemoteOrEmbedded([source, backup], fallback, { importModule, timeoutMs: 150 })).toBe(remote);
  expect(importModule).toHaveBeenCalledTimes(1);
  expect(importModule).toHaveBeenCalledWith(backup + '/assets/editor.js');
});

for (const asset of ['CSS', 'JS']) {
  test(`broken ${asset} retries a complete bundle from the backup`, async () => {
    append = link => {
      if (asset === 'CSS' && link.href.startsWith(source)) link.onerror?.(new Event('error'));
      else link.onload?.(new Event('load'));
    };
    const result = await loadRemoteOrEmbedded([source, backup], fallback, {
      importModule: async url => {
        if (url.startsWith(source)) {
          if (asset === 'JS') throw new Error('missing module');
          return { startEditor: mock() };
        }
        return remote;
      },
    });
    expect(result).toBe(remote);
    expect(links).toHaveLength(4);
    for (const link of links.slice(0, 2)) expect(link.remove).toHaveBeenCalledTimes(1);
    for (const link of links.slice(2)) {
      expect(link.href.startsWith(backup)).toBe(true);
      expect(link.media).toBe('all');
    }
    expect(fallback).not.toHaveBeenCalled();
  });
}

test('exhaustion falls back once, without starting the embedded editor during the race', async () => {
  respond = async () => new Response(null, { status: 404 });
  expect(await loadRemoteOrEmbedded([source, backup], fallback, { importModule })).toBe(embedded);
  expect(manifestRequests()).toBe(2);
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(importModule).not.toHaveBeenCalled();
});

test('read-only sessions accept candidates declaring the read-only capability', async () => {
  respond = async () => Response.json({ ...manifest, capabilities: ['preview', 'read-only'] });
  expect(await loadRemoteOrEmbedded([source], fallback, { readOnly: true, importModule })).toBe(remote);
  expect(importModule).toHaveBeenCalledWith(source + '/assets/editor.js');
  expect(fallback).not.toHaveBeenCalled();
});

test('editable sessions still accept manifests with and without capabilities', async () => {
  for (const response of [manifest, readOnlyManifest]) {
    mock.clearAllMocks();
    respond = async () => Response.json(response);
    expect(await loadRemoteOrEmbedded([source], fallback, { importModule })).toBe(remote);
    expect(importModule).toHaveBeenCalledWith(source + '/assets/editor.js');
  }
  expect(fallback).not.toHaveBeenCalled();
});

test('read-only sessions skip unsupported candidates and use a capable backup', async () => {
  const third = 'https://third.example.com/editor';
  const responses = [manifest, { ...manifest, capabilities: ['preview'] }, readOnlyManifest];
  let attempts = 0;
  respond = async () => Response.json(responses[attempts++]);
  expect(await loadRemoteOrEmbedded([source, backup, third], fallback, { readOnly: true, importModule })).toBe(remote);
  expect(manifestRequests()).toBe(3);
  expect(importModule).toHaveBeenCalledTimes(1);
  expect(importModule).toHaveBeenCalledWith(third + '/assets/editor.js');
  expect(links.map(link => link.href)).toEqual([third + '/assets/base.css', third + '/assets/theme.css']);
  expect(fallback).not.toHaveBeenCalled();
});

test('read-only sessions fall back when no candidate declares read-only', async () => {
  const responses = [manifest, { ...manifest, capabilities: [] }];
  let attempts = 0;
  respond = async () => Response.json(responses[attempts++]);
  expect(await loadRemoteOrEmbedded([source, backup], fallback, { readOnly: true, importModule })).toBe(embedded);
  expect(manifestRequests()).toBe(2);
  expect(importModule).not.toHaveBeenCalled();
  expect(links).toHaveLength(0);
  expect(fallback).toHaveBeenCalledTimes(1);
});

test('a shared deadline stops pending probes before starting another source', async () => {
  const late = Promise.withResolvers<Response>();
  respond = () => late.promise;
  expect(await loadRemoteOrEmbedded([source, backup], fallback, { timeoutMs: 10, importModule })).toBe(embedded);
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
  late.resolve(Response.json(manifest));
  await Bun.sleep(310);
  expect(manifestRequests()).toBe(1);
  expect(importModule).not.toHaveBeenCalled();
  expect(fallback).toHaveBeenCalledTimes(1);
});

test('the Web build manifest advertises read-only capability', async () => {
  const { default: config } = await import('../vite.web.config.ts');
  const plugin = (config.plugins as any[]).flat(Infinity).find(entry => entry?.name === 'wedit-web-manifest');
  let source = '';
  plugin.generateBundle.call({
    error(message: string) { throw new Error(message); },
    emitFile(file: { source: string }) { source = file.source; },
  }, {}, {
    'assets/editor.js': {
      type: 'chunk', isEntry: true, fileName: 'assets/editor.js',
      exports: ['startEditor'], viteMetadata: { importedCss: ['assets/editor.css'] },
    },
  });
  const built = JSON.parse(source);
  expect(built.protocol).toBe(1);
  expect(built.capabilities).toEqual(['read-only']);
});

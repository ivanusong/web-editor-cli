import { expect, mock, spyOn, test } from 'bun:test';
import { matchPreview, mountPreview, type MountPreview } from '../src/viewers/registry.ts';
import { downloadUrl, rawUrl, type ReadOnlyFile } from '../src/api.ts';
import { formatSize, resolvePreview, selectViewer } from '../src/viewer.ts';

const legacy = {
  filename: 'note.MD', path: '/note.MD', asset_key: 'a+b#c',
  version: 'v1', mtime_ms: 1, content: '',
};

test('legacy text responses still select Markdown or source, including empty files', () => {
  expect(selectViewer(legacy).mode).toBe('markdown');
  expect(selectViewer({ ...legacy, filename: 'note.mdx' }).mode).toBe('source');
  expect(selectViewer({ ...legacy, filename: 'unknown' }).mode).toBe('source');
  expect(() => selectViewer({ ...legacy, content: undefined } as any)).toThrow();
});

test('read-only metadata takes precedence over extension and does not require content', () => {
  const { content, ...metadata } = legacy;
  for (const kind of ['binary', 'text'] as const) {
    const file = { ...metadata, kind, mime: 'application/octet-stream', size: 10 * 1024 ** 3, read_only: true } as const;
    expect(selectViewer(file).mode).toBe('read-only');
    expect(downloadUrl(file)).toBe('api/raw?s=a%2Bb%23c&download=1');
  }
});

test('metadata sizes use binary units without truncating large values', () => {
  expect(formatSize(0)).toBe('0 B');
  expect(formatSize(1024)).toBe('1 KiB');
  expect(formatSize(10 * 1024 ** 3)).toBe('10 GiB');
});

test('read-only raw URL includes the version while downloads keep their own URL', () => {
  const file = {
    filename: 'photo.png', path: '/photo.png', asset_key: 'a+b#c',
    version: 'v1/2', mtime_ms: 1, kind: 'binary', mime: 'image/png', size: 10, read_only: true,
  } as const;
  expect(rawUrl(file)).toBe('api/raw?s=a%2Bb%23c&v=v1%2F2');
  expect(downloadUrl(file)).toBe('api/raw?s=a%2Bb%23c&download=1');
});

const binary: ReadOnlyFile = {
  filename: 'note.md', path: '/note.md', version: 'v1', asset_key: 'key', mtime_ms: 1,
  read_only: true, kind: 'binary', size: 10, mime: 'application/octet-stream',
};

test('native previews select binary MIME types even with misleading filenames', () => {
  const formats = {
    image: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
      'image/x-icon', 'image/vnd.microsoft.icon', 'image/apng'],
    font: ['font/ttf', 'font/otf', 'font/woff', 'font/woff2', 'application/font-sfnt', 'application/font-woff'],
    audio: ['audio/mpeg'],
    video: ['video/mp4'],
    pdf: ['application/pdf'],
  };
  for (const [id, types] of Object.entries(formats)) {
    for (const mime of types) {
      const file = { ...binary, mime, can_embed: true };
      expect(resolvePreview(file)?.id).toBe(id);
      expect(resolvePreview({ ...file, kind: 'text' })).toBeUndefined();
      expect(resolvePreview({ ...file, version: 'missing' })).toBeUndefined();
    }
  }
});

test('unsupported files and PDFs without embed support keep the download card', () => {
  for (const mime of ['image/vnd.adobe.photoshop', 'application/octet-stream',
    'text/plain', 'application/pdf', 'image/tiff', 'audio', 'video']) {
    expect(resolvePreview({ ...binary, filename: 'image.png', mime })).toBeUndefined();
  }
  expect(resolvePreview({ ...binary, mime: 'image/svg+xml' })?.id).toBe('image');
  expect(resolvePreview({ ...binary, mime: 'application/pdf', can_embed: false })).toBeUndefined();
  expect(selectViewer({ ...legacy, filename: 'logo.svg', content: '<svg/>' }).mode).toBe('source');
});

const context = () => ({ file: binary, meta: {} as HTMLElement, show: mock(), fallback: mock() });

test('first match wins without loading other previews, and cleanup runs once', async () => {
  const release = mock();
  const first = { id: 'first', matches: () => true, load: mock(async () => () => release) };
  const second = { ...first, id: 'second', load: mock() };
  const entry = matchPreview(binary, [first, second]);
  expect(entry).toBe(first);
  expect(first.load).not.toHaveBeenCalled();
  const dispose = mountPreview(entry!, context());
  await Promise.resolve();
  expect(first.load).toHaveBeenCalledTimes(1);
  expect(second.load).not.toHaveBeenCalled();
  dispose();
  dispose();
  expect(release).toHaveBeenCalledTimes(1);
});

test('a late import cannot replace a newer preview', async () => {
  const pending = Promise.withResolvers<MountPreview>();
  const render = mock();
  const ctx = context();
  const dispose = mountPreview({ id: 'late', matches: () => true, load: () => pending.promise }, ctx);
  expect(ctx.fallback).toHaveBeenCalledTimes(1);
  dispose();
  pending.resolve(render);
  await pending.promise;
  expect(render).not.toHaveBeenCalled();
});

test('import or mount failures fall back to download', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const fail = (): never => { throw new Error('unavailable'); };
    for (const load of [fail, () => fail, async () => fail()]) {
      const ctx = context();
      mountPreview({ id: 'broken', matches: () => true, load }, ctx);
      await Bun.sleep(0);
      expect(ctx.fallback).toHaveBeenCalled();
    }
    expect(warn).toHaveBeenCalledTimes(3);
  } finally {
    warn.mockRestore();
  }
});

test('only the full catalog adds matches, without shadowing native previews', () => {
  const extension = { id: 'extra', matches: () => true, load: mock() };
  expect(resolvePreview(binary)).toBeUndefined();
  expect(resolvePreview(binary, [extension])).toBe(extension);
  expect(resolvePreview({ ...binary, mime: 'image/png' }, [extension])?.id).toBe('image');
  expect(resolvePreview({ ...binary, kind: 'text' }, [extension])).toBeUndefined();
  expect(extension.load).not.toHaveBeenCalled();
});

import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { extensions } from '../src/extensions/index.ts';
import { mount } from '../src/extensions/docx.ts';
import { resolvePreview } from '../src/viewer.ts';
import { rawUrl, type ReadOnlyFile } from '../src/api.ts';

const file: ReadOnlyFile = {
  kind: 'binary', mime: 'application/zip', read_only: true, size: 10,
  filename: 'Report.DOCX', path: '/Report.DOCX', version: 'v1', asset_key: 'key', mtime_ms: 1,
};
const original = { fetch: globalThis.fetch, document: globalThis.document };
afterEach(() => { Object.assign(globalThis, original); });

test('only the full build recognizes DOCX, including generic ZIP responses', () => {
  expect(resolvePreview(file)).toBeUndefined();
  const match = (props: Partial<ReadOnlyFile>) => resolvePreview({ ...file, ...props }, extensions)?.id;
  expect(match({})).toBe('docx');
  expect(match({ mime: 'application/octet-stream' })).toBe('docx');
  expect(match({ filename: 'file.bin', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toBe('docx');
  expect(match({ filename: 'report.zip' })).toBeUndefined();
  expect(match({ filename: 'report.doc' })).toBeUndefined();
  expect(match({ kind: 'text' })).toBeUndefined();
  expect(match({ mime: 'image/png' })).toBe('image');
});

const context = () => ({ file, meta: {} as HTMLElement, show: mock(), fallback: mock() });

test('oversized DOCX keeps the download without fetching the archive', () => {
  const ctx = context();
  const request = mock();
  Object.assign(globalThis, { fetch: request });
  mount({ ...ctx, file: { ...file, size: 100 * 1024 ** 2 + 1 } });
  expect(request).not.toHaveBeenCalled();
  expect(ctx.fallback).toHaveBeenCalledTimes(1);
});

test('changing files cancels the versioned request and ignores a late response', async () => {
  const ctx = context();
  const pending = Promise.withResolvers<Response>();
  const request = mock(() => pending.promise);
  Object.assign(globalThis, { fetch: request });
  const release = mount(ctx);
  const [url, options] = request.mock.calls[0];
  expect(url).toBe(rawUrl(file));
  release?.();
  expect(options.signal.aborted).toBe(true);
  pending.resolve(new Response('invalid'));
  await Bun.sleep(0);
  expect(ctx.fallback).toHaveBeenCalledTimes(1);
  expect(ctx.show).not.toHaveBeenCalled();
});

test('broken archives return to the download card', async () => {
  const ctx = context();
  const done = Promise.withResolvers<void>();
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  Object.assign(globalThis, {
    fetch: async () => new Response('not a zip'),
    document: { createElement: () => ({}) },
  });
  try {
    mount({ ...ctx, fallback(note) {
      ctx.fallback(note);
      if (ctx.fallback.mock.calls.length === 2) done.resolve();
    } });
    await done.promise;
    expect(ctx.show).not.toHaveBeenCalled();
    expect(ctx.fallback.mock.calls[1][0]).not.toBe(ctx.fallback.mock.calls[0][0]);
  } finally {
    warn.mockRestore();
  }
});

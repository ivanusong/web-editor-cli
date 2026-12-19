import { expect, test } from 'bun:test';
import { downloadUrl } from '../src/api.ts';
import { formatSize, selectViewer } from '../src/viewer.ts';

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

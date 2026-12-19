import { expect, test } from 'bun:test';
import { downloadUrl, rawUrl } from '../src/api.ts';
import { documentKind, formatSize, isPreviewImage, mediaKind, selectViewer } from '../src/viewer.ts';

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

test('native image preview accepts common binary bitmaps but rejects SVG, PSD and text', () => {
  const { content, ...metadata } = legacy;
  const image = (mime: string, kind: 'binary' | 'text' = 'binary') => ({
    ...metadata, kind, mime, size: 10, read_only: true,
  } as const);
  for (const mime of [
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
    'image/x-icon', 'image/vnd.microsoft.icon', 'image/apng',
  ]) {
    expect(isPreviewImage(image(mime))).toBe(true);
  }
  for (const mime of [
    'image/svg+xml', 'image/vnd.adobe.photoshop', 'application/octet-stream',
    'text/plain', 'application/pdf', 'image/tiff',
  ]) {
    expect(isPreviewImage(image(mime))).toBe(false);
  }
  expect(isPreviewImage(image('image/png', 'text'))).toBe(false);
});

test('editable SVG files still open in the source editor', () => {
  expect(selectViewer({ ...legacy, filename: 'logo.svg', content: '<svg/>' }).mode).toBe('source');
});

test('mediaKind dispatches binary audio and video MIME types only', () => {
  const { content, ...metadata } = legacy;
  const file = (mime: string, kind: 'binary' | 'text' = 'binary') => ({
    ...metadata, kind, mime, size: 10, read_only: true,
  } as const);
  expect(mediaKind(file('audio/mpeg'))).toBe('audio');
  expect(mediaKind(file('video/mp4'))).toBe('video');
  expect(mediaKind(file('audio/mpeg', 'text'))).toBeUndefined();
  for (const mime of ['image/png', 'application/octet-stream', 'text/plain', 'audio', 'video']) {
    expect(mediaKind(file(mime))).toBeUndefined();
  }
});

test('documentKind recognizes binary PDFs and font files only', () => {
  const { content, ...metadata } = legacy;
  const file = (mime: string, kind: 'binary' | 'text' = 'binary') => ({
    ...metadata, kind, mime, size: 10, read_only: true,
  } as const);
  expect(documentKind(file('application/pdf'))).toBe('pdf');
  for (const mime of [
    'application/pdf', 'font/ttf', 'font/otf', 'font/woff',
    'font/woff2', 'application/font-sfnt', 'application/font-woff',
  ]) {
    expect(documentKind(file(mime, 'text'))).toBeUndefined();
  }
  for (const mime of [
    'font/ttf', 'font/otf', 'font/woff', 'font/woff2',
    'application/font-sfnt', 'application/font-woff',
  ]) {
    expect(documentKind(file(mime))).toBe('font');
  }
  for (const mime of ['text/plain', 'application/octet-stream', 'image/png']) {
    expect(documentKind(file(mime))).toBeUndefined();
  }
});

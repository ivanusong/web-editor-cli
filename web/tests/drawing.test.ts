import { expect, test } from 'bun:test';
import { createTLSchema } from '@tldraw/tlschema';
import { readDrawing } from '../src/extensions/drawing.ts';

function file(records: unknown[]) {
  return JSON.stringify({ tldrawFileFormatVersion: 1, schema: createTLSchema().serialize(), records });
}

test('drawing preserves page order, stacking and grouped shapes, with embedded images only', () => {
  const book = readDrawing(file([
    { typeName: 'page', id: 'page:b', index: 'a2' },
    { typeName: 'page', id: 'page:a', index: 'a1' },
    { typeName: 'shape', id: 'shape:b', parentId: 'page:a', index: 'a2' },
    { typeName: 'shape', id: 'shape:a', parentId: 'page:a', index: 'a1' },
    { typeName: 'shape', id: 'shape:c', parentId: 'shape:a', index: 'a1' },
    { typeName: 'asset', type: 'image', id: 'asset:a', props: { src: 'data:image/png;base64,AA==' } },
    { typeName: 'asset', type: 'image', id: 'asset:b', props: { src: 'https://example.org/img.png' } },
    { typeName: 'binding', type: 'arrow', id: 'binding:a', fromId: 'shape:b', toId: 'shape:c', props: { terminal: 'end' } },
  ]));
  expect(book.pages.map(p => p.id)).toEqual(['page:a', 'page:b']);
  expect(book.children.get('page:a')?.map(s => s.id)).toEqual(['shape:a', 'shape:b']);
  expect(book.children.get('shape:a')?.[0].id).toBe('shape:c');
  expect(book.bindings.get('shape:b:end')?.toId).toBe('shape:c');
  expect([...book.images.keys()]).toEqual(['asset:a']);
});

test('invalid, newer and pageless drawings fail without rendering', () => {
  for (const value of ['{', '{}', file([]), '{"tldrawFileFormatVersion":2,"schema":{},"records":[]}']) {
    expect(() => readDrawing(value)).toThrow();
  }
});

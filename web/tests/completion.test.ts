import { expect, test } from 'bun:test';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { detectLanguage } from '../src/languages.ts';
import { documentWords } from '../src/source-editor.ts';

async function complete(file: string, doc: string, pos = doc.length) {
  const language = await detectLanguage(file)?.load();
  const state = EditorState.create({
    doc,
    extensions: [
      language ?? [],
      EditorState.languageData.of(() => [{ autocomplete: documentWords }]),
    ],
  });
  return documentWords(new CompletionContext(state, pos, false));
}

test('uses document words only without a language completion source', async () => {
  const doc = 'customerName\ncus';
  for (const file of ['notes.txt', 'data.json', 'config.yaml']) {
    const result = await complete(file, doc);
    expect(result?.options.map(option => option.label)).toContain('customerName');
  }
  expect(await complete('query.sql', doc)).toBeNull();
  expect(await complete('index.ts', doc)).toBeNull();
});

test('keeps completion offsets in the original document when scanning nearby words', async () => {
  const before = 'distantWord' + '\n'.repeat(30_000) + 'nearbyWord\nnea';
  const result = await complete('notes.txt', before + '\n'.repeat(30_000), before.length);
  expect(result?.from).toBe(before.length - 3);
  expect(result?.options.map(option => option.label)).toEqual(['nearbyWord']);
});

test('slice edges do not leak truncated words into nearby-word completion', async () => {
  // The left cut lands inside a long identifier, the right cut inside newlines.
  const head = 'A'.repeat(30_000) + '\nnearbyWord\nnea' + '\n'.repeat(30_000);
  const headResult = await complete('notes.txt', head, 30_015);
  expect(headResult?.from).toBe(head.length - 30_000 - 3);
  expect(headResult?.options.map(option => option.label)).toEqual(['nearbyWord']);
  // The right cut lands inside a long identifier, separated from the cursor word.
  const tail = '\n'.repeat(30_000) + 'nearbyWord\nnea\n' + 'B'.repeat(30_000);
  const tailResult = await complete('notes.txt', tail, 30_014);
  expect(tailResult?.from).toBe(30_011);
  expect(tailResult?.options.map(option => option.label)).toEqual(['nearbyWord']);
});

test('cuts through surrogate pairs still drop the truncated word', async () => {
  // Non-BMP word characters: the raw ±radius offsets land mid-pair.
  const head = '\u{10400}'.repeat(30_000) + '\nnearbyWord\nnea' + '\n'.repeat(30_000);
  const headResult = await complete('notes.txt', head, 60_015);
  expect(headResult?.options.map(option => option.label)).toEqual(['nearbyWord']);
  const tail = '\n'.repeat(30_000) + 'nearbyWord\nnea\n' + '\u{10400}'.repeat(30_000);
  const tailResult = await complete('notes.txt', tail, 30_014);
  expect(tailResult?.options.map(option => option.label)).toEqual(['nearbyWord']);
});

test('cuts at the document edges do not filter complete words', async () => {
  const atStart = await complete('notes.txt', 'nea' + '\n'.repeat(60_000), 3);
  expect(atStart?.options ?? []).toEqual([]);
  const atEnd = await complete('notes.txt', '\n'.repeat(60_000) + 'nea', 60_003);
  expect(atEnd?.options ?? []).toEqual([]);
});

test('a single-line minified dump offers no cut fragments and stays bounded', async () => {
  const result = await complete('notes.txt', 'x'.repeat(200_000), 100_000);
  expect(result?.options ?? []).toEqual([]);
});

test('nearby-word completion keeps the language word characters in the local slice', async () => {
  const doc = '\n'.repeat(30_000) + 'kebab-case\nkeb' + '\n'.repeat(30_000);
  const state = EditorState.create({
    doc,
    extensions: EditorState.languageData.of(() => [{ wordChars: '-' }, { autocomplete: documentWords }]),
  });
  const result = await documentWords(new CompletionContext(state, 30_014, false));
  expect(result?.options.map(option => option.label)).toContain('kebab-case');
});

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

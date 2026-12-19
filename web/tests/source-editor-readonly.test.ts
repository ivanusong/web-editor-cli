import { expect, test } from 'bun:test';
import { history, historyField, undoDepth } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { sourceEditorExtensions } from '../src/source-editor.ts';

function sourceState(readOnly: boolean) {
  return EditorState.create({
    doc: 'const value = 1;\n',
    extensions: sourceEditorExtensions({
      useMarkdown: false,
      readOnly,
      historyExtension: history(),
      languageExtension: [],
      wrapExtension: EditorView.lineWrapping,
      themeExtension: EditorView.darkTheme.of(false),
      updateListener: [],
    }),
  });
}

test('read-only source editor keeps viewing extensions but disables editing and editing helpers', () => {
  const readOnly = sourceState(true);
  expect(readOnly.readOnly).toBe(true);
  expect(readOnly.facet(EditorView.editable)).toBe(false);
  expect(readOnly.field(historyField, false)).toBeUndefined();
  expect(undoDepth(readOnly)).toBe(0);
  expect(readOnly.languageDataAt('autocomplete', 0)).toHaveLength(0);

  const editable = sourceState(false);
  expect(editable.readOnly).toBe(false);
  expect(editable.facet(EditorView.editable)).toBe(true);
  expect(editable.field(historyField, false)).toBeDefined();
  expect(editable.languageDataAt('autocomplete', 0)).toHaveLength(1);
});

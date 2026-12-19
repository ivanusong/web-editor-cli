import { expect, test } from 'bun:test';
import { shortcutRows } from '../src/shortcuts.ts';

test('shortcut help follows the active mode and platform', () => {
  for (const mac of [true, false]) {
    const visual = shortcutRows('wysiwyg', mac);
    const source = shortcutRows('source', mac);
    expect(visual.match(/<kbd>/g)).toHaveLength(10);
    expect(source.match(/<kbd>/g)).toHaveLength(9);
    expect(visual).toContain(mac ? '⌥⌘1–6' : 'Ctrl+Alt+1–6');
    expect(source).not.toContain('1–6');
    expect(source).toContain(mac ? '⌥⌘↑' : 'Ctrl+Alt+↑');
    for (const rows of [visual, source]) {
      expect(rows).toContain(mac ? '⌘S' : 'Ctrl+S');
      expect(rows).toContain(mac ? '⇧⌘Z' : 'Ctrl+Y');
    }
  }
});

test('read-only shortcut help drops save, undo and redo rows', () => {
  for (const mac of [true, false]) {
    const visual = shortcutRows('wysiwyg', mac, true);
    const source = shortcutRows('source', mac, true);
    expect(visual.match(/<kbd>/g)).toHaveLength(7);
    expect(source.match(/<kbd>/g)).toHaveLength(6);
    for (const rows of [visual, source]) {
      expect(rows).not.toContain(`<kbd>${mac ? '⌘S' : 'Ctrl+S'}</kbd>`);
      expect(rows).not.toContain(`<kbd>${mac ? '⌘Z' : 'Ctrl+Z'}</kbd>`);
      expect(rows).not.toContain(`<kbd>${mac ? '⇧⌘Z' : 'Ctrl+Y'}</kbd>`);
    }
    expect(visual).toContain(mac ? '⌘B' : 'Ctrl+B');
    expect(source).toContain(mac ? '⌥↑' : 'Alt+↑');
  }
});

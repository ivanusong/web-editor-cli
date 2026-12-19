import { expect, mock, spyOn, test } from 'bun:test';

test('only the entry starts the editor and a failed startup is not repeated', async () => {
  const failure = new Error('cannot mount');
  const mount = mock(() => { throw failure; });
  const detach = mock(() => {});
  const close = mock(() => {});
  const report = spyOn(console, 'error').mockImplementation(() => {});
  const { window, document } = globalThis;
  Object.assign(globalThis, {
    document: { documentElement: { style: {} }, getElementById: mount },
    window: { weditInitialSocket: { detach, socket: { close } } },
  });
  try {
    await import('../src/extensions/entry.ts');
    expect(mount).not.toHaveBeenCalled();
    const { loadEditor } = await import('../src/editor-loader.ts');
    const editor = await loadEditor();
    expect(await loadEditor()).toBe(editor);
    const { startEditor } = editor;
    expect(mount).not.toHaveBeenCalled();
    await import('../src/entry.ts');
    expect(mount).toHaveBeenCalledTimes(1);
    const startup = startEditor();
    expect(startEditor()).toBe(startup);
    await expect(startup).rejects.toBe(failure);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(1000, 'init-failed');
    expect(report).toHaveBeenCalledWith('Failed to initialize editor:', failure);
  } finally {
    report.mockRestore();
    Object.assign(globalThis, { window, document });
  }
});

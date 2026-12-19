import type { ReadOnlyFile } from '../api.ts';

export interface PreviewContext {
  file: ReadOnlyFile;
  meta: HTMLElement;
  show(frame: HTMLElement, ...actions: HTMLElement[]): void;
  fallback(note?: string): void;
}

export type MountPreview = (context: PreviewContext) => void | (() => void);

export interface Preview {
  id: string;
  matches(file: ReadOnlyFile): boolean;
  load(): MountPreview | Promise<MountPreview>;
}

// Registration order is priority. Text, even if oversized, never enters a binary viewer.
export function matchPreview(file: ReadOnlyFile, entries: readonly Preview[]) {
  if (file.kind !== 'binary' || file.version === 'missing') return;
  return entries.find(entry => entry.matches(file));
}

export function mountPreview(entry: Preview, context: PreviewContext) {
  let active = true;
  let release: ReturnType<MountPreview>;
  const mount = (render: MountPreview) => {
    if (active) release = render(context);
  };
  const fail = (error: unknown) => {
    if (!active) return;
    console.warn(`Failed to load preview: ${entry.id}`, error);
    context.fallback();
  };
  try {
    const loaded = entry.load();
    if (typeof loaded === 'function') mount(loaded);
    else {
      // Keep the download available while loading. Imports can finish after a refresh.
      context.fallback();
      void loaded.then(mount).catch(fail);
    }
  } catch (error) {
    fail(error);
  }
  return () => {
    if (!active) return;
    active = false;
    release?.();
  };
}

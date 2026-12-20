import type { ReadOnlyFile } from '../api.ts';

export interface PreviewContext<F = ReadOnlyFile> {
  file: F;
  meta: HTMLElement;
  show(frame: HTMLElement, ...actions: HTMLElement[]): void;
  fallback(note?: string): void;
}

export type MountPreview = (context: PreviewContext) => void | (() => void);

export interface Preview {
  id: string;
  matches(file: ReadOnlyFile): boolean;
  mount: MountPreview;
}

// Registration order is priority. Text, even if oversized, never enters a binary viewer.
export function matchPreview(file: ReadOnlyFile, entries: readonly Preview[]) {
  if (file.kind !== 'binary' || file.version === 'missing') return;
  return entries.find(entry => entry.matches(file));
}

export function mountPreview(entry: Preview, context: PreviewContext) {
  let active = true;
  const release = entry.mount(context);
  return () => {
    if (!active) return;
    active = false;
    release?.();
  };
}

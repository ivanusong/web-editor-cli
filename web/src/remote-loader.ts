import { WEB_PROTOCOL } from './web-protocol.ts';

type Editor = typeof import('./editor-module.ts');

function loadStyle(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve, reject) => {
    link.rel = 'stylesheet';
    link.crossOrigin = 'anonymous';
    link.media = 'not all';
    link.onload = () => resolve();
    link.onerror = () => reject(new Error('Failed to load editor stylesheet'));
    document.head.append(link);
  });
}

// Keep the fallback lazy. Importing the embedded module also loads its styles.
export async function loadRemoteOrEmbedded(
  source: string,
  loadEmbedded: () => Promise<Editor>,
  { timeoutMs = 5000, importModule = (url: string) => import(/* @vite-ignore */ url) } = {},
): Promise<Editor> {
  const controller = new AbortController();
  const { signal } = controller;
  const links: HTMLLinkElement[] = [];

  async function loadRemote(): Promise<Editor> {
    const base = new URL(source);
    if (!/^https?:$/.test(base.protocol)) throw new Error('Invalid Web source');
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    const url = new URL('manifest.json', base);
    const response = await fetch(url, { signal, cache: 'no-cache', credentials: 'omit' });
    if (!response.ok) throw new Error(`Web manifest HTTP ${response.status}`);
    const manifest = await response.json();
    signal.throwIfAborted();
    if (manifest?.protocol !== WEB_PROTOCOL || typeof manifest.version !== 'string' ||
        !manifest.version.trim() || !Array.isArray(manifest.styles) || !manifest.styles.length) {
      throw new Error('Invalid or incompatible Web manifest');
    }

    function asset(path: unknown) {
      if (typeof path !== 'string' || !path.startsWith('./') || path.length <= 2) {
        throw new Error('Invalid asset path');
      }
      return new URL(path, response.url || url).href;
    }
    const entry = asset(manifest.entry);
    for (const path of manifest.styles) {
      const link = document.createElement('link');
      link.href = asset(path);
      links.push(link);
    }
    const [editor] = await Promise.all([importModule(entry), ...links.map(loadStyle)]);
    if (typeof editor?.startEditor !== 'function') throw new Error('Missing startEditor export');
    return editor;
  }

  // Dynamic import cannot be cancelled. Only the winning result may activate styles.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Remote editor timed out')), timeoutMs);
  });
  try {
    const editor = await Promise.race([loadRemote(), timeout]);
    for (const link of links) link.media = 'all';
    return editor;
  } catch (error) {
    controller.abort();
    for (const link of links) link.remove();
    console.warn('Using embedded editor:', error);
    return loadEmbedded();
  } finally {
    clearTimeout(timer);
  }
}

import { READ_ONLY_CAPABILITY, WEB_PROTOCOL } from './web-protocol.ts';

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

async function fetchManifest(source: string, signal: AbortSignal, readOnly: boolean) {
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
  // Legacy manifests omit capabilities and only support editable sessions.
  const capabilities = manifest.capabilities ?? [];
  if (!Array.isArray(capabilities) || capabilities.some((cap: unknown) => typeof cap !== 'string')) {
    throw new Error('Invalid or incompatible Web manifest');
  }
  if (readOnly && !capabilities.includes(READ_ONLY_CAPABILITY)) {
    throw new Error('Web source does not support read-only sessions');
  }

  function asset(path: unknown) {
    if (typeof path !== 'string' || !path.startsWith('./') || path.length <= 2) {
      throw new Error('Invalid asset path');
    }
    return new URL(path, response.url || url).href;
  }
  const entry = asset(manifest.entry);
  const styles: string[] = manifest.styles.map(asset);
  return { entry, styles };
}

function isLongTermCacheable(headers: Headers): boolean {
  const directives = (headers.get('cache-control') ?? '').split(',').map(d => d.trim().toLowerCase());
  if (directives.some(d => d === 'no-store' || d === 'no-cache')) return false;
  return directives.some(d => {
    if (d === 'immutable') return true;
    const match = /^max-age\s*=\s*"?(\d+)"?$/.exec(d);
    return match !== null && Number(match[1]) > 0;
  });
}

// Prewarm through an abortable fetch; blob URLs would break relative chunk imports, so
// import the real URL and rely on this HTTP cache entry. Skip unless long-term cacheable
// to avoid downloading the entry twice.
async function prewarmEntry(entry: string, signal: AbortSignal): Promise<void> {
  const response = await globalThis.fetch(entry, { signal, mode: 'cors' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Web entry HTTP ${response.status}`);
  }
  if (!isLongTermCacheable(response.headers)) {
    await response.body?.cancel();
    return;
  }
  await response.arrayBuffer();
  signal.throwIfAborted();
}

// Keep the fallback lazy. Importing the embedded module also loads its styles.
export async function loadRemoteOrEmbedded(
  sources: string[],
  loadEmbedded: () => Promise<Editor>,
  { timeoutMs = 5000, readOnly = false, importModule = (url: string) => import(/* @vite-ignore */ url) } = {},
): Promise<Editor> {
  const controller = new AbortController();
  const { signal } = controller;
  const links: HTMLLinkElement[] = [];
  let stagger: ReturnType<typeof setTimeout> | undefined;

  async function loadRemote(): Promise<Editor> {
    type Candidate = { index: number; assets?: Awaited<ReturnType<typeof fetchManifest>> };
    const pending = new Map<number, Promise<Candidate>>();
    let next = 0;
    while (!signal.aborted && (pending.size || next < sources.length)) {
      if (next < sources.length) {
        const index = next++;
        pending.set(index, fetchManifest(sources[index], signal, readOnly).then(
          assets => ({ index, assets }),
          () => ({ index }),
        ));
      }

      // Only race manifests. Pause new probes while trying a compatible bundle.
      const probes: Promise<Candidate | null>[] = [...pending.values()];
      if (next < sources.length) {
        probes.push(new Promise(resolve => {
          stagger = setTimeout(() => resolve(null), 300);
        }));
      }
      const winner = await Promise.race(probes);
      clearTimeout(stagger);
      if (!winner) continue;
      pending.delete(winner.index);
      signal.throwIfAborted();
      if (!winner.assets) continue;

      const { entry, styles } = winner.assets;
      for (const href of styles) {
        const link = document.createElement('link');
        link.href = href;
        links.push(link);
      }
      try {
        const loadEntry = async () => {
          await prewarmEntry(entry, signal);
          signal.throwIfAborted();
          return importModule(entry);
        };
        const [editor] = await Promise.all([loadEntry(), ...links.map(loadStyle)]);
        if (typeof editor?.startEditor !== 'function') throw new Error('Missing startEditor export');
        return editor;
      } catch (error) {
        for (const link of links.splice(0)) link.remove();
        console.warn('Failed to load Web assets:', error);
      }
    }
    throw new Error('No compatible Web source available');
  }

  // Prewarming makes the entry download abortable; only the cached import cannot be cancelled.
  // Only the winning result may activate styles.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Remote editor timed out')), timeoutMs);
  });
  try {
    const editor = await Promise.race([loadRemote(), timeout]);
    for (const link of links) link.media = 'all';
    return editor;
  } catch (error) {
    for (const link of links.splice(0)) link.remove();
    console.warn('Using embedded editor:', error);
    return loadEmbedded();
  } finally {
    controller.abort();
    clearTimeout(stagger);
    clearTimeout(timer);
  }
}

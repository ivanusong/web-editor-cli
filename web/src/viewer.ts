import {
  connectFileSocket, downloadUrl, exitSession, fetchFile, rawUrl,
  type FilePayload, type ReadOnlyFile,
} from './api.ts';
import { text } from './i18n.ts';
import { isMarkdown } from './languages.ts';

export function selectViewer(file: FilePayload | ReadOnlyFile) {
  // A binary replacement or an oversized text file can still have a Markdown name.
  if (file.read_only) return { mode: 'read-only', file } as const;
  if (typeof file.content !== 'string') throw new Error('Missing file content');
  return { mode: isMarkdown(file.filename) ? 'markdown' : 'source', file } as const;
}

export function formatSize(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[index]}`;
}

const imageTypes = new Set([
  'image/png', 'image/apng', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon',
]);

export function isPreviewImage(file: ReadOnlyFile): boolean {
  return file.kind === 'binary' && imageTypes.has(file.mime);
}

export function mediaKind(file: ReadOnlyFile) {
  if (file.kind !== 'binary') return;
  if (file.mime.startsWith('audio/')) return 'audio';
  if (file.mime.startsWith('video/')) return 'video';
}

const fontTypes = new Set([
  'font/ttf', 'font/otf', 'font/woff', 'font/woff2',
  'application/font-sfnt', 'application/font-woff',
]);

export function documentKind(file: ReadOnlyFile) {
  if (file.kind !== 'binary') return;
  if (file.mime === 'application/pdf') return 'pdf';
  if (fontTypes.has(file.mime)) return 'font';
}

function previewFont(host: HTMLElement, file: ReadOnlyFile) {
  let active = true;
  let face: FontFace | undefined;
  host.textContent = text.loading;
  async function load() {
    // Resolve against the session page even when this module comes from a CDN.
    const url = new URL(rawUrl(file), window.location.href);
    const loaded = await new FontFace('WeditPreview', `url("${url.href}")`).load();
    if (!active) return;
    document.fonts.add(loaded);
    face = loaded;
    const sample = document.createElement('textarea');
    sample.className = 'wedit-font-sample';
    sample.spellcheck = false;
    sample.rows = 5;
    sample.value = '天地玄黄，宇宙洪荒。\nThe quick brown fox jumps over the lazy dog.\n0123456789 !? @#%&';
    host.replaceChildren(text.fontSample, sample);
  }
  void load().catch(() => {
    if (active) host.textContent = text.fontFailed;
  });
  return () => {
    active = false;
    if (face) document.fonts.delete(face);
  };
}

function renderFile(host: HTMLElement, file: ReadOnlyFile): (() => void) | undefined {
  if (file.version === 'missing') {
    host.textContent = text.fileMissing;
    return;
  }
  const name = document.createElement('strong');
  name.textContent = file.filename;
  const details = document.createElement('span');
  details.textContent = [file.mime, formatSize(file.size), text.readOnly].join(' · ');
  const download = document.createElement('a');
  download.href = downloadUrl(file);
  download.download = file.filename;
  download.textContent = text.downloadOriginal;
  download.className = 'wedit-btn';
  const doc = documentKind(file);
  if (doc === 'pdf' && file.can_embed) {
    if (navigator.pdfViewerEnabled === false) {
      host.replaceChildren(name, text.pdfUnavailable, details, download);
      return;
    }
    const frame = document.createElement('iframe');
    frame.className = 'wedit-pdf-frame';
    frame.title = file.filename;
    frame.src = rawUrl(file);
    host.replaceChildren(frame, details, download);
    return;
  }
  if (doc === 'font') {
    const label = document.createElement('label');
    label.className = 'wedit-font-preview';
    host.replaceChildren(name, label, details, download);
    return previewFont(label, file);
  }

  const kind = mediaKind(file);
  if (kind) {
    const player = document.createElement(kind);
    player.controls = true;
    player.preload = 'metadata';
    if (kind === 'video') (player as HTMLVideoElement).playsInline = true;
    const frame = document.createElement('div');
    frame.className = 'wedit-media-frame';
    frame.append(player);
    host.replaceChildren(name, frame, details, download);

    // Detaching the element alone can leave playback and range requests running.
    const release = () => {
      if (!player.onerror) return;
      player.onerror = null;
      player.pause();
      player.removeAttribute('src');
      player.load();
    };
    player.onerror = () => {
      release();
      frame.replaceChildren(text.mediaFailed);
    };
    player.src = rawUrl(file);
    return release;
  }

  if (!isPreviewImage(file)) {
    host.replaceChildren(name, details, download);
    return;
  }

  const frame = document.createElement('div');
  frame.className = 'wedit-image-frame';
  const image = document.createElement('img');
  image.alt = file.filename;
  image.decoding = 'async';
  frame.append(image);
  const actions = document.createElement('div');
  actions.className = 'wedit-image-actions';
  const zoom = document.createElement('button');
  zoom.type = 'button';
  zoom.className = 'wedit-btn';
  zoom.textContent = text.actualSize;
  zoom.hidden = true;
  zoom.onclick = () => {
    const actual = frame.classList.toggle('is-actual');
    zoom.textContent = actual ? text.fitImage : text.actualSize;
  };
  actions.append(zoom, download);
  host.replaceChildren(frame, details, actions);

  // Each refresh owns its nodes. A late decode cannot replace a newer preview.
  image.onload = () => {
    details.textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${details.textContent}`;
    zoom.hidden = false;
  };
  image.onerror = () => {
    frame.className = '';
    frame.replaceChildren(name, ' · ', text.imageFailed);
  };
  image.src = rawUrl(file);
}

export function mountReadOnly(file: ReadOnlyFile, host: HTMLElement, exit: HTMLButtonElement) {
  let version = file.version;
  let revision = 0;
  let release = renderFile(host, file);
  let failed: HTMLElement | undefined;

  const clearFailed = () => {
    failed?.remove();
    failed = undefined;
  };
  const showMessage = (message: string) => {
    release?.();
    release = undefined;
    failed = undefined;
    host.textContent = message;
  };
  const stop = () => {
    revision++;
    exit.disabled = true;
    showMessage(text.disconnectedSaved);
    window.close();
  };
  // A transient metadata failure keeps the last preview and the download
  // fallback: api/raw ignores the version parameter and serves current bytes.
  const refresh = async (id: number) => {
    try {
      const updated = await fetchFile();
      if (id !== revision) return;
      // A text session can temporarily open in preview mode after an external
      // replacement. Only the server can lift the session's read-only flag.
      if (!updated.read_only) {
        window.location.reload();
        return;
      }
      version = updated.version;
      clearFailed();
      release?.();
      release = renderFile(host, updated);
    } catch (err) {
      if (id !== revision) return;
      clearFailed();
      failed = document.createElement('div');
      failed.className = 'wedit-viewer-error';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'wedit-btn';
      retry.textContent = text.retryRead;
      retry.onclick = () => { if (!exit.disabled) void refresh(++revision); };
      failed.append(text.loadFailed + String(err), retry);
      host.append(failed);
    }
  };
  const disconnect = connectFileSocket({
    hasUnsavedChanges: () => false,
    onShutdown: stop,
    async onFileChanged(next) {
      if (exit.disabled) return;
      const id = ++revision;
      if (next === version) return;
      if (next === 'missing') {
        version = next;
        showMessage(text.fileMissing);
        return;
      }
      await refresh(id);
    },
  });
  exit.addEventListener('click', () => {
    void exitSession().catch(() => {});
    disconnect('exit-saved');
    stop();
  });
}

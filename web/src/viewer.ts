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

// Static glyphs only (no user input), so innerHTML is safe here.
const icon = (path: string, size: number) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const DOWNLOAD_ICON = icon('M12 17V3 M6 11l6 6 6-6 M19 21H5', 14);
const FILE_ICON = icon('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4', 20);

// The read-only notice lives in the topbar status; viewer meta stays mime + size.
function viewerMeta(file: ReadOnlyFile): HTMLElement {
  const meta = document.createElement('span');
  meta.className = 'wedit-viewer-meta';
  meta.textContent = `${file.mime} · ${formatSize(file.size)}`;
  return meta;
}

function downloadButton(file: ReadOnlyFile, primary = false): HTMLAnchorElement {
  const download = document.createElement('a');
  download.href = downloadUrl(file);
  download.download = file.filename;
  download.className = primary ? 'wedit-btn wedit-btn-primary' : 'wedit-btn';
  download.innerHTML = DOWNLOAD_ICON;
  download.append(text.downloadOriginal);
  return download;
}

function viewerFooter(meta: HTMLElement, ...actions: HTMLElement[]): HTMLElement {
  const footer = document.createElement('div');
  footer.className = 'wedit-viewer-footer';
  const bar = document.createElement('div');
  bar.className = 'wedit-viewer-actions';
  bar.append(...actions);
  footer.append(meta, bar);
  return footer;
}

// Fallback for files without an inline preview: download is the primary action.
function fileCard(file: ReadOnlyFile, note?: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'wedit-file-card';
  const tile = document.createElement('div');
  tile.className = 'wedit-file-icon';
  tile.innerHTML = FILE_ICON;
  const name = document.createElement('div');
  name.className = 'wedit-file-name';
  name.textContent = file.filename;
  card.append(tile, name, viewerMeta(file));
  if (note) {
    const noteEl = document.createElement('div');
    noteEl.className = 'wedit-file-note';
    noteEl.textContent = note;
    card.append(noteEl);
  }
  card.append(downloadButton(file, true));
  return card;
}

function renderFile(host: HTMLElement, file: ReadOnlyFile): (() => void) | undefined {
  if (file.version === 'missing') {
    host.textContent = text.fileMissing;
    return;
  }
  const doc = documentKind(file);
  if (doc === 'pdf' && file.can_embed) {
    if (navigator.pdfViewerEnabled === false) {
      host.replaceChildren(fileCard(file, text.pdfUnavailable));
      return;
    }
    const frame = document.createElement('iframe');
    frame.className = 'wedit-pdf-frame';
    frame.title = file.filename;
    frame.src = rawUrl(file);
    host.replaceChildren(frame, viewerFooter(viewerMeta(file), downloadButton(file)));
    return;
  }
  if (doc === 'font') {
    const label = document.createElement('label');
    label.className = 'wedit-font-preview';
    host.replaceChildren(label, viewerFooter(viewerMeta(file), downloadButton(file)));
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
    host.replaceChildren(frame, viewerFooter(viewerMeta(file), downloadButton(file)));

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
    host.replaceChildren(fileCard(file));
    return;
  }

  const frame = document.createElement('div');
  frame.className = 'wedit-image-frame';
  const image = document.createElement('img');
  image.alt = file.filename;
  image.decoding = 'async';
  frame.append(image);
  const meta = viewerMeta(file);
  const zoom = document.createElement('button');
  zoom.type = 'button';
  zoom.className = 'wedit-btn';
  zoom.textContent = text.actualSize;
  zoom.hidden = true;
  zoom.onclick = () => {
    const actual = frame.classList.toggle('is-actual');
    zoom.textContent = actual ? text.fitImage : text.actualSize;
  };
  host.replaceChildren(frame, viewerFooter(meta, zoom, downloadButton(file)));

  // Each refresh owns its nodes. A late decode cannot replace a newer preview.
  image.onload = () => {
    meta.textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${meta.textContent}`;
    zoom.hidden = false;
  };
  image.onerror = () => {
    frame.className = '';
    frame.replaceChildren(text.imageFailed);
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

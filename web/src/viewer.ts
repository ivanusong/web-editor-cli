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

  const showMessage = (message: string) => {
    release?.();
    release = undefined;
    host.textContent = message;
  };
  const stop = () => {
    revision++;
    exit.disabled = true;
    showMessage(text.disconnectedSaved);
    window.close();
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
      try {
        const updated = await fetchFile();
        if (id !== revision || !updated.read_only) return;
        version = updated.version;
        release?.();
        release = renderFile(host, updated);
      } catch (err) {
        if (id === revision) showMessage(text.loadFailed + String(err));
      }
    },
  });
  exit.addEventListener('click', () => {
    void exitSession().catch(() => {});
    disconnect('exit-saved');
    stop();
  });
}

import {
  connectFileSocket, downloadUrl, exitSession, fetchFile,
  type FilePayload, type ReadOnlyFile,
} from './api.ts';
import { nativePreviews } from './viewers/native.ts';
import {
  matchPreview, mountPreview, type Preview,
} from './viewers/registry.ts';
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

export function resolvePreview(
  file: ReadOnlyFile,
  extensions: readonly Preview[] = [],
) {
  return matchPreview(file, nativePreviews) ?? matchPreview(file, extensions);
}

// Static glyphs only (no user input), so innerHTML is safe here.
const icon = (path: string, size: number) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const DOWNLOAD_ICON = icon('M12 17V3 M6 11l6 6 6-6 M19 21H5', 14);
const FILE_ICON = icon('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4', 20);

function viewerMeta(file: ReadOnlyFile | FilePayload): HTMLElement {
  const meta = document.createElement('span');
  meta.className = 'wedit-viewer-meta';
  meta.textContent = file.read_only ? `${file.mime} · ${formatSize(file.size)}` : file.filename;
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
function fileCard(
  file: ReadOnlyFile,
  note?: string,
): HTMLElement {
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

function renderFile(
  host: HTMLElement,
  file: ReadOnlyFile,
  extensions: readonly Preview[],
) {
  if (file.version === 'missing') {
    host.textContent = text.fileMissing;
    return;
  }
  const fallback = (note?: string) => host.replaceChildren(fileCard(file, note));
  const entry = resolvePreview(file, extensions);
  if (!entry) {
    fallback();
    return;
  }
  const meta = viewerMeta(file);
  return mountPreview(entry, {
    file, meta, fallback,
    show(frame, ...actions) {
      host.replaceChildren(frame, viewerFooter(meta, ...actions, downloadButton(file)));
    },
  });
}

export function mountReadOnly(
  file: ReadOnlyFile,
  host: HTMLElement,
  exit: HTMLButtonElement,
  extensions: readonly Preview[] = [],
) {
  let version = file.version;
  let revision = 0;
  let refreshing = false;
  let release = renderFile(host, file, extensions);
  let failed: HTMLElement | undefined;

  const showMessage = (message: string) => {
    release?.();
    release = undefined;
    failed = undefined;
    host.textContent = message;
  };
  const missing = () => {
    version = 'missing';
    refreshing = false;
    showMessage(text.fileMissing);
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
    refreshing = true;
    try {
      const updated = await fetchFile();
      if (id !== revision) return;
      if (updated.version === 'missing') return missing();
      if (!updated.read_only) {
        window.location.reload();
        return;
      }
      version = updated.version;
      failed = undefined;
      release?.();
      release = renderFile(host, updated, extensions);
    } catch (err) {
      if (id !== revision) return;
      failed?.remove();
      failed = document.createElement('div');
      failed.className = 'wedit-viewer-error';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'wedit-btn';
      retry.textContent = text.retryRead;
      retry.onclick = () => { if (!exit.disabled) void refresh(++revision); };
      failed.append(text.loadFailed + String(err), retry);
      host.append(failed);
    } finally {
      if (id === revision) refreshing = false;
    }
  };
  const disconnect = connectFileSocket({
    hasUnsavedChanges: () => false,
    onShutdown: stop,
    async onFileChanged(next) {
      if (exit.disabled) return;
      // During a refresh the displayed version can also mean a real disk revert.
      if (next === version && !refreshing && !failed) return;
      const id = ++revision;
      if (next === 'missing') return missing();
      await refresh(id);
    },
  });
  exit.addEventListener('click', () => {
    void exitSession().catch(() => {});
    disconnect('exit-saved');
    stop();
  });
}

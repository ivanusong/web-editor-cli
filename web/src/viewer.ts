import {
  connectFileSocket, downloadUrl, exitSession, fetchFile,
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

function renderFile(host: HTMLElement, file: ReadOnlyFile) {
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
  host.replaceChildren(name, details, download);
}

export function mountReadOnly(file: ReadOnlyFile, host: HTMLElement, exit: HTMLButtonElement) {
  let version = file.version;
  let revision = 0;
  renderFile(host, file);

  const stop = () => {
    revision++;
    exit.disabled = true;
    host.textContent = text.disconnectedSaved;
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
        host.textContent = text.fileMissing;
        return;
      }
      try {
        const updated = await fetchFile();
        if (id !== revision || !updated.read_only) return;
        version = updated.version;
        renderFile(host, updated);
      } catch (err) {
        if (id === revision) host.textContent = text.loadFailed + String(err);
      }
    },
  });
  exit.addEventListener('click', () => {
    void exitSession().catch(() => {});
    disconnect('exit-saved');
    stop();
  });
}

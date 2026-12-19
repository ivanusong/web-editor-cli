import { fetchOffice, officeLimit } from './office.ts';
import { isChinese, text } from '../i18n.ts';
import type { MountPreview } from '../viewers/registry.ts';
import { grid } from './sheet-grid.ts';
import type { Reply } from './xlsx.worker.ts';
// The Web bundle can come from a different origin than the session page.
import WorkbookWorker from './xlsx.worker.ts?worker&inline';
import './xlsx.css';

export const mount: MountPreview = ({ file, show, fallback }) => {
  const controller = new AbortController();
  const { signal } = controller;
  let worker: Worker | undefined;
  let disconnect: (() => void) | undefined;
  function release() {
    controller.abort();
    disconnect?.();
    worker?.terminate();
  }
  function fail() {
    if (signal.aborted) return;
    release();
    fallback(isChinese ? '无法预览此工作簿。' : 'Workbook preview unavailable.');
  }
  async function load() {
    if (file.size > officeLimit) {
      fallback(isChinese ? '超过 100 MiB 的工作簿仅支持下载。' : 'Workbooks over 100 MiB are download-only.');
      return;
    }
    fallback(text.loadingFile);
    const data = await fetchOffice(file, signal);
    signal.throwIfAborted();
    const parser = new WorkbookWorker();
    worker = parser;
    parser.onerror = fail;
    parser.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (signal.aborted || !('sheets' in data)) return;
      const host = document.createElement('div');
      host.className = 'wedit-document-frame wedit-workbook';
      show(host);
      disconnect = grid(parser, data.sheets, host);
    };
    parser.postMessage(data, [data]);
  }
  void load().catch(fail);
  return release;
};

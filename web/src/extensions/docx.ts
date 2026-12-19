import { renderAsync } from 'docx-preview';
import { rawUrl } from '../api.ts';
import { isChinese, text } from '../i18n.ts';
import type { MountPreview } from '../viewers/registry.ts';

const maxBytes = 100 * 1024 * 1024;

export const mount: MountPreview = ({ file, show, fallback }) => {
  // Unlike native media, the ZIP reader needs the complete file in memory.
  if (file.size > maxBytes) {
    fallback(isChinese ? '超过 100 MiB 的 Word 文档仅支持下载。' : 'Word files over 100 MiB are download-only.');
    return;
  }
  const controller = new AbortController();
  const { signal } = controller;
  fallback(text.loadingFile);

  async function render() {
    const response = await fetch(rawUrl(file), { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // The target may have been replaced since the metadata request.
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      throw new Error('DOCX exceeds the preview limit');
    }
    const data = await response.arrayBuffer();
    signal.throwIfAborted();
    const body = document.createElement('div');
    await renderAsync(data, body, undefined, {
      renderAltChunks: false,
      useBase64URL: true,
      breakPages: true,
    });
    signal.throwIfAborted();
    // Keep document styles and embedded resources separate from the editor.
    for (const link of body.querySelectorAll('a[href]')) link.removeAttribute('href');
    const frame = document.createElement('iframe');
    frame.className = 'wedit-document-frame';
    frame.title = file.filename;
    frame.setAttribute('sandbox', '');
    frame.srcdoc = `<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
      <style>body{margin:0;background:#888} .docx-wrapper{min-width:max-content}</style>
      ${body.innerHTML}`;
    show(frame);
  }

  void render().catch(error => {
    if (signal.aborted) return;
    console.warn('DOCX preview failed', error);
    fallback(isChinese ? '无法预览此 Word 文档。' : 'Word preview unavailable.');
  });
  return () => controller.abort();
};

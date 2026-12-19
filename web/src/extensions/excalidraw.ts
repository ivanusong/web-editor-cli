import { isChinese, text } from '../i18n.ts';
import { showImage } from '../viewers/native.ts';
import type { MountTextPreview } from '../viewers/registry.ts';

export const mount: MountTextPreview = (context) => {
  const { file, fallback } = context;
  let active = true;
  let url: string | undefined;

  async function preview() {
    const scene = JSON.parse(file.content);
    if (scene?.type !== 'excalidraw' || !Array.isArray(scene.elements)) throw Error('Invalid scene');
    fallback(text.loadingFile);
    // Set before SDK initialization. The session and static assets may have different origins.
    Object.assign(window, { EXCALIDRAW_ASSET_PATH: new URL(/* @vite-ignore */ './', import.meta.url).href });
    const { restoreElements, getNonDeletedElements, exportToSvg } = await import('@excalidraw/excalidraw');
    if (!active) return;
    const elements = getNonDeletedElements(restoreElements(scene.elements, null));
    if (!elements.length) {
      fallback(isChinese ? '空白画布' : 'Empty drawing');
      return;
    }
    const svg = await exportToSvg({
      elements, files: scene.files ?? null, renderEmbeddables: false,
      appState: { exportBackground: true, viewBackgroundColor: scene.appState?.viewBackgroundColor ?? '#ffffff' },
    });
    if (!active) return;
    // Keep exported links and embedded markup inert in an image document.
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
    url = URL.createObjectURL(blob);
    showImage(context, url);
  }
  void preview().catch((error) => {
    if (!active) return;
    console.warn('Excalidraw preview failed', error);
    fallback(isChinese ? '无法预览此画布，请查看源码。' : 'Unable to preview this drawing. Open the source to inspect it.');
  });
  return () => {
    active = false;
    if (url) URL.revokeObjectURL(url);
  };
};

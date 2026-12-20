import { rawUrl, type ReadOnlyFile } from '../api.ts';
import { text } from '../i18n.ts';
import type { MountPreview, Preview, PreviewContext } from './registry.ts';

const imageTypes = new Set([
  'image/png', 'image/apng', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'image/bmp', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon',
]);

const fontTypes = new Set([
  'font/ttf', 'font/otf', 'font/woff', 'font/woff2',
  'application/font-sfnt', 'application/font-woff',
]);

export const nativePreviews: readonly Preview[] = [
  { id: 'pdf', matches: file => file.mime === 'application/pdf' && !!file.can_embed, load: () => pdf },
  { id: 'font', matches: file => fontTypes.has(file.mime), load: () => font },
  { id: 'audio', matches: file => file.mime.startsWith('audio/'), load: () => media('audio') },
  { id: 'video', matches: file => file.mime.startsWith('video/'), load: () => media('video') },
  { id: 'image', matches: file => imageTypes.has(file.mime), load: () => previewImage },
];

const pdf: MountPreview = ({ file, show, fallback }) => {
  if (navigator.pdfViewerEnabled === false) {
    fallback(text.pdfUnavailable);
    return;
  }
  const frame = document.createElement('iframe');
  frame.className = 'wedit-document-frame';
  frame.title = file.filename;
  frame.src = rawUrl(file);
  show(frame);
};

const font: MountPreview = ({ file, show }) => {
  const label = document.createElement('label');
  label.className = 'wedit-font-preview';
  show(label);
  return previewFont(label, file);
};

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

function media(kind: 'audio' | 'video'): MountPreview {
  return ({ file, show }) => {
    const player = document.createElement(kind);
    player.controls = true;
    player.preload = 'metadata';
    if (kind === 'video') (player as HTMLVideoElement).playsInline = true;
    const frame = document.createElement('div');
    frame.className = 'wedit-media-frame';
    frame.append(player);
    show(frame);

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
  };
}

const previewImage: MountPreview = context => showImage(context, rawUrl(context.file));

export function showImage({ file, meta, show }: PreviewContext<{ filename: string }>, url: string) {
  const frame = document.createElement('div');
  frame.className = 'wedit-image-frame';
  const image = document.createElement('img');
  image.alt = file.filename;
  image.decoding = 'async';
  frame.append(image);
  const zoom = document.createElement('button');
  zoom.type = 'button';
  zoom.className = 'wedit-btn';
  zoom.textContent = text.actualSize;
  zoom.hidden = true;
  zoom.onclick = () => {
    const actual = frame.classList.toggle('is-actual');
    zoom.textContent = actual ? text.fitImage : text.actualSize;
  };
  show(frame, zoom);

  // Each refresh owns its nodes. A late decode cannot replace a newer preview.
  image.onload = () => {
    meta.textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${meta.textContent}`;
    zoom.hidden = false;
  };
  image.onerror = () => {
    frame.className = '';
    frame.replaceChildren(text.imageFailed);
  };
  image.src = url;
}

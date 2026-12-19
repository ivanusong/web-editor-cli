import type { TextPreviewContext } from '../viewers/registry.ts';
import Panzoom from '@panzoom/panzoom';
import { isChinese } from '../i18n.ts';
import { readDrawing } from './drawing.ts';
import { renderPage } from './drawing-svg.ts';
import './tldr.css';

export function mount({ file, show, fallback }: TextPreviewContext) {
  let book: ReturnType<typeof readDrawing>;
  try {
    book = readDrawing(file.content);
  } catch {
    fallback(isChinese ? '无法解析此画布，请查看源码。' : 'Unable to read this drawing. Open the source to inspect it.');
    return;
  }
  const frame = document.createElement('div');
  frame.className = 'wedit-document-frame wedit-drawing';
  const toolbar = document.createElement('div');
  const viewport = document.createElement('div');
  const canvas = document.createElement('div');
  const note = document.createElement('span');
  viewport.append(canvas);
  frame.append(viewport, toolbar);
  show(frame);
  const pan = Panzoom(canvas, { minScale: 0.1, maxScale: 16, canvas: true });
  viewport.addEventListener('wheel', pan.zoomWithWheel, { passive: false });
  function dispose() {
    viewport.removeEventListener('wheel', pan.zoomWithWheel);
    pan.destroy();
  }
  function button(title: string, click: () => void) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wedit-btn';
    btn.textContent = title;
    btn.onclick = click;
    toolbar.append(btn);
    return btn;
  }
  function select(index: number) {
    tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(index === i)));
    pan.reset({ animate: false });
    try {
      const { svg, omitted, connect } = renderPage(book, book.pages[index].id);
      canvas.replaceChildren(svg);
      connect();
      const { x, y, width, height } = svg.getBBox();
      svg.setAttribute('viewBox', [x - 32, y - 32, width + 64, height + 64].join(' '));
      note.textContent = omitted ? (isChinese ? '部分图形未完整显示' : 'Some shapes are simplified or missing') : '';
      if (!svg.childElementCount) canvas.textContent = isChinese ? '空白页' : 'Empty page';
    } catch {
      canvas.textContent = isChinese ? '无法预览此页' : 'Page preview unavailable';
      note.textContent = '';
    }
  }
  const tabs = book.pages.map(({ name }, i) => button(name, () => select(i)));
  button('−', () => pan.zoomOut());
  button(isChinese ? '适应画布' : 'Fit', () => pan.reset());
  button('+', () => pan.zoomIn());
  toolbar.append(note);
  select(0);
  return dispose;
}

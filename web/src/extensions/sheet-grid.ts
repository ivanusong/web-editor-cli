import { isChinese } from '../i18n.ts';
import type { Region, Reply, Sheet } from './xlsx.worker.ts';

const rowHeight = 28;
const colWidth = 144;
const gutter = 72;

function column(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

export function visibleRegion(sheet: number, { rows, cols }: Sheet,
  { scrollTop, scrollLeft, clientWidth, clientHeight }: Pick<HTMLElement, 'scrollTop' | 'scrollLeft' | 'clientWidth' | 'clientHeight'>,
): Region {
  // Keep two extra rows and one extra column on each side while scrolling.
  const row = Math.max(0, Math.floor(scrollTop / rowHeight) - 2);
  const col = Math.max(0, Math.floor(scrollLeft / colWidth) - 1);
  return {
    sheet, row, col,
    rows: Math.min(rows - row, Math.ceil(clientHeight / rowHeight) + 4),
    cols: Math.min(cols - col, Math.ceil(clientWidth / colWidth) + 2),
  };
}

function sameRegion(a: Region, b: Region) {
  return a.sheet === b.sheet && a.row === b.row && a.col === b.col && a.rows === b.rows && a.cols === b.cols;
}

export function grid(worker: Worker, sheets: Sheet[], host: HTMLElement) {
  const viewport = document.createElement('div');
  viewport.className = 'wedit-sheet-scroll';
  viewport.tabIndex = 0;
  const canvas = document.createElement('div');
  canvas.style.setProperty('--row-height', rowHeight + 'px');
  viewport.append(canvas);
  const tabs = document.createElement('div');
  tabs.className = 'wedit-sheet-tabs';
  host.append(viewport, tabs);
  let sheet = 0;
  let requested: Region | undefined;

  function update() {
    const { scrollTop, scrollLeft } = viewport;
    canvas.style.setProperty('--top', scrollTop + 'px');
    canvas.style.setProperty('--left', scrollLeft + 'px');
    if (!sheets[sheet].rows || !sheets[sheet].cols) return;
    const next = visibleRegion(sheet, sheets[sheet], viewport);
    if (requested && sameRegion(requested, next)) return;
    requested = next;
    worker.postMessage(requested);
  }

  function select(index: number) {
    sheet = index;
    requested = undefined;
    const { name, rows, cols } = sheets[index];
    Array.from(tabs.children).forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
    viewport.setAttribute('aria-label', name);
    canvas.style.width = gutter + cols * colWidth + 'px';
    canvas.style.height = (rows + 1) * rowHeight + 'px';
    canvas.textContent = rows && cols ? '' : (isChinese ? '空工作表' : 'Empty sheet');
    viewport.scrollTop = viewport.scrollLeft = 0;
    update();
  }

  sheets.forEach(({ name }, i) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'wedit-btn';
    tab.textContent = name;
    tab.onclick = () => select(i);
    tabs.append(tab);
  });
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (!('cells' in data) || !requested) return;
    const { region, cells } = data;
    if (!sameRegion(region, requested)) return;
    const fragment = document.createDocumentFragment();
    function cell(value: string, row: number, col: number) {
      const el = document.createElement(row < 0 || col < 0 ? 'strong' : 'span');
      el.textContent = value;
      el.title = value;
      el.style.top = row < 0 ? 'var(--top)' : (row + 1) * rowHeight + 'px';
      el.style.left = col < 0 ? 'var(--left)' : gutter + col * colWidth + 'px';
      el.style.width = (col < 0 ? gutter : colWidth) + 'px';
      fragment.append(el);
    }
    for (let c = 0; c < region.cols; c++) cell(column(region.col + c), -1, region.col + c);
    cells.forEach((values, r) => {
      cell(String(region.row + r + 1), region.row + r, -1);
      values.forEach((value, c) => cell(value, region.row + r, region.col + c));
    });
    cell('', -1, -1);
    canvas.replaceChildren(fragment);
  };
  viewport.onscroll = update;
  const observer = new ResizeObserver(update);
  observer.observe(viewport);
  select(0);
  return () => observer.disconnect();
}

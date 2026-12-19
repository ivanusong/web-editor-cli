import { b64Vecs, type TLShape, type VecModel } from '@tldraw/tlschema';
import { byIndex, type readDrawing } from './drawing.ts';

const palette = new Map(Object.entries({
  black: '#202124', grey: '#777e87', red: '#e03131', 'light-red': '#fa7983',
  blue: '#4263eb', 'light-blue': '#489cda', green: '#099268', 'light-green': '#66b62f',
  violet: '#7048e8', 'light-violet': '#a77ce8', orange: '#f07723', yellow: '#eab308', white: '#fff',
}));

function element<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function plainText(node: { text?: string; type?: string; content?: unknown[] }): string {
  if (node.type === 'hardBreak') return '\n';
  return node.text ?? node.content?.map(child => plainText(child as typeof node)).join(node.type === 'doc' ? '\n' : '') ?? '';
}

export function renderPage(book: ReturnType<typeof readDrawing>, page: string) {
  const svg = element('svg', { width: '100%', height: '100%', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
  const groups = new Map<string, SVGGElement>();
  const arrows: (() => void)[] = [];
  let omitted = 0;
  function draw(s: TLShape) {
    const p = s.props;
    const ink = palette.get('color' in p ? p.color : 'black') ?? '#202124';
    const size = 'size' in p ? p.size : 'm';
    const stroke = { s: 2, m: 3, l: 5, xl: 7 }[size];
    const g = element('g', {
      transform: `translate(${s.x} ${s.y}) rotate(${s.rotation * 180 / Math.PI})`,
      opacity: s.opacity, stroke: ink, 'stroke-width': stroke,
      fill: 'fill' in p && p.fill !== 'none' ? ink : 'none', 'fill-opacity': 0.18,
    });
    groups.set(s.id, g);
    if ('dash' in p && (p.dash === 'dashed' || p.dash === 'dotted')) {
      g.setAttribute('stroke-dasharray', p.dash === 'dashed' ? '10 8' : '1 7');
    }
    function label(text: string, x: number, y: number, centered = true) {
      const font = { s: 18, m: 24, l: 36, xl: 44 }[size] * ('scale' in p ? p.scale : 1);
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        const node = element('text', {
          x, y: y + font * (i - (centered ? (lines.length - 1) / 2 : 0)) * 1.2,
          'text-anchor': centered ? 'middle' : 'start', 'dominant-baseline': centered ? 'central' : 'hanging',
          'font-size': font, fill: 'labelColor' in p ? palette.get(p.labelColor) ?? '#202124' : ink,
          'fill-opacity': 1, stroke: 'none',
        });
        node.textContent = line;
        g.append(node);
      });
    }
    function line(points: VecModel[]) {
      g.append(element('polyline', { points: points.map(({ x, y }) => x + ',' + y).join(' ') }));
    }
    switch (s.type) {
      case 'group': break;
      case 'frame':
        g.append(element('rect', { width: s.props.w, height: s.props.h }));
        label(s.props.name, 0, -32, false);
        break;
      case 'text': label(plainText(s.props.richText), 0, 0, false); break;
      case 'note':
      case 'geo': {
        const w = s.type === 'note' ? 200 * s.props.scale : s.props.w;
        const h = (s.type === 'note' ? 200 * s.props.scale : s.props.h) + s.props.growY;
        const geo = s.type === 'note' ? 'note' : s.props.geo;
        if (geo === 'ellipse') g.append(element('ellipse', { cx: w/2, cy: h/2, rx: w/2, ry: h/2 }));
        else if (geo === 'triangle' || geo === 'diamond') {
          const points = geo === 'triangle' ? `${w/2},0 ${w},${h} 0,${h}` : `${w/2},0 ${w},${h/2} ${w/2},${h} 0,${h/2}`;
          g.append(element('polygon', { points }));
        } else {
          if (geo === 'note') g.setAttribute('fill', ink);
          else if (geo !== 'rectangle' && geo !== 'oval') omitted++;
          g.append(element('rect', { width: w, height: h, rx: geo === 'oval' ? Math.min(w,h)/2 : 2 }));
        }
        label(plainText(s.props.richText), w/2, h/2);
        break;
      }
      case 'line': line(Object.values(s.props.points).sort(byIndex)); break;
      case 'draw':
      case 'highlight':
        if (s.type === 'highlight') {
          g.setAttribute('stroke-width', String(stroke * 5));
          g.setAttribute('stroke-opacity', '0.4');
        }
        line(s.props.segments.flatMap(segment => b64Vecs.decodePoints(segment.path)));
        break;
      case 'arrow': {
        // Bound endpoints can both be (0,0). Resolve after all targets are mounted.
        function endpoint(side: 'start' | 'end', fallback: VecModel) {
          const binding = book.bindings.get(s.id + ':' + side);
          const target = binding && groups.get(binding.toId);
          if (!target || !binding) return fallback;
          const box = target.getBBox();
          const anchor = binding.props.normalizedAnchor;
          const point = new DOMPoint(box.x + box.width * anchor.x, box.y + box.height * anchor.y);
          return point.matrixTransform(target.getCTM()!).matrixTransform(g.getCTM()!.inverse());
        }
        arrows.push(() => {
          const { arrowheadStart, arrowheadEnd, richText } = s.props;
          const start = endpoint('start', s.props.start);
          const end = endpoint('end', s.props.end);
          line([start, end]);
          function tip(a: VecModel, b: VecModel) {
            const angle = Math.atan2(b.y-a.y, b.x-a.x) * 180 / Math.PI;
            g.append(element('path', { d: 'M-14,-7 L0,0 L-14,7', transform: `translate(${b.x} ${b.y}) rotate(${angle})` }));
          }
          if (arrowheadStart !== 'none') tip(end, start);
          if (arrowheadEnd !== 'none') tip(start, end);
          label(plainText(richText), (start.x+end.x)/2, (start.y+end.y)/2);
        });
        break;
      }
      case 'image': {
        const src = s.props.assetId && book.images.get(s.props.assetId);
        if (src) g.append(element('image', { href: src, width: s.props.w, height: s.props.h }));
        else omitted++;
        break;
      }
      default: omitted++;
    }
    for (const child of book.children.get(s.id) ?? []) g.append(draw(child));
    return g;
  }
  for (const shape of book.children.get(page) ?? []) svg.append(draw(shape));
  return { svg, omitted, connect: () => arrows.forEach(drawArrow => drawArrow()) };
}

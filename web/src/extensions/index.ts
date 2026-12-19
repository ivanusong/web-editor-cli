import type { Preview, PreviewEntry, TextPreview } from '../viewers/registry.ts';

// The CLI's bounded probe may identify Office documents only as ZIP.
function office(format: string, suffix: string): Preview['matches'] {
  const type = 'application/vnd.openxmlformats-officedocument.' + format;
  return ({ mime, filename }) => mime === type ||
    (filename.toLowerCase().endsWith(suffix) && ['application/zip', 'application/octet-stream'].includes(mime));
}

const docx: Preview = {
  id: 'docx',
  matches: office('wordprocessingml.document', '.docx'),
  load: () => import('./docx.ts').then(module => module.mount),
};

const xlsx: Preview = {
  id: 'xlsx',
  matches: office('spreadsheetml.sheet', '.xlsx'),
  load: () => import('./xlsx.ts').then(module => module.mount),
};

const excalidraw: TextPreview = {
  id: 'excalidraw',
  text: true,
  matches: ({ filename, content }) => filename.toLowerCase().endsWith('.excalidraw') && content.trim() !== '',
  load: () => import('./excalidraw.ts').then(module => module.mount),
};

export const extensions: readonly PreviewEntry[] = [docx, xlsx, excalidraw];

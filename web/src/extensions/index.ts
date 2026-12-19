import type { Preview } from '../viewers/registry.ts';

// The CLI's bounded probe may identify Office documents only as ZIP.
function office(format: string, suffix: string): Preview['matches'] {
  const type = 'application/vnd.openxmlformats-officedocument.' + format;
  return ({ mime, filename }) => mime === type ||
    (filename.toLowerCase().endsWith(suffix) && ['application/zip', 'application/octet-stream'].includes(mime));
}

export const extensions: readonly Preview[] = [
  {
    id: 'docx',
    matches: office('wordprocessingml.document', '.docx'),
    load: () => import('./docx.ts').then(module => module.mount),
  },
  {
    id: 'xlsx',
    matches: office('spreadsheetml.sheet', '.xlsx'),
    load: () => import('./xlsx.ts').then(module => module.mount),
  },
];

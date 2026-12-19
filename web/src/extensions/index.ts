import type { Preview } from '../viewers/registry.ts';

const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// Some DOCX archives are identified only as ZIP by the CLI's bounded probe.
export const extensions: readonly Preview[] = [{
  id: 'docx',
  matches: ({ mime, filename }) => mime === docx ||
    (/\.docx$/i.test(filename) && ['application/zip', 'application/octet-stream'].includes(mime)),
  load: () => import('./docx.ts').then(module => module.mount),
}];

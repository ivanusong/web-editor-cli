import { launch } from './launch.ts';
import { loadRemoteOrEmbedded } from './remote-loader.ts';

const { webSources, webTimeout, readOnly } = document.documentElement.dataset;
const embedded = () => import('./editor-module.ts');
void launch(webSources && window.weditAccessKey
  ? loadRemoteOrEmbedded(webSources.split(' '), embedded, {
      timeoutMs: Number(webTimeout),
      readOnly: readOnly === 'true',
    })
  : embedded());

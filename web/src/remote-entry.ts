import { launch } from './launch.ts';
import { loadRemoteOrEmbedded } from './remote-loader.ts';

const { webSources, webTimeout, readOnly } = document.documentElement.dataset;
const embedded = () => import('./editor-module.ts');
const timeout = Number(webTimeout);
void launch(webSources && window.weditAccessKey
  ? loadRemoteOrEmbedded(webSources.split(' '), embedded, {
      // A stale startup template may omit the attribute; keep the documented default.
      timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 5000,
      readOnly: readOnly === 'true',
    })
  : embedded());

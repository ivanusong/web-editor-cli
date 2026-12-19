import { launch } from './launch.ts';
import { loadRemoteOrEmbedded } from './remote-loader.ts';

const source = document.documentElement.dataset.webSource;
const embedded = () => import('./editor-module.ts');
void launch(source && window.weditAccessKey
  ? loadRemoteOrEmbedded(source, embedded)
  : embedded());

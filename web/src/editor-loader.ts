import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';
import './styles/theme.css';
// Keep the embedded editor in the entry bundle to avoid a second network round trip.
import * as embeddedEditor from './main.ts';

export async function loadEditor() {
  return embeddedEditor;
}

// Keep the embedded editor in the entry bundle to avoid a second network round trip.
import * as embeddedEditor from './editor-module.ts';

export async function loadEditor() {
  return embeddedEditor;
}

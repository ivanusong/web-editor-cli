import { abortFileSocket } from './api.ts';
import { loadEditor } from './editor-loader.ts';

async function launch() {
  const editor = await loadEditor();
  await editor.startEditor();
}

void launch().catch((err) => {
  abortFileSocket();
  console.error('Failed to initialize editor:', err);
});

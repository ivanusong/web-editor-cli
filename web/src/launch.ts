import { abortFileSocket } from './api.ts';

export async function launch(loading: Promise<typeof import('./editor-module.ts')>) {
  try {
    const editor = await loading;
    await editor.startEditor();
  } catch (err) {
    abortFileSocket();
    console.error('Failed to initialize editor:', err);
  }
}

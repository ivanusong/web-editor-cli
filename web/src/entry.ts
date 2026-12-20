import { abortFileSocket } from './api.ts';
import { startEditor } from './editor-module.ts';

try {
  await startEditor();
} catch (err) {
  abortFileSocket();
  console.error('Failed to initialize editor:', err);
}

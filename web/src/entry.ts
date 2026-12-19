import { abortFileSocket } from './api.ts';
import { startEditor } from './main.ts';

void startEditor().catch((err) => {
  abortFileSocket();
  console.error('Failed to initialize editor:', err);
});

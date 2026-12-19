import { startEditor as start } from '../editor-module.ts';
import { extensions } from './index.ts';

// A timed-out remote import may still finish. Only the selected bundle starts.
export function startEditor(): Promise<void> {
  return start(extensions);
}

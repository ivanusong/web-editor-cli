import type { Preview } from '../viewers/registry.ts';

// Keep only matchers here. Import each renderer and its dependencies inside load().
export const extensions: readonly Preview[] = [];

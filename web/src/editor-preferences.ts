import { getWrapField, setWrapField } from './preferences.ts';

export function isTouchDevice(): boolean {
  try {
    return window.matchMedia('(pointer: coarse), (hover: none)').matches;
  } catch {
    return false;
  }
}

export function loadWrapPreference(): boolean {
  const saved = getWrapField();
  if (saved !== null) return saved;
  return isTouchDevice();
}

export { setWrapField as saveWrapPreference };

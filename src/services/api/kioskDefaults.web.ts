// The browser receives its device identity and operator session at pairing time.
export const requiresBrowserPairing = true;
export const DEFAULT_DEVICE_SECRET = '';
export const DEFAULT_DEVICE_TOKEN = '';
export function legacyViewerLogin(): { username: string; password: string } | null {
  return null;
}

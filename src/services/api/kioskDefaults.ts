const isPreview = process.env.EXPO_PUBLIC_CI_PREVIEW === 'true';

export const DEFAULT_DEVICE_SECRET = isPreview ? '' : process.env.EXPO_PUBLIC_ROBOT_SECRET || '';
export const DEFAULT_DEVICE_TOKEN = isPreview ? '' : process.env.EXPO_PUBLIC_DEVICE_TOKEN?.trim() || '';
export const requiresBrowserPairing = false;

export function legacyViewerLogin(): { username: string; password: string } | null {
  if (isPreview) return null;
  const username = process.env.EXPO_PUBLIC_VIEWER_USERNAME?.trim();
  const password = process.env.EXPO_PUBLIC_VIEWER_PASSWORD;
  return username && password ? { username, password } : null;
}

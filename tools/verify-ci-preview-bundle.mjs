import { readFileSync } from 'node:fs';

const bundle = readFileSync(process.argv[2]);
for (const key of ['EXPO_PUBLIC_ROBOT_SECRET', 'EXPO_PUBLIC_DEVICE_TOKEN', 'EXPO_PUBLIC_VIEWER_USERNAME', 'EXPO_PUBLIC_VIEWER_PASSWORD']) {
  const canary = process.env[key];
  if (!canary) throw new Error(`Missing preview check value for ${key}.`);
  if (['utf8', 'utf16le'].some(encoding => bundle.includes(Buffer.from(canary, encoding)))) {
    throw new Error(`Public bundle contains the preview check value for ${key}.`);
  }
}

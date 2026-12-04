import { readFileSync } from 'node:fs';

const bundlePath = process.argv[2];
const bundle = readFileSync(bundlePath);

const credentials = [
  {
    name: 'device secret',
    source: '../src/services/api/config.ts',
    pattern: /process\.env\.EXPO_PUBLIC_ROBOT_SECRET\s*\|\|\s*'([^']+)'/,
  },
  {
    name: 'viewer password',
    source: '../src/services/api/robotMapService.ts',
    pattern: /password:\s*'([^']+)'/,
  },
];

for (const { name, source, pattern } of credentials) {
  const code = readFileSync(new URL(source, import.meta.url), 'utf8');
  const value = code.match(pattern)?.[1];
  if (!value) throw new Error(`Could not verify the preview bundle against the ${name} default.`);
  const found = ['utf8', 'utf16le'].some((encoding) => bundle.includes(Buffer.from(value, encoding)));
  if (found) throw new Error(`The preview bundle contains the ${name} default.`);
}

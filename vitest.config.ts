import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    env: {
      EXPO_PUBLIC_VIEWER_USERNAME: 'test-viewer',
      EXPO_PUBLIC_VIEWER_PASSWORD: 'test-only-viewer-password',
    },
  },
  define: {
    __DEV__: true,
  },
  resolve: {
    alias: {
      'react-native': 'react-native-web',
    },
  },
});

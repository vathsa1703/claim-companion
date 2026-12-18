import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev`       uses the real API on port 4000.
// `npm run dev:mock`  answers /api from the fixtures instead, so the screens work without a server.
export default defineConfig(async ({ mode }) => {
  const plugins = [react()];
  if (mode === 'mock') {
    const { mockPlugin } = await import('./mock/vitePlugin.js');
    plugins.push(mockPlugin());
  }
  return {
    plugins,
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: mode === 'mock' ? undefined : { '/api': 'http://127.0.0.1:4000' },
    },
    test: { environment: 'jsdom', globals: true, include: ['test/**/*.test.{js,jsx}'], setupFiles: './test/setup.js' },
  };
});

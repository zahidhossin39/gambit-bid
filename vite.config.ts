import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the build works from any sub-folder (e.g. GitHub Pages).
  base: './',
  server: {
    host: true,
    proxy: {
      // Online play in dev: run `npm run dev:server` alongside `npm run dev`.
      '/ws': { target: 'ws://localhost:8787', ws: true },
    },
  },
  build: {
    target: 'es2020',
    assetsInlineLimit: 4096,
    modulePreload: { polyfill: false },
    reportCompressedSize: true,
  },
  worker: { format: 'es' },
});

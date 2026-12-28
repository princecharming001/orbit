/**
 * The sidebar's gallery, for development only: `pnpm exec vite --config src/panel/gallery/vite.config.ts`, then
 * /src/panel/gallery/index.html. The store's build has panel.html alone as its input, so none of this is in it.
 */
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = path.resolve(import.meta.dirname, '../../..');
export default defineConfig({
  root,
  // the demo's faces
  publicDir: path.resolve(root, '../web/public'),
  plugins: [react(), tailwindcss()],
  server: { port: 5392, strictPort: true, fs: { allow: [path.resolve(root, '../..')] } },
});

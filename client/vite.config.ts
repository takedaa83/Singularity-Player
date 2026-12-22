import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, ConfigEnv, UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')
) as { version?: string };

export default defineConfig(({ mode }: ConfigEnv): UserConfig => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_API_URL || 'http://localhost:8000';

  return {
    base: './',
    plugins: [react(), tailwindcss()],
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(rootPkg.version || '3.0.0'),
    },
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      target: 'es2020',
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            const p = id.replace(/\\/g, '/');
            if (!p.includes('/node_modules/')) return;
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(p)) {
              return 'react-vendor';
            }
            if (/\/node_modules\/react-router(-dom)?\//.test(p)) {
              return 'router';
            }
            if (/\/node_modules\/(@mui|@emotion)\//.test(p)) {
              return 'mui';
            }
            if (/\/node_modules\/framer-motion\//.test(p)) {
              return 'animation';
            }
            if (/\/node_modules\/(zustand|idb)\//.test(p)) {
              return 'state';
            }
            if (/\/node_modules\/lucide-react\//.test(p)) {
              return 'icons';
            }
            return 'vendor';
          },
        },
      },
    },
  };
});

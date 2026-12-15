import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

function devEntryRewritePlugin(): Plugin {
  return {
    name: 'dev-entry-rewrite',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url || '';
        if (url === '/qr' || url.startsWith('/qr/') || url.startsWith('/qr?')) {
          req.url = '/qr.html';
        } else if (
          url === '/taller' ||
          url.startsWith('/taller/') ||
          url.startsWith('/taller?') ||
          url === '/login' ||
          url.startsWith('/login/')
        ) {
          req.url = '/taller.html';
        } else if (
          url === '/' ||
          url === '/coordinacion' ||
          url.startsWith('/coordinacion/') ||
          url.startsWith('/coordinacion?') ||
          url === '/seguimiento' ||
          url.startsWith('/seguimiento/') ||
          url.startsWith('/seguimiento?')
        ) {
          req.url = '/coordinacion.html';
        }
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '');
  const port = parseInt(env.VITE_PORT || '5173', 10);
  const devProxyTarget = env.VITE_DEV_PROXY_TARGET || 'http://localhost:4000';

  return {
    plugins: [react(), devEntryRewritePlugin()],
    server: {
      port,
      strictPort: true,
      cors: true,
      headers: {
        'Access-Control-Allow-Origin': '*',
      },
      proxy: {
        '/api': {
          target: devProxyTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: devProxyTarget,
          changeOrigin: true,
          ws: true,
        },
      },
    },
    preview: {
      port,
      strictPort: true,
    },
    build: {
      rollupOptions: {
        input: {
          taller: path.resolve(__dirname, 'taller.html'),
          coordinacion: path.resolve(__dirname, 'coordinacion.html'),
          qr: path.resolve(__dirname, 'qr.html'),
        },
      },
    },
  };
});

import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import dotenv from 'dotenv';
import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';

function localApiPlugin(): Plugin {
  return {
    name: 'dinodrop-local-api',
    configureServer(server) {
      dotenv.config({ path: '.env.local' });
      dotenv.config({ path: '.env' });

      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const url = req.url || '';
        const pathname = url.split('?')[0] || '';
        if (!pathname.startsWith('/api/')) {
          return next();
        }

        let modulePath: string | null = null;
        const query: Record<string, string> = {};

        if (pathname === '/api/snippets') {
          modulePath = '/api/snippets/index.ts';
        } else if (pathname.startsWith('/api/snippets/')) {
          const code = pathname.slice('/api/snippets/'.length);
          if (code && !code.includes('/')) {
            modulePath = '/api/snippets/[code].ts';
            query.code = decodeURIComponent(code);
          }
        } else if (pathname === '/api/files/init') {
          modulePath = '/api/files/init.ts';
        } else if (pathname === '/api/files/complete') {
          modulePath = '/api/files/complete.ts';
        } else if (pathname.startsWith('/api/files/')) {
          const code = pathname.slice('/api/files/'.length);
          if (code && !code.includes('/')) {
            modulePath = '/api/files/[code].ts';
            query.code = decodeURIComponent(code);
          }
        } else if (pathname === '/api/cron/cleanup') {
          modulePath = '/api/cron/cleanup.ts';
        }

        if (!modulePath) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'API route not found.' }));
          return;
        }

        try {
          const mod = await server.ssrLoadModule(modulePath);
          const handler = mod.default as (
            r: IncomingMessage & { query?: Record<string, string> },
            s: ServerResponse
          ) => Promise<void> | void;
          (req as IncomingMessage & { query?: Record<string, string> }).query = query;
          await handler(req as IncomingMessage & { query?: Record<string, string> }, res);
        } catch (err) {
          console.error('Local API error:', err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Internal server error.' }));
          }
        }
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), localApiPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
});

import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';
import diagnostics from './api/transaction-diagnostics.ts';

const deployment = readFileSync(new URL('../../deployments/mainnet.json', import.meta.url), 'utf8');

function diagnosticsPreview(): Plugin {
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/transaction-diagnostics') return next();

    void diagnostics.fetch(new Request(url, { method: req.method })).then(async response => {
      const body = await response.text();
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body);
    }).catch(next);
  };
  return {
    name: 'extend-diagnostics-preview',
    configureServer: server => { server.middlewares.use(middleware); },
    configurePreviewServer: server => { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), diagnosticsPreview()],
  define: { __EXTEND_DEPLOYMENT__: deployment },
});

import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const deployment = readFileSync(new URL('../../deployments/mainnet.json', import.meta.url), 'utf8');

export default defineConfig({
  base: './',
  plugins: [react()],
  define: { __EXTEND_DEPLOYMENT__: deployment },
});

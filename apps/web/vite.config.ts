/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The API sends no CORS headers by design: the app is served from the same
// origin as /api. In development the dev server proxies /api to the backend.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const backend = env.SEP_BACKEND_ORIGIN || 'http://localhost:13000';
  // Keycloak (dev IdP). Proxying its public paths lets other machines sign in
  // through this server; only the "sep" realm and static resources are exposed
  // (no admin console, no master realm).
  const idp = env.SEP_IDP_ORIGIN || 'http://localhost:18080';
  const proxy = {
    '/api': { target: backend, changeOrigin: false },
    '^/realms/sep(/|$)': { target: idp, changeOrigin: false },
    '/resources/': { target: idp, changeOrigin: false },
  };
  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: {
      // SEP_DEV_HOST=0.0.0.0 makes the dev server reachable from the local network.
      host: env.SEP_DEV_HOST || 'localhost',
      port: 5173,
      strictPort: true,
      proxy,
    },
    preview: { port: 4173, proxy: { '/api': { target: backend } } },
    build: { sourcemap: true, target: 'es2023' },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      css: false,
    },
  };
});

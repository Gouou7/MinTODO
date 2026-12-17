import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolveAppVersion } from './server/version.ts'

// The backend checks the browser's Origin against the incoming Host.
const localBackend = { target: 'http://127.0.0.1:8788', changeOrigin: false }
const appVersion = resolveAppVersion({
  cwd: fileURLToPath(new URL('.', import.meta.url)),
})

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          calendar: ['@js-temporal/polyfill'],
          storage: ['dexie'],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: { '/api': localBackend, '/mcp': localBackend },
  },
})

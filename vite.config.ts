import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The backend checks the browser's Origin against the incoming Host.
const localBackend = { target: 'http://127.0.0.1:8788', changeOrigin: false }

export default defineConfig({
  plugins: [react(), tailwindcss()],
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

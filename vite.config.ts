import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import electron from 'vite-plugin-electron/simple'

export default defineConfig({
  plugins: [
    react(),
    electron({
      main: {
        entry: 'electron/main.ts',
        onstart: (options) => {
          options.startup()
        },
        vite: {
          build: {
            rollupOptions: {
              external: ['better-sqlite3', 'ssh2', 'cpu-features', 'nan', 'crypto', 'fs', 'path', 'os', 'http', 'https', 'net', 'tls', 'stream', 'util', 'events', 'buffer', 'url', 'querystring', 'zlib', 'child_process'],
            },
          },
        },
      },
      preload: {
        input: 'electron/preload.ts',
        vite: {
          build: {
            rollupOptions: {
              external: ['ssh2', 'cpu-features', 'nan', 'crypto'],
            },
          },
        },
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
  },
  // 5173 落在 Windows Hyper-V/WinNAT 保留的端口段（5161-5260）内，绑定会报 EACCES
  server: {
    port: 5280,
  },
  optimizeDeps: {
    include: ['monaco-editor'],
  },
})

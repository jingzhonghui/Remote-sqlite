import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// Tauri 2 + React 前端。
// - 开发：`pnpm dev` 起 Vite（5280），`pnpm tauri:dev` 让 Tauri 连 devUrl；
//   带 TAURI_DEV_HOST 时（真机调试）需要监听局域网地址。
// - 构建：`pnpm build` 输出到 dist/，由 tauri.conf.json 的 frontendDist 引用。
const host = process.env.TAURI_DEV_HOST

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Tauri 的 Rust 侧会监听 src-tauri，前端改动需要刷新
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    outDir: 'dist',
    target: 'chrome105',
    sourcemap: false,
    chunkSizeWarningLimit: 2400,
    rollupOptions: {
      output: {
        manualChunks: {
          monaco: ['monaco-editor'],
          markdown: ['react-markdown', 'rehype-highlight', 'remark-gfm'],
        },
      },
    },
  },
  // 5173 落在 Windows Hyper-V/WinNAT 保留的端口段（5161-5260）内，绑定会报 EACCES
  server: {
    port: 5280,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 5281 } : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  optimizeDeps: {
    include: ['monaco-editor'],
  },
})
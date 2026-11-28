import fs from 'node:fs'
import path from 'node:path'

/**
 * 构建前清理产物目录。
 * Vite 在 outDir 之外不会清理旧文件，Tauri 打包又会把整个 dist 收进安装包，
 * 所以这里显式清掉上一次的构建结果，避免旧 chunk 混入。
 */
const targets = ['dist']

for (const target of targets) {
  const fullPath = path.resolve(process.cwd(), target)
  if (fs.existsSync(fullPath)) {
    fs.rmSync(fullPath, { recursive: true, force: true })
    console.log(`[clean] removed ${target}`)
  }
}
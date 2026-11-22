import fs from 'node:fs'
import path from 'node:path'

/**
 * 构建前清理产物目录。
 * vite-plugin-electron 为避免多入口互相覆盖，把 emptyOutDir 关了，
 * 不清理会残留旧的分块文件（会被 electron-builder 一起打进安装包）。
 */
const targets = ['dist', 'dist-electron']

for (const target of targets) {
  const fullPath = path.resolve(process.cwd(), target)
  if (fs.existsSync(fullPath)) {
    fs.rmSync(fullPath, { recursive: true, force: true })
    console.log(`[clean] removed ${target}`)
  }
}

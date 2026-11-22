import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

/**
 * 为 better-sqlite3 安装与当前 Electron 匹配的预编译二进制。
 *
 * better-sqlite3 的 npm install 脚本只在 Node ABI 下工作，装进 Electron 应用后会 ABI 不匹配。
 * 它随 GitHub Release 提供了各 Electron ABI 的预编译包，这里直接调用 prebuild-install
 * 指定 runtime=electron，避免在用户机器上编译（不需要 MSVC / Python）。
 *
 * 失败不阻断安装，只给出提示。
 */
const electronVersion = (() => {
  try {
    const require = createRequire(import.meta.url)
    return require('electron/package.json').version
  } catch {
    return null
  }
})()

if (!electronVersion) {
  console.log('[sqlite] 未找到 electron 版本，跳过预编译安装')
  process.exit(0)
}

let pkgDir
try {
  const require = createRequire(import.meta.url)
  pkgDir = path.dirname(require.resolve('better-sqlite3/package.json'))
} catch {
  console.log('[sqlite] 未安装 better-sqlite3，跳过')
  process.exit(0)
}

const binary = path.join(pkgDir, 'build', 'Release', 'better_sqlite3.node')
if (fs.existsSync(binary)) {
  console.log('[sqlite] 已存在预编译二进制，跳过')
  process.exit(0)
}

const prebuildInstall = path.join(pkgDir, 'node_modules', 'prebuild-install', 'bin.js')
const fallback = path.resolve(pkgDir, '..', 'prebuild-install', 'bin.js')
const bin = fs.existsSync(prebuildInstall) ? prebuildInstall : fallback

try {
  execFileSync(
    process.execPath,
    [bin, '--runtime=electron', `--target=${electronVersion}`, '--verbose'],
    { cwd: pkgDir, stdio: 'inherit' }
  )
  console.log('[sqlite] 预编译二进制安装完成')
} catch (error) {
  console.warn('[sqlite] 预编译安装失败，本地数据库功能将不可用：', error instanceof Error ? error.message : error)
  console.warn('[sqlite] 可手动执行：node scripts/install-sqlite-prebuild.mjs')
}

/**
 * 跨平台路径工具
 *
 * 渲染层拿到的路径可能来自远端 Linux（/home/me/app.db）
 * 也可能来自本地 Windows（C:\data\app.db），因此不能依赖 '/' 分隔。
 */

export function basename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : filePath
}

export function dirname(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '')
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  if (index <= 0) return normalized
  return normalized.slice(0, index)
}

/** 用于比较/去重的规范化键：Windows 大小写不敏感 */
export function pathKey(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

export function isLocalPath(filePath: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\') || filePath.startsWith('/')
}

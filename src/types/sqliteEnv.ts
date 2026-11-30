/** 远程 SQLite3 环境状态（与 Rust `services/sqlite_env.rs` 对应） */
export interface SqliteEnvStatus {
  /** 远程是否能找到可执行的 sqlite3 */
  installed: boolean
  /** `sqlite3 --version` 的原始首行 */
  version: string | null
  /** 版本是否满足 `-json` 要求（≥ 3.33.0） */
  versionOk: boolean
  /** 最低版本要求 */
  versionRequired: string
  /** 是否具备自动安装权限（root 或免密 sudo + 已知包管理器） */
  canInstall: boolean
  /** 识别到的包管理器 */
  packageManager: string | null
  /** 手动安装命令 */
  installCommand: string | null
  isRoot: boolean
  sudoNopasswd: boolean
}

export interface SqliteInstallResult {
  success: boolean
  message: string
  status: SqliteEnvStatus
  log?: string | null
}

/** 前端「SQLite 环境设置」弹窗状态 */
export interface SqliteSetupState {
  phase: 'installing' | 'failed' | 'manual'
  recordName: string
  status: SqliteEnvStatus
  message?: string
  log?: string | null
}

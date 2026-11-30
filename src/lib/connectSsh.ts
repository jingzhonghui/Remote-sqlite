import { useAppStore } from '../stores/useAppStore'
import type { SSHConfig } from '../types'
import type { SqliteEnvStatus } from '../types/sqliteEnv'

export interface ConnectOutcome {
  success: boolean
  message: string
  connectionId?: string
  /** 连接成功后恢复的数据库数量 */
  restored?: number
  /**
   * 远程 SQLite 环境检测结果（本地连接没有该字段）。
   * 检测失败不影响连接本身，仅表示无法确认环境是否可用。
   */
  sqlite?: SqliteEnvStatus
}

/**
 * 建立 SSH 连接、加入连接池，并恢复该连接上次打开的数据库。
 * 供连接管理页与数据浏览页共用，避免两处逻辑分叉。
 */
export async function connectSsh(config: SSHConfig): Promise<ConnectOutcome> {
  const store = useAppStore.getState()
  // 连接 id 与配置 id 保持一致，这样重启后仍能按 connectionId 找回已打开的库
  const configId = config.id || `conn_${Date.now()}`
  const withId: SSHConfig = { ...config, id: configId }

  try {
    const result = await window.electronAPI.ssh.connect(withId)
    if (!result.success) {
      return { success: false, message: result.message || '连接失败' }
    }

    const connectionId = result.connectionId || configId

    store.addToPool({
      id: connectionId,
      configId,
      kind: 'ssh',
      name: withId.name,
      host: withId.host,
      port: withId.port,
      username: withId.username,
      status: 'connected',
      connectedAt: new Date(),
    })
    store.setActiveConnectionId(connectionId)

    // 检测远程 sqlite3：查询依赖 `sqlite3 -json`（≥ 3.33.0）。
    // 检测本身失败（如临时通道错误）不阻断连接，交给后续查询自然报错。
    let sqlite: SqliteEnvStatus | undefined
    try {
      sqlite = await window.electronAPI.ssh.checkSqlite(connectionId)
    } catch {
      sqlite = undefined
    }

    // 环境不可用时不再尝试恢复库，避免一串无意义的失败请求；
    // 前端会在自动安装成功后重新打开数据库。
    if (sqlite && !sqlite.versionOk) {
      return {
        success: true,
        message: sqlite.installed
          ? `已连接，但服务器 sqlite3 版本过低（${sqlite.version ?? '未知'}，需 ≥ ${sqlite.versionRequired}）`
          : '已连接，但服务器未安装 sqlite3',
        connectionId,
        sqlite,
      }
    }

    // 恢复该连接上次打开的数据库
    const savedDbs = useAppStore.getState().databases.filter((db) => db.connectionId === connectionId)
    let restored = 0
    for (const db of savedDbs) {
      const tablesResult = await window.electronAPI.sqlite.getTables(connectionId, db.path)
      if (tablesResult.success) {
        useAppStore.getState().addDatabase({
          ...db,
          tables: tablesResult.tables.map((name) => ({ name, columns: [], indexes: [], rowCount: undefined })),
        })
        restored += 1
      }
    }

    return {
      success: true,
      message: restored > 0 ? `已连接，恢复了 ${restored} 个数据库` : '已连接',
      connectionId,
      restored,
      sqlite,
    }
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : '连接失败',
    }
  }
}

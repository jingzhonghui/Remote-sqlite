import { useAppStore } from '../stores/useAppStore'
import type { SSHConfig } from '../types'

export interface ConnectOutcome {
  success: boolean
  message: string
  connectionId?: string
  /** 连接成功后恢复的数据库数量 */
  restored?: number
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
    }
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : '连接失败',
    }
  }
}

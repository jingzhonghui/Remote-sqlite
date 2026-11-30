import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { SSHConfig, Connection, ConnectionPool, DatabaseInfo, SqlHistory, TableDesign, DesignerTab, TableInfo, ConnectionRecord } from '../types'
import { LOCAL_CONNECTION_ID } from '../types'
import type { AIConfig, ChatSession } from '../types/ai'
import { DEFAULT_AI_CONFIG } from '../types/ai'

export type Theme = 'dark' | 'light'

/** 跨页导航目标：tab 是目标页，其余字段是目标页可消费的上下文 */
export interface NavTarget {
  tab: 'database' | 'sql' | 'designer'
  table?: string
  connectionId?: string
  path?: string
  sql?: string
}

/**
 * 本地文件伪连接：让"打开的本地 .db"和远端库共用同一套 UI 与数据通路。
 * 它不需要登录，也不会被持久化，每次启动自动注入。
 */
export const LOCAL_PSEUDO_CONNECTION: Connection = {
  id: LOCAL_CONNECTION_ID,
  configId: LOCAL_CONNECTION_ID,
  kind: 'local',
  name: '本地文件',
  host: 'localhost',
  port: 0,
  username: '',
  status: 'connected',
  connectedAt: new Date(),
}

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

/**
 * 旧版本（version 0）只有 savedConnections（SSH 列表）+ databases（已打开库）。
 * 新版把两者合并成「连接记录」：一条记录 = 一个库。
 *
 * 迁移时同时给 databases 回填 recordId，保证左栏能把已打开的库挂到对应记录下。
 * 只做一次（通过 persist 的 version 门控），因此可以安全使用序号生成 id。
 */
function migrateLegacyState(persisted: unknown): any {
  const state: any = { ...(persisted as any) }
  if (Array.isArray(state.connectionRecords)) return state

  const savedConfigs: SSHConfig[] = Array.isArray(state.savedConnections) ? state.savedConnections : []
  const oldDatabases: DatabaseInfo[] = Array.isArray(state.databases) ? state.databases : []
  const records: ConnectionRecord[] = []
  const seen = new Set<string>()
  const now = Date.now()

  const push = (record: ConnectionRecord) => {
    const key = `${record.kind}|${record.path ?? ''}|${record.ssh?.id ?? ''}|${record.dbPath ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    records.push(record)
  }

  // 本地库：每个 .db 一条记录，名字取文件名
  for (const db of oldDatabases) {
    if (db.connectionId !== LOCAL_CONNECTION_ID || !db.path) continue
    push({
      id: `local_${db.path}`,
      kind: 'local',
      name: db.name || fileNameOf(db.path),
      path: db.path,
      createdAt: now,
    })
  }

  // SSH 配置：没有打开过库 → 一条待选库记录；打开过 → 每个库一条
  for (const config of savedConfigs) {
    const configId = config.id || `conn_${now}_${records.length}`
    const sshConfig: SSHConfig = { ...config, id: configId }
    const opened = oldDatabases.filter((db) => db.connectionId === configId && db.path)

    if (opened.length === 0) {
      push({
        id: configId,
        kind: 'ssh',
        name: config.name || config.host,
        ssh: sshConfig,
        createdAt: now,
      })
      continue
    }

    opened.forEach((db, index) => {
      push({
        id: opened.length === 1 ? configId : `${configId}__${index}`,
        kind: 'ssh',
        name: opened.length === 1 ? config.name : `${config.name} · ${fileNameOf(db.path)}`,
        ssh: sshConfig,
        dbPath: db.path,
        createdAt: now,
      })
    })
  }

  const databases = oldDatabases.map((db) => {
    if (db.connectionId === LOCAL_CONNECTION_ID) {
      const record = records.find((r) => r.kind === 'local' && r.path === db.path)
      return record ? { ...db, recordId: record.id } : db
    }
    const record = records.find(
      (r) => r.kind === 'ssh' && r.dbPath === db.path && r.ssh?.id === db.connectionId,
    )
    return record ? { ...db, recordId: record.id } : db
  })

  const { savedConnections: _discarded, ...rest } = state
  return { ...rest, connectionRecords: records, databases }
}

interface AppState {
  // 主题
  theme: Theme
  
  // 字体大小
  fontSize: number
  
  // 连接记录：用户命名的「一条记录 = 一个库」，本地与远程统一
  connectionRecords: ConnectionRecord[]
  connectionPool: ConnectionPool  // 连接池管理多个活跃连接
  activeConnectionId: string | null  // 当前选中的连接ID
  
  // 数据库
  databases: DatabaseInfo[]  // 所有打开的数据库
  currentDatabase: DatabaseInfo | null
  selectedTable: string | null
  
  // SQL 编辑器
  sqlHistory: SqlHistory[]
  savedQueries: { name: string; sql: string }[]
  
  // 表设计
  currentTableDesign: TableDesign | null
  
  // 可视化设计器标签页
  designerTabs: DesignerTab[]
  activeDesignerTabId: string | null
  
  // AI 助手
  aiConfig: AIConfig
  aiSessions: ChatSession[]
  currentAISessionId: string | null
  
  // Actions - 连接记录
  addConnectionRecord: (record: ConnectionRecord) => void
  updateConnectionRecord: (id: string, patch: Partial<ConnectionRecord>) => void
  removeConnectionRecord: (id: string) => void
  
  // Actions - 连接池
  addToPool: (connection: Connection) => void
  removeFromPool: (connectionId: string) => Promise<void>
  updatePoolConnection: (connectionId: string, updates: Partial<Connection>) => void
  setActiveConnectionId: (connectionId: string | null) => void
  getActiveConnection: () => Connection | null
  
  // Actions - 数据库
  setCurrentDatabase: (database: DatabaseInfo | null) => void
  addDatabase: (database: DatabaseInfo) => void
  removeDatabase: (connectionId: string, dbPath: string) => void
  updateDatabaseTables: (connectionId: string, dbPath: string, tables: TableInfo[]) => void
  setSelectedTable: (table: string | null) => void
  
  // Actions - SQL
  addSqlHistory: (history: SqlHistory) => void
  removeSqlHistory: (id: string) => void
  clearSqlHistory: () => void
  saveQuery: (name: string, sql: string) => void
  removeSavedQuery: (name: string) => void
  clearSavedQueries: () => void
  setCurrentTableDesign: (design: TableDesign | null) => void
  
  // Actions - 设计器标签页
  addDesignerTab: (tab: DesignerTab) => void
  removeDesignerTab: (tabId: string) => void
  setActiveDesignerTabId: (tabId: string | null) => void
  
  // Actions - 主题
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
  
  // Actions - 字体大小
  setFontSize: (size: number) => void
  
  // Actions - AI 配置
  setAIConfig: (config: Partial<AIConfig>) => void
  resetAIConfig: () => void
  initAIConfig: (config: Partial<AIConfig>) => void  // 仅初始化，不保存到后端
  
  // Actions - AI 会话
  addAISession: (session: ChatSession) => void
  removeAISession: (sessionId: string) => void
  setCurrentAISessionId: (sessionId: string | null) => void
  clearAISessions: () => void

  // 页面导航（跨页跳转，如「打开数据浏览」）
  navigateTarget: NavTarget | null
  navigate: (tab: NavTarget['tab'], payload?: Omit<NavTarget, 'tab'>) => void
  consumeNavigate: () => void
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      // Initial state
      theme: 'dark',
      fontSize: 16,
      connectionRecords: [],
      connectionPool: { connections: [LOCAL_PSEUDO_CONNECTION], activeConnectionId: LOCAL_CONNECTION_ID },
      activeConnectionId: LOCAL_CONNECTION_ID,
      databases: [],
      currentDatabase: null,
      selectedTable: null,
      sqlHistory: [],
      savedQueries: [],
      currentTableDesign: null,
      designerTabs: [],
      activeDesignerTabId: null,
      
      // AI 助手初始状态
      aiConfig: DEFAULT_AI_CONFIG,
      aiSessions: [],
      currentAISessionId: null,

      navigateTarget: null,

      // Actions - 连接记录
      addConnectionRecord: (record) =>
        set((state) => {
          const exists = state.connectionRecords.find((r) => r.id === record.id)
          return {
            connectionRecords: exists
              ? state.connectionRecords.map((r) => (r.id === record.id ? { ...r, ...record } : r))
              : [...state.connectionRecords, record],
          }
        }),

      updateConnectionRecord: (id, patch) =>
        set((state) => ({
          connectionRecords: state.connectionRecords.map((r) => (r.id === id ? { ...r, ...patch } : r)),
        })),

      removeConnectionRecord: (id) =>
        set((state) => ({
          connectionRecords: state.connectionRecords.filter((r) => r.id !== id),
        })),

      // Actions - 连接池
      addToPool: (connection) =>
        set((state) => {
          const exists = state.connectionPool.connections.find(c => c.id === connection.id)
          if (exists) {
            return {
              connectionPool: {
                ...state.connectionPool,
                connections: state.connectionPool.connections.map(c =>
                  c.id === connection.id ? { ...c, ...connection } : c
                ),
              },
            }
          }
          return {
            connectionPool: {
              ...state.connectionPool,
              connections: [...state.connectionPool.connections, connection],
              activeConnectionId: state.connectionPool.activeConnectionId || connection.id,
            },
            activeConnectionId: state.activeConnectionId || connection.id,
          }
        }),

      removeFromPool: async (connectionId) => {
        if (connectionId !== LOCAL_CONNECTION_ID) {
          try {
            await window.electronAPI.ssh.disconnect(connectionId)
          } catch (e) {
            console.error('断开连接失败:', e)
          }
        }
        set((state) => {
          const remaining = state.connectionPool.connections.filter(c => c.id !== connectionId)
          return {
            connectionPool: {
              connections: remaining,
              activeConnectionId: state.connectionPool.activeConnectionId === connectionId
                ? remaining[0]?.id || null
                : state.connectionPool.activeConnectionId,
            },
            activeConnectionId: state.activeConnectionId === connectionId
              ? remaining[0]?.id || null
              : state.activeConnectionId,
            // 移除该连接的数据库
            databases: state.databases.filter(db => db.connectionId !== connectionId),
            currentDatabase: state.currentDatabase?.connectionId === connectionId ? null : state.currentDatabase,
          }
        })
      },

      updatePoolConnection: (connectionId, updates) =>
        set((state) => ({
          connectionPool: {
            ...state.connectionPool,
            connections: state.connectionPool.connections.map(c =>
              c.id === connectionId ? { ...c, ...updates } : c
            ),
          },
        })),

      setActiveConnectionId: (connectionId) =>
        set((state) => {
          // 切换当前连接时，当前数据库必须跟着走，避免拿 A 连接的库去 B 连接上查
          const belongsToActive = state.currentDatabase?.connectionId === connectionId
          const fallback = state.databases.find(d => d.connectionId === connectionId) ?? null
          return {
            activeConnectionId: connectionId,
            connectionPool: {
              ...state.connectionPool,
              activeConnectionId: connectionId,
            },
            currentDatabase: belongsToActive ? state.currentDatabase : fallback,
          }
        }),

      getActiveConnection: () => {
        const state = get()
        return state.connectionPool.connections.find(c => c.id === state.activeConnectionId) || null
      },

      // Actions - 数据库
      setCurrentDatabase: (database) =>
        set(() => ({
          currentDatabase: database,
        })),

      addDatabase: (database) =>
        set((state) => {
          const exists = state.databases.find(d => d.path === database.path && d.connectionId === database.connectionId)
          if (exists) {
            return {
              databases: state.databases.map(d =>
                d.path === database.path && d.connectionId === database.connectionId ? database : d
              ),
              currentDatabase: database,
            }
          }
          return {
            databases: [...state.databases, database],
            currentDatabase: database,
          }
        }),

      removeDatabase: (connectionId, dbPath) =>
        set((state) => ({
          databases: state.databases.filter(d => !(d.connectionId === connectionId && d.path === dbPath)),
          currentDatabase: state.currentDatabase?.connectionId === connectionId && state.currentDatabase?.path === dbPath
            ? null
            : state.currentDatabase,
        })),

      updateDatabaseTables: (connectionId, dbPath, tables) =>
        set((state) => ({
          databases: state.databases.map(d =>
            d.connectionId === connectionId && d.path === dbPath ? { ...d, tables } : d
          ),
          currentDatabase:
            state.currentDatabase?.connectionId === connectionId && state.currentDatabase?.path === dbPath
              ? { ...state.currentDatabase, tables }
              : state.currentDatabase,
        })),

      setSelectedTable: (table) =>
        set(() => ({
          selectedTable: table,
        })),

      addSqlHistory: (history) =>
        set((state) => ({
          sqlHistory: [history, ...state.sqlHistory.slice(0, 99)],
        })),

      removeSqlHistory: (id) =>
        set((state) => ({
          sqlHistory: state.sqlHistory.filter((h) => h.id !== id),
        })),

      clearSqlHistory: () =>
        set(() => ({
          sqlHistory: [],
        })),

      saveQuery: (name, sql) =>
        set((state) => ({
          savedQueries: [...state.savedQueries.filter((q) => q.name !== name), { name, sql }],
        })),

      removeSavedQuery: (name) =>
        set((state) => ({
          savedQueries: state.savedQueries.filter((q) => q.name !== name),
        })),

      clearSavedQueries: () =>
        set(() => ({
          savedQueries: [],
        })),

      setCurrentTableDesign: (design) =>
        set(() => ({
          currentTableDesign: design,
        })),

      addDesignerTab: (tab) =>
        set((state) => {
          const existing = state.designerTabs.find(
            t => t.mode === tab.mode && t.tableName === tab.tableName
          )
          if (existing) {
            return { activeDesignerTabId: existing.id }
          }
          return {
            designerTabs: [...state.designerTabs, tab],
            activeDesignerTabId: tab.id,
          }
        }),

      removeDesignerTab: (tabId) =>
        set((state) => {
          const newTabs = state.designerTabs.filter(t => t.id !== tabId)
          const closedIdx = state.designerTabs.findIndex(t => t.id === tabId)
          const newActive = state.activeDesignerTabId === tabId
            ? (newTabs[closedIdx] || newTabs[closedIdx - 1] || null)?.id || null
            : state.activeDesignerTabId
          return {
            designerTabs: newTabs,
            activeDesignerTabId: newActive,
          }
        }),

      setActiveDesignerTabId: (tabId) =>
        set(() => ({ activeDesignerTabId: tabId })),

      // Actions - 主题
      setTheme: (theme) =>
        set(() => ({
          theme,
        })),

      toggleTheme: () =>
        set((state) => ({
          theme: state.theme === 'dark' ? 'light' : 'dark',
        })),

      // Actions - 字体大小
      setFontSize: (size) =>
        set(() => ({
          fontSize: Math.min(20, Math.max(12, Math.round(size))),
        })),
      
      // Actions - AI 配置
      setAIConfig: (config) => {
        set((state) => ({
          aiConfig: { ...state.aiConfig, ...config },
        }))
        // 保存到后端（使用 setTimeout 避免在渲染时同步调用）
        setTimeout(() => {
          const currentConfig = get().aiConfig
          if (typeof window !== 'undefined' && (window as any).electronAPI?.ai?.setConfig) {
            (window as any).electronAPI.ai.setConfig(currentConfig).catch((err: any) => {
              console.error('保存 AI 配置失败:', err)
            })
          }
        }, 0)
      },
      
      resetAIConfig: () =>
        set(() => ({
          aiConfig: DEFAULT_AI_CONFIG,
        })),
      
      initAIConfig: (config) =>
        set((state) => ({
          aiConfig: { ...state.aiConfig, ...config },
        })),
      
      // Actions - AI 会话
      addAISession: (session) =>
        set((state) => ({
          aiSessions: [...state.aiSessions, session],
          currentAISessionId: session.id,
        })),
      
      removeAISession: (sessionId) =>
        set((state) => {
          const newSessions = state.aiSessions.filter((s) => s.id !== sessionId)
          return {
            aiSessions: newSessions,
            currentAISessionId:
              state.currentAISessionId === sessionId
                ? newSessions[newSessions.length - 1]?.id || null
                : state.currentAISessionId,
          }
        }),
      
      setCurrentAISessionId: (sessionId) =>
        set(() => ({
          currentAISessionId: sessionId,
        })),
      
      clearAISessions: () =>
        set(() => ({
          aiSessions: [],
          currentAISessionId: null,
        })),

      // 跨页导航
      navigate: (tab, payload) =>
        set(() => ({
          navigateTarget: { tab, ...(payload ?? {}) } as NavTarget,
        })),

      consumeNavigate: () =>
        set(() => ({
          navigateTarget: null,
        })),
    }),
    {
      name: 'remote-sqlite-storage',
      version: 2,
      migrate: (persisted, version) => {
        let state: any = migrateLegacyState(persisted)
        // v2：默认界面字号 14 → 16。旧的 14 即老默认值，一并迁移；
        // 其他显式选择过的值保持不变。
        if (version < 2 && state?.fontSize === 14) {
          state = { ...state, fontSize: 16 }
        }
        return state
      },
      partialize: (state) => ({
        theme: state.theme,
        fontSize: state.fontSize,
        connectionRecords: state.connectionRecords,
        savedQueries: state.savedQueries,
        databases: state.databases,
        currentDatabase: state.currentDatabase,
        selectedTable: state.selectedTable,
        // AI 配置持久化（API Key 除外，需要加密存储）
        aiConfig: {
          ...state.aiConfig,
          apiKey: '', // 不持久化 API Key，需要通过 IPC 加密存储
        },
      }),
    }
  )
)

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { SSHConfig, Connection, ConnectionPool, DatabaseInfo, SqlHistory, TableDesign, DesignerTab, TableInfo } from '../types'
import { LOCAL_CONNECTION_ID } from '../types'
import type { AIConfig, ChatSession } from '../types/ai'
import { DEFAULT_AI_CONFIG } from '../types/ai'

export type Theme = 'dark' | 'light'

/** 跨页导航目标：tab 是目标页，其余字段是目标页可消费的上下文 */
export interface NavTarget {
  tab: 'connection' | 'database' | 'sql' | 'designer'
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

interface AppState {
  // 主题
  theme: Theme
  
  // 字体大小
  fontSize: number
  
  // SSH 连接
  savedConnections: SSHConfig[]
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
  
  // Actions - 连接管理
  addConnection: (config: SSHConfig) => void
  removeConnection: (id: string) => void
  updateConnection: (id: string, config: Partial<SSHConfig>) => void
  
  // Actions - 连接池
  addToPool: (connection: Connection) => void
  removeFromPool: (connectionId: string) => void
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
      fontSize: 14,
      savedConnections: [],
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

      // Actions - 连接管理
      addConnection: (config) =>
        set((state) => ({
          savedConnections: [...state.savedConnections, { ...config, id: config.id || `conn_${Date.now()}` }],
        })),

      removeConnection: async (id) => {
        // 如果连接在池中，先断开
        const pool = get().connectionPool
        const connInPool = pool.connections.find(c => c.configId === id)
        if (connInPool && connInPool.kind !== 'local') {
          try {
            await window.electronAPI.ssh.disconnect(connInPool.id)
          } catch (e) {
            console.error('断开连接失败:', e)
          }
        }
        // 移除连接配置
        set((state) => ({
          savedConnections: state.savedConnections.filter((c) => c.id !== id),
          // 同时从连接池移除
          connectionPool: {
            ...state.connectionPool,
            connections: state.connectionPool.connections.filter(c => c.configId !== id),
            activeConnectionId: state.connectionPool.activeConnectionId === connInPool?.id 
              ? state.connectionPool.connections.find(c => c.configId !== id)?.id || null 
              : state.connectionPool.activeConnectionId,
          },
          // 移除相关数据库
          databases: state.databases.filter(db => db.connectionId !== connInPool?.id),
          // 如果当前数据库属于被删除的连接，清空
          currentDatabase: state.currentDatabase?.connectionId === connInPool?.id ? null : state.currentDatabase,
          activeConnectionId: state.activeConnectionId === connInPool?.id 
            ? pool.connections.find(c => c.configId !== id)?.id || null 
            : state.activeConnectionId,
        }))
      },

      updateConnection: (id, config) =>
        set((state) => ({
          savedConnections: state.savedConnections.map((c) =>
            c.id === id ? { ...c, ...config } : c
          ),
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
          fontSize: size,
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
      partialize: (state) => ({
        theme: state.theme,
        fontSize: state.fontSize,
        savedConnections: state.savedConnections,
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

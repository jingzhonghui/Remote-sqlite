/**
 * Tauri IPC 桥接层
 *
 * 目标：让现有 React 代码零改动地在 Tauri 下运行。
 * 做法是在应用启动时把一组与 `electron/preload.ts` 完全同构的 API 挂到
 * `window.electronAPI` 上，内部用 `invoke` / `listen` 转发到 Rust commands。
 *
 * 只在 Tauri 环境（存在 `__TAURI_INTERNALS__`）下生效；
 * 在 Vite 浏览器预览等环境下不会覆盖任何东西。
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

// Tauri 的 `invoke` 会把命令名里的 `_` 直接当作参数分隔符映射，
// 这里统一用下划线命名，与 Rust 侧 `#[tauri::command]` 函数名一致。
const call = <T = any>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  invoke<T>(cmd, args as any)

// ---------------------------------------------------------------------------
// 事件订阅辅助
// ---------------------------------------------------------------------------

interface StreamHandlers {
  streamId: string | null
  onStart?: (streamId: string) => void
  onChunk?: (streamId: string, chunk: any) => void
  onError?: (streamId: string, error: string) => void
  unlisteners: Array<() => void>
}

// ---------------------------------------------------------------------------
// API 实现
// ---------------------------------------------------------------------------

function createApi() {
  const api = {
    ssh: {
      testConnection: (config: any) => call('ssh_test_connection', { config }),
      connect: (config: any) => call('ssh_connect', { config }),
      disconnect: (connectionId: string) => call('ssh_disconnect', { connectionId }),
      listConnections: () => call('ssh_list_connections'),
      listDirectory: (connectionId: string, dirPath: string) =>
        call('ssh_list_directory', { connectionId, dirPath }),
      /** 检测远程 sqlite3 是否存在、版本是否 ≥ 3.33.0、能否自动安装 */
      checkSqlite: (connectionId: string) =>
        call<import('../../types/sqliteEnv').SqliteEnvStatus>('ssh_check_sqlite', { connectionId }),
      /** 在远程自动安装 sqlite3（仅 root 或免密 sudo） */
      installSqlite: (connectionId: string) =>
        call<import('../../types/sqliteEnv').SqliteInstallResult>('ssh_install_sqlite', {
          connectionId,
        }),
    },

    sqlite: {
      execute: (connectionId: string, dbPath: string, sql: string) =>
        call('sqlite_execute', { connectionId, dbPath, sql }),
      query: (connectionId: string, dbPath: string, sql: string) =>
        call('sqlite_query', { connectionId, dbPath, sql }),
      /** 新增：分页查询（只有单条 SELECT 才会真正分页） */
      queryPage: (
        connectionId: string,
        dbPath: string,
        sql: string,
        page: number,
        pageSize: number
      ) => call('sqlite_query_page', { connectionId, dbPath, sql, page, pageSize }),
      getTables: (connectionId: string, dbPath: string) =>
        call('sqlite_get_tables', { connectionId, dbPath }),
      getTableInfo: (connectionId: string, dbPath: string, tableName: string) =>
        call('sqlite_get_table_info', { connectionId, dbPath, tableName }),
      getIndexes: (connectionId: string, dbPath: string, tableName: string) =>
        call('sqlite_get_indexes', { connectionId, dbPath, tableName }),
      closeLocal: (dbPath: string) => call('sqlite_close_local', { dbPath }),
    },

    file: {
      openSqliteFile: () => call('dialog_open_sqlite_file'),
      /** 保存文本到本地（HTML5 下载，Tauri 下没有 Node fs） */
      saveTextFile: (filename: string, content: string, mimeType: string) =>
        Promise.resolve(saveTextFile(filename, content, mimeType)),
    },

    ai: {
      getConfig: () => call('ai_get_config'),
      setConfig: (config: any) => call('ai_set_config', { config }),
      /** 拉取模型列表（GET {baseUrl}/models），apiKey 为空时后端回退已存 Key */
      fetchModels: (params: { baseUrl: string; apiKey?: string }) =>
        call('ai_fetch_models', { params }),

      /**
       * 发起流式对话。
       *
       * 与 Electron 版不同：Electron 版用单个全局 `sessionId` 做中断键，
       * 这里改为用后端返回的真实 `streamId`，多会话并发时不会互相打断。
       */
      chatStream: (
        params: { input: string; context: any; sessionId?: string },
        callbacks: {
          onStart?: (streamId: string) => void
          onChunk?: (streamId: string, chunk: any) => void
          onError?: (streamId: string, error: string) => void
        }
      ) => {
        const h: StreamHandlers = { streamId: null, unlisteners: [] }
        let cleaned = false
        let disposed = false

        const cleanup = () => {
          if (cleaned) return
          cleaned = true
          h.unlisteners.forEach((fn) => fn())
          h.unlisteners = []
        }

        const own = (id: string | null) => !h.streamId || !id || h.streamId === id
        const attach = (p: Promise<UnlistenFn>) => {
          p.then((fn) => {
            if (disposed) fn()
            else h.unlisteners.push(fn)
          }).catch(() => {})
        }

        attach(
          listen<{ streamId: string }>('ai:stream-start', (e) => {
            if (disposed) return
            if (!h.streamId) h.streamId = e.payload.streamId
            if (own(e.payload.streamId)) callbacks.onStart?.(e.payload.streamId)
          })
        )
        attach(
          listen<{ streamId: string; chunk: any }>('ai:stream-chunk', (e) => {
            if (disposed) return
            if (own(e.payload.streamId)) callbacks.onChunk?.(e.payload.streamId, e.payload.chunk)
          })
        )
        attach(
          listen<{ streamId: string; error: string }>('ai:stream-error', (e) => {
            if (disposed) return
            if (own(e.payload.streamId)) callbacks.onError?.(e.payload.streamId, e.payload.error)
          })
        )

        // 等监听器注册完成再发起，否则可能丢失 stream-start
        setTimeout(() => {
          call<{ success: boolean; streamId: string }>('ai_chat_stream', { params })
            .then((res) => {
              if (disposed) {
                // 用户已经放弃：立刻中止
                if (res?.streamId) call('ai_abort_stream', { streamId: res.streamId })
                return
              }
              if (res?.streamId) h.streamId = res.streamId
            })
            .catch((err) => {
              if (!disposed) callbacks.onError?.(h.streamId ?? '', String(err))
            })
        }, 0)

        return () => {
          const id = h.streamId
          disposed = true
          cleanup()
          if (id) call('ai_abort_stream', { streamId: id })
        }
      },

      generateSQL: (params: { description: string; context: any }) =>
        call('ai_generate_sql', { params }),
      diagnoseError: (params: { sql: string; error: string; context: any }) =>
        call('ai_diagnose_error', { params }),

      getSessions: () => call('ai_get_sessions'),
      getSession: (sessionId: string) => call('ai_get_session', { sessionId }),
      deleteSession: (sessionId: string) => call('ai_delete_session', { sessionId }),
      syncSession: (session: any) => call('ai_sync_session', { session }),
      clearSessions: () => call('ai_clear_sessions'),

      openPopoutWindow: (sessionId?: string) =>
        call('ai_open_popout', { sessionId: sessionId ?? null }),
      closePopoutWindow: () => call('ai_close_popout'),
      onPopoutClosed: (callback: () => void) => {
        let un: UnlistenFn | null = null
        let disposed = false
        listen('ai:popout-closed', () => callback()).then((fn) => {
          if (disposed) fn()
          else un = fn
        })
        return () => {
          disposed = true
          un?.()
        }
      },

      /** 新增：危险 SQL 的人工确认回执（Electron 版此处是 TODO 桩） */
      confirmExecution: (executionId: string, approved: boolean, sql?: string) =>
        call('ai_confirm', { executionId, approved, sql: sql ?? null }),
    },
  }

  return api
}

/**
 * Tauri 渲染进程里不存在 Node 环境，渲染侧代码只能用 HTML5 Blob 下载；
 * 把本地导出统一走这个辅助函数（Blob 在 src-tauri 的默认 WebView 里可用）。
 */
function saveTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  return true
}

export type TauriBridgeApi = ReturnType<typeof createApi>

let installed = false

/** 把 `window.electronAPI` 指向 Tauri 实现（幂等） */
export function installTauriBridge(): void {
  if (installed) return
  if (!isTauri()) return
  installed = true
  const api = createApi()
  try {
    Object.defineProperty(window, 'electronAPI', {
      value: api,
      writable: true,
      configurable: true,
    })
  } catch {
    ;(window as any).electronAPI = api
  }
  // 便于调试与类型推断
  ;(window as any).__tauriBridge = api
}
/// <reference types="vite/client" />

interface Window {
  electronAPI: {
    ssh: {
      testConnection: (config: SSHConfig) => Promise<{ success: boolean; message: string }>
      connect: (config: SSHConfig) => Promise<{ success: boolean; connectionId: string; message: string }>
      disconnect: (connectionId: string) => Promise<{ success: boolean }>
      listConnections: () => Promise<Array<{ id: string; name: string; host: string; status: string }>>
      listDirectory: (connectionId: string, dirPath: string) => Promise<{
        success: boolean
        path: string
        parent: string | null
        items: Array<{
          name: string
          type: 'file' | 'directory' | 'link'
          size: number
          modified: string
          isDbFile: boolean
        }>
        message?: string
      }>
      checkSqlite: (connectionId: string) => Promise<import('./types/sqliteEnv').SqliteEnvStatus>
      installSqlite: (connectionId: string) => Promise<import('./types/sqliteEnv').SqliteInstallResult>
    }
    sqlite: {
      execute: (connectionId: string, dbPath: string, sql: string) => Promise<{ success: boolean; affectedRows?: number; message?: string }>
      query: (connectionId: string, dbPath: string, sql: string) => Promise<{ success: boolean; columns: string[]; rows: any[]; message?: string }>
      queryPage: (
        connectionId: string,
        dbPath: string,
        sql: string,
        page: number,
        pageSize: number
      ) => Promise<{
        success: boolean
        columns: string[]
        rows: any[]
        message?: string
        paged: boolean
        total?: number
        page?: number
        pageSize?: number
      }>
      getTables: (connectionId: string, dbPath: string) => Promise<{ success: boolean; tables: string[]; views: string[]; message?: string }>
      getTableInfo: (connectionId: string, dbPath: string, tableName: string) => Promise<{ success: boolean; columns: any[]; message?: string }>
      getIndexes: (connectionId: string, dbPath: string, tableName: string) => Promise<{ success: boolean; indexes: any[]; message?: string }>
      closeLocal: (dbPath: string) => Promise<{ success: boolean }>
    }
    file: {
      openSqliteFile: () => Promise<{ success: boolean; paths: string[] }>
    }
    ai?: {
      getConfig: () => Promise<any>
      setConfig: (config: any) => Promise<{ success: boolean; message?: string }>
      chatStream: (
        params: { input: string; context: any; sessionId?: string },
        callbacks: {
          onStart?: (streamId: string) => void
          onChunk?: (streamId: string, chunk: any) => void
          onError?: (streamId: string, error: string) => void
        }
      ) => () => void
      generateSQL: (params: { description: string; context: any }) => Promise<{ success: boolean; sql?: string; explanation?: string; safety?: string; message?: string }>
      diagnoseError: (params: { sql: string; error: string; context: any }) => Promise<{ success: boolean; diagnosis?: string; suggestion?: string; fixedSQL?: string; message?: string }>
      getSessions: () => Promise<{ success: boolean; sessions?: any[]; message?: string }>
      getSession: (sessionId: string) => Promise<{ success: boolean; session?: any; message?: string }>
      deleteSession: (sessionId: string) => Promise<{ success: boolean; message?: string }>
      syncSession: (session: any) => Promise<{ success: boolean; message?: string }>
      clearSessions: () => Promise<{ success: boolean; message?: string }>
      openPopoutWindow: (sessionId?: string) => Promise<{ success: boolean }>
      closePopoutWindow: () => Promise<{ success: boolean }>
      onPopoutClosed: (callback: () => void) => () => void
      confirmExecution?: (executionId: string, approved: boolean, sql?: string) => Promise<{ success: boolean; message?: string }>
    }
  }
}

interface SSHConfig {
  id?: string
  name: string
  host: string
  port: number
  username: string
  authType: 'password' | 'privateKey'
  password?: string
  privateKey?: string
  passphrase?: string
  jumpHost?: SSHConfig
}
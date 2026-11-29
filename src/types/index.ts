// SSH 连接配置
export interface SSHConfig {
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

// 连接类型：SSH 远程服务器 或 本地文件
export type ConnectionKind = 'ssh' | 'local'

/** 本地文件伪连接的固定 id，主进程与服务层共用同一约定 */
export const LOCAL_CONNECTION_ID = 'local'

/**
 * 一条「连接记录」= 一个用户命名的数据库。
 * 本地记录指向一个本机 .db 文件；远程记录指向某台 SSH 服务器上的一个 .db 文件。
 * 左栏只渲染这些记录，双击才真正打开。
 */
export interface ConnectionRecord {
  /** 稳定 id：远程记录同时用作 SSH 配置 id，打开时连接池的 configId 与之一致 */
  id: string
  kind: ConnectionKind
  /** 用户取的名字 */
  name: string
  /** 本地库路径（kind = local） */
  path?: string
  /** SSH 配置（kind = ssh） */
  ssh?: SSHConfig
  /** 远端库路径（kind = ssh；首次双击时补全） */
  dbPath?: string
  createdAt: number
}

// 连接状态
export interface Connection {
  id: string
  configId: string  // 关联的配置ID
  kind?: ConnectionKind
  name: string
  host: string
  port: number
  username: string
  status: 'connected' | 'connecting' | 'disconnected' | 'error'
  connectedAt?: Date
  errorMessage?: string
  lastDatabase?: string  // 最后使用的数据库路径
}

// 连接池 - 管理所有活跃连接
export interface ConnectionPool {
  connections: Connection[]
  activeConnectionId: string | null  // 当前选中的连接
}

// 数据库信息
export interface DatabaseInfo {
  path: string
  name: string
  size?: number
  tables: TableInfo[]
  /** 视图名（SQLite `type='view'`），左栏「视图」分组使用 */
  views?: string[]
  connectionId: string  // 关联的连接ID（本地固定为 'local'）
  /** 来源连接记录 id，左栏据此把已打开的库挂到对应记录下 */
  recordId?: string
}

// 表信息
export interface TableInfo {
  name: string
  columns: ColumnInfo[]
  indexes: IndexInfo[]
  rowCount?: number
}

// 列信息
export interface ColumnInfo {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: any
  pk: number
}

// 索引信息
export interface IndexInfo {
  name: string
  unique: number
  origin: string
  partial: number
  columns: string[]
}

// 查询结果
export interface QueryResult {
  columns: string[]
  rows: any[]
  executionTime?: number
  affectedRows?: number
}

// SQL 历史记录
export interface SqlHistory {
  id: string
  sql: string
  timestamp: Date
  executionTime: number
  success: boolean
}

// 建表列定义
export interface ColumnDefinition {
  id: string
  name: string
  type: string
  length?: number
  nullable: boolean
  defaultValue?: string
  isPrimaryKey: boolean
  isAutoIncrement: boolean
  isUnique: boolean
}

// 外键定义
export interface ForeignKeyDefinition {
  id: string
  column: string
  refTable: string
  refColumn: string
  onDelete?: string
  onUpdate?: string
}

// 表设计
export interface TableDesign {
  name: string
  columns: ColumnDefinition[]
  foreignKeys: ForeignKeyDefinition[]
  indexes: IndexDefinition[]
}

// 索引定义
export interface IndexDefinition {
  id: string
  name: string
  columns: string[]
  unique: boolean
}

// 可视化设计器标签页
export interface DesignerTab {
  id: string
  mode: 'view' | 'create'
  tableName?: string
  title: string
}

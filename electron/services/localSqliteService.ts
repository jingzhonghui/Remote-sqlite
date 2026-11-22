import fs from 'node:fs'
import path from 'node:path'

/**
 * 本地 SQLite 执行器
 *
 * 使用 better-sqlite3（N-API 预编译，无需按 Electron ABI 重建）。
 * 对外暴露的方法签名与 SQLiteService 保持一致，便于上层统一分发。
 */

interface QueryResult {
  success: boolean
  columns: string[]
  rows: any[]
  message?: string
}

interface ExecuteResult {
  success: boolean
  affectedRows?: number
  message?: string
}

interface ColumnInfo {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: any
  pk: number
}

interface IndexInfo {
  name: string
  unique: number
  origin: string
  partial: number
  columns: string[]
}

// better-sqlite3 是 CJS 原生模块，延迟加载：加载失败时只影响本地功能，不影响 SSH 远程链路
let DatabaseCtor: any = null
async function getDatabaseCtor() {
  if (!DatabaseCtor) {
    const mod: any = await import('better-sqlite3')
    DatabaseCtor = mod?.default ?? mod
  }
  return DatabaseCtor
}

const SQLITE_MAGIC = 'SQLite format 3\u0000'

/**
 * 拆分多语句 SQL。
 * 需要保留字符串、标识符、注释里的分号，并避免把触发器体内的分号当作语句结束。
 */
export function splitStatements(sql: string): string[] {
  const statements: string[] = []
  let buffer = ''
  let i = 0

  const pushStatement = () => {
    const trimmed = buffer.trim()
    if (trimmed) statements.push(trimmed)
    buffer = ''
  }

  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]

    // 行注释
    if (ch === '-' && next === '-') {
      const lineEnd = sql.indexOf('\n', i)
      const end = lineEnd === -1 ? sql.length : lineEnd
      buffer += sql.slice(i, end)
      i = end
      continue
    }

    // 块注释
    if (ch === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2)
      const end = close === -1 ? sql.length : close + 2
      buffer += sql.slice(i, end)
      i = end
      continue
    }

    // 字符串与引号标识符：'' / "" / `` 视为转义
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2
            continue
          }
          j += 1
          break
        }
        j += 1
      }
      buffer += sql.slice(i, j)
      i = j
      continue
    }

    // [方括号标识符]
    if (ch === '[') {
      const close = sql.indexOf(']', i)
      const end = close === -1 ? sql.length : close + 1
      buffer += sql.slice(i, end)
      i = end
      continue
    }

    if (ch === ';') {
      // CREATE TRIGGER 的 BEGIN...END 体内含分号，需等到 END; 才结束
      const isTrigger = /^\s*create\s+(temp\s+|temporary\s+)?trigger\b/i.test(buffer)
      if (isTrigger && !/\bend\s*$/i.test(buffer.trim())) {
        buffer += ch
        i += 1
        continue
      }
      pushStatement()
      i += 1
      continue
    }

    buffer += ch
    i += 1
  }

  pushStatement()
  return statements
}

function normalizeValue(value: any): any {
  if (Buffer.isBuffer(value)) {
    // BLOB 走 JSON 通道会变成乱码，统一转成十六进制预览
    const hex = value.subarray(0, 32).toString('hex')
    return value.length > 32 ? `0x${hex}… (${value.length} bytes)` : `0x${hex}`
  }
  if (typeof value === 'bigint') return value.toString()
  return value
}

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function quoteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export class LocalSQLiteService {
  private handles = new Map<string, any>()

  /** 校验文件确实是 SQLite 数据库，避免把任意文件当库打开 */
  private validateFile(dbPath: string): void {
    if (!fs.existsSync(dbPath)) {
      throw new Error(`文件不存在: ${dbPath}`)
    }
    const stat = fs.statSync(dbPath)
    if (!stat.isFile()) {
      throw new Error(`不是文件: ${dbPath}`)
    }
    if (stat.size === 0) return // 空文件是合法的新数据库
    const fd = fs.openSync(dbPath, 'r')
    try {
      const header = Buffer.alloc(16)
      fs.readSync(fd, header, 0, 16, 0)
      if (header.toString('utf8') !== SQLITE_MAGIC) {
        throw new Error('不是有效的 SQLite 数据库文件')
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  private async open(dbPath: string): Promise<any> {
    const key = path.resolve(dbPath)
    const cached = this.handles.get(key)
    if (cached && cached.open) return cached

    this.validateFile(key)
    const Database = await getDatabaseCtor()
    const db = new Database(key, { fileMustExist: true })
    // 避免外部进程短暂占用时立刻报 database is locked
    db.pragma('busy_timeout = 5000')
    this.handles.set(key, db)
    return db
  }

  close(dbPath: string): void {
    const key = path.resolve(dbPath)
    const db = this.handles.get(key)
    if (db) {
      try {
        db.close()
      } catch {
        // 忽略关闭异常
      }
      this.handles.delete(key)
    }
  }

  closeAll(): void {
    for (const key of Array.from(this.handles.keys())) {
      this.close(key)
    }
  }

  async query(dbPath: string, sql: string): Promise<QueryResult> {
    try {
      const db = await this.open(dbPath)
      const statements = splitStatements(sql)
      if (statements.length === 0) {
        return { success: true, columns: [], rows: [] }
      }

      let columns: string[] = []
      let rows: any[] = []

      for (const statement of statements) {
        const stmt = db.prepare(statement)
        if (stmt.reader) {
          const result = stmt.all().map((row: any) => {
            const next: Record<string, any> = {}
            for (const key of Object.keys(row)) next[key] = normalizeValue(row[key])
            return next
          })
          columns = stmt.columns().map((column: any) => column.name)
          rows = result
        } else {
          stmt.run()
        }
      }

      return { success: true, columns, rows }
    } catch (error) {
      return {
        success: false,
        columns: [],
        rows: [],
        message: error instanceof Error ? error.message : '查询失败',
      }
    }
  }

  async execute(dbPath: string, sql: string): Promise<ExecuteResult> {
    try {
      const db = await this.open(dbPath)
      const statements = splitStatements(sql)
      let affectedRows = 0

      for (const statement of statements) {
        const stmt = db.prepare(statement)
        if (stmt.reader) {
          stmt.all()
        } else {
          affectedRows += stmt.run().changes ?? 0
        }
      }

      return { success: true, affectedRows }
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : '执行失败',
      }
    }
  }

  async getTables(dbPath: string): Promise<{ success: boolean; tables: string[]; message?: string }> {
    const sql = `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    const result = await this.query(dbPath, sql)
    if (!result.success) {
      return { success: false, tables: [], message: result.message }
    }
    return { success: true, tables: result.rows.map((row) => row.name) }
  }

  async getTableInfo(
    dbPath: string,
    tableName: string
  ): Promise<{ success: boolean; columns: ColumnInfo[]; message?: string }> {
    const result = await this.query(dbPath, `PRAGMA table_info(${quoteIdentifier(tableName)})`)
    if (!result.success) {
      return { success: false, columns: [], message: result.message }
    }
    const columns: ColumnInfo[] = result.rows.map((row) => ({
      cid: row.cid,
      name: row.name,
      type: row.type,
      notnull: row.notnull,
      dflt_value: row.dflt_value,
      pk: row.pk,
    }))
    return { success: true, columns }
  }

  async getIndexes(
    dbPath: string,
    tableName: string
  ): Promise<{ success: boolean; indexes: IndexInfo[]; message?: string }> {
    const listResult = await this.query(dbPath, `PRAGMA index_list(${quoteIdentifier(tableName)})`)
    if (!listResult.success) {
      return { success: false, indexes: [], message: listResult.message }
    }

    const indexes: IndexInfo[] = []
    for (const row of listResult.rows) {
      const infoResult = await this.query(dbPath, `PRAGMA index_info(${quoteIdentifier(row.name)})`)
      indexes.push({
        name: row.name,
        unique: row.unique,
        origin: row.origin,
        partial: row.partial,
        columns: infoResult.success ? infoResult.rows.map((item) => item.name).filter(Boolean) : [],
      })
    }
    return { success: true, indexes }
  }

  async getTableDDL(dbPath: string, tableName: string): Promise<string> {
    const result = await this.query(
      dbPath,
      `SELECT sql FROM sqlite_master WHERE type='table' AND name=${quoteString(tableName)}`
    )
    if (result.success && result.rows.length > 0) {
      return result.rows[0].sql || ''
    }
    return ''
  }
}

import { useState, useCallback, useEffect, useRef } from 'react'
import {
  Table, Search, RefreshCw, Plus, Copy, Check,
  ChevronLeft, ChevronRight, ChevronDown, ChevronsLeft, ChevronsRight, FileSpreadsheet, Download, Loader2, AlertCircle,
  WifiOff, Server, X, FolderOpen, Filter, FolderTree, Eye, Trash, PlusCircle, Code, HardDrive, Power, Pencil,
  Database,
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { Tooltip } from '../components/Tooltip'
import FileBrowser from '../components/FileBrowser'
import ContextMenu from '../components/ContextMenu'
import EmptyState from '../components/EmptyState'
import NewConnectionDialog from '../components/NewConnectionDialog'
import SqliteSetupDialog from '../components/SqliteSetupDialog'
import { connectSsh } from '../lib/connectSsh'
import { basename } from '../utils/path'
import { LOCAL_CONNECTION_ID } from '../types'
import type { DesignerTab, ConnectionRecord, DatabaseInfo } from '../types'
import type { SqliteEnvStatus, SqliteSetupState } from '../types/sqliteEnv'
import '../styles/connection.css'
import '../styles/database.css'

type SortDirection = 'asc' | 'desc' | null

interface FilterCondition {
  column: string
  operator: 'contains' | 'equals' | 'startsWith' | 'endsWith' | 'greaterThan' | 'lessThan' | 'isNull' | 'isNotNull'
  value: string
}

/** 一个已打开的对象浏览器节点（每条连接记录至多对应一个已打开的库） */
interface DbStop {
  /** 连接记录 id（旧数据回退为 connectionId:path） */
  id: string
  db: DatabaseInfo
  isCurrent: boolean
  /** 左栏「表」「视图」分组是否展开 */
  tablesOpen: boolean
  viewsOpen: boolean
}

/** 一个已打开的表视图 */
interface TableTab {
  id: string
  stopId: string
  tableName: string
  data: { columns: string[]; rows: any[]; totalCount?: number } | null
  loading: boolean
  columnWidths: Record<string, number>
  sortColumn: string | null
  sortDirection: SortDirection
  globalSearch: string
  columnFilters: FilterCondition[]
  page: number
  pageSize: number
  paged: boolean
  error?: string
}

export const PAGE_SIZES = [100, 200, 500, 1000]

function getRowKey(row: any, columns: string[], rowIndex?: number): string {
  const pkCol = columns.find(col => col === 'id' || col === '_id' || col.endsWith('_id')) || columns[0]
  const val = row[pkCol]
  if (val !== undefined && val !== null) return String(val)
  return rowIndex !== undefined ? `__row_${rowIndex}` : JSON.stringify(row)
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function formatValueForSQL(value: any): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return String(value)
  return `'${String(value).replace(/'/g, "''")}'`
}

const operatorLabels: Record<FilterCondition['operator'], string> = {
  contains: '包含',
  equals: '等于',
  startsWith: '开头是',
  endsWith: '结尾是',
  greaterThan: '大于',
  lessThan: '小于',
  isNull: '为空',
  isNotNull: '不为空',
}

export default function DatabasePage({ onNavigateToDesigner }: { onNavigateToDesigner: () => void }) {
  const {
    connectionPool,
    connectionRecords,
    databases,
    currentDatabase,
    selectedTable,
    setCurrentDatabase,
    setActiveConnectionId,
    updateConnectionRecord,
    removeConnectionRecord,
    addDatabase,
    addDesignerTab,
  } = useAppStore()

  const [stops, setStops] = useState<DbStop[]>([])
  const [tabs, setTabs] = useState<TableTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)

  // 左栏宽度：可鼠标拖动改变，双击拖拽条恢复默认
  const DEFAULT_SIDE_WIDTH = 232
  const [sideWidth, setSideWidth] = useState(DEFAULT_SIDE_WIDTH)
  const sideDragRef = useRef<{ startX: number; startWidth: number } | null>(null)

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = sideDragRef.current
      if (!drag) return
      const next = drag.startWidth + (e.clientX - drag.startX)
      setSideWidth(Math.max(180, Math.min(520, next)))
    }
    const onUp = () => {
      if (!sideDragRef.current) return
      sideDragRef.current = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [])

  const startSideDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    sideDragRef.current = { startX: e.clientX, startWidth: sideWidth }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [sideWidth])

  // 行内编辑 / 表结构
  const [newRowData, setNewRowData] = useState<Record<string, any> | null>(null)
  const [editingCell, setEditingCell] = useState<{ rowKey: string; column: string } | null>(null)
  const [tempCellValue, setTempCellValue] = useState<string>('')
  const [tableColumns, setTableColumns] = useState<any[]>([])
  const [saving, setSaving] = useState(false)
  const [copiedCell, setCopiedCell] = useState<string | null>(null)

  // 导出
  const [showExportModal, setShowExportModal] = useState(false)
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv')
  const [exporting, setExporting] = useState(false)

  // 打开数据库弹窗
  const [showOpenDbModal, setShowOpenDbModal] = useState(false)
  const [dbPath, setDbPath] = useState('')
  const [loadingTables, setLoadingTables] = useState(false)
  const [dbPathError, setDbPathError] = useState('')
  const [showFileBrowser, setShowFileBrowser] = useState(false)

  // 添加连接（单个弹窗：左选类型，右填信息）
  const [showAddConnection, setShowAddConnection] = useState(false)
  // 编辑中的记录；非 null 时打开编辑弹窗
  const [editingRecord, setEditingRecord] = useState<ConnectionRecord | null>(null)
  const [connectingRecordId, setConnectingRecordId] = useState<string | null>(null)
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  // 记录右键菜单
  const [recordMenu, setRecordMenu] = useState<{
    isOpen: boolean
    x: number
    y: number
    record: ConnectionRecord | null
  }>({ isOpen: false, x: 0, y: 0, record: null })
  // 「选择数据库」弹窗对应的记录
  const [openDbRecordId, setOpenDbRecordId] = useState<string | null>(null)
  // 选库弹窗打开时点「浏览」：文件浏览器是叠在它上面的第二层弹窗，必须比它更高，
  // 否则 .modal 同 z-index 时按 DOM 顺序覆盖，文件浏览器的遮罩会吃掉所有鼠标事件。
  const FILE_BROWSER_Z = 61
  // 主区「选中数据库」面板内的内联路径输入（未选库的记录被选中时显示）
  const [pendingPath, setPendingPath] = useState('')
  // 主区选库面板自己的加载状态（不复用表格 loading，避免被其他表的加载状态带偏）
  const [pendingOpening, setPendingOpening] = useState(false)

  // 筛选
  const [searchTerm, setSearchTerm] = useState('')
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterColumn, setFilterColumn] = useState('')
  const [filterOperator, setFilterOperator] = useState<FilterCondition['operator']>('contains')
  const [filterValue, setFilterValue] = useState('')

  // 右键菜单
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean
    x: number
    y: number
    tableName: string | null
    type: 'table' | 'tablesHeader' | null
  }>({ isOpen: false, x: 0, y: 0, tableName: null, type: null })
  const [rowContextMenu, setRowContextMenu] = useState<{ isOpen: boolean; x: number; y: number; row: any | null }>({
    isOpen: false,
    x: 0,
    y: 0,
    row: null,
  })

  // 提示
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const flash = (tone: 'ok' | 'error', text: string) => {
    setNotice({ tone, text })
    window.setTimeout(() => setNotice(null), 2400)
  }

  // 远程 SQLite 环境弹窗（自动安装中 / 无权限需手动安装 / 安装失败）
  const [sqliteSetup, setSqliteSetup] = useState<SqliteSetupState | null>(null)
  // 上次连接时 SQLite 环境不可用的连接；再次打开记录时强制重连并复检
  const sqliteBlockedRef = useRef<Set<string>>(new Set())

  const activeStop = stops.find(s => s.isCurrent) ?? null
  const activeTab = tabs.find(t => t.id === activeTabId) ?? null
  const tableData = activeTab?.data ?? null

  const liveForRecord = (record: ConnectionRecord) =>
    connectionPool.connections.find(c => c.kind !== 'local' && c.configId === record.id) ?? null

  const openDbRecord = connectionRecords.find(r => r.id === openDbRecordId) ?? null
  const openDbConnectionId = openDbRecord
    ? openDbRecord.kind === 'local'
      ? LOCAL_CONNECTION_ID
      : liveForRecord(openDbRecord)?.id ?? null
    : null
  const isLocalMode = openDbRecord?.kind === 'local'

  /** 选中了「还没指定库文件」的 SSH 记录：主区改为显示选库面板 */
  const pendingRecord = (() => {
    if (!selectedRecordId) return null
    const record = connectionRecords.find(r => r.id === selectedRecordId)
    if (!record || record.kind !== 'ssh' || record.dbPath) return null
    // 已经打开库、或正弹着选库窗口时不再显示内联面板
    if (stops.some(s => s.id === record.id) || openDbRecordId === record.id) return null
    return record
  })()

  useEffect(() => {
    setPendingPath('')
  }, [selectedRecordId])

  // ------------------------------ 已打开库 → 左栏树节点 ------------------------------

  const dbKey = (db: DatabaseInfo) => db.recordId ?? `${db.connectionId}:${db.path}`

  useEffect(() => {
    setStops(prev => {
      // 只保留仍在 databases 里、且连接仍然活着的库（SSH 断开后不再显示为已打开）
      const next = prev.filter(s =>
        databases.some(db => dbKey(db) === s.id && db.connectionId === s.db.connectionId) &&
        connectionPool.connections.some(c => c.id === s.db.connectionId),
      )
      for (const db of databases) {
        if (!connectionPool.connections.some(c => c.id === db.connectionId)) continue
        const id = dbKey(db)
        const existing = next.find(s => s.id === id)
        if (existing) existing.db = { ...existing.db, ...db }
        else next.push({ id, db, isCurrent: false, tablesOpen: true, viewsOpen: true })
      }
      if (next.length > 0) {
        const wanted = currentDatabase ? next.find(s => s.id === dbKey(currentDatabase)) : undefined
        if (wanted) next.forEach(s => (s.isCurrent = s === wanted))
        else if (!next.some(s => s.isCurrent)) next[next.length - 1].isCurrent = true
      }
      return [...next]
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [databases, connectionPool.connections, currentDatabase])

  // ------------------------------ 数据加载 ------------------------------

  const setTab = (tabId: string, patch: Partial<TableTab>) =>
    setTabs(prev => prev.map(t => (t.id === tabId ? { ...t, ...patch } : t)))

  const loadTableStructure = async (tab: TableTab) => {
    const db = stops.find(s => s.id === tab.stopId)?.db
    if (!db) return
    try {
      const result = await window.electronAPI.sqlite.getTableInfo(db.connectionId, db.path, tab.tableName)
      if (result.success) setTableColumns(result.columns)
    } catch (err) {
      console.error('加载表结构失败:', err)
    }
  }

  const loadTableData = async (tabId: string, override?: { page?: number; pageSize?: number }, explicitTab?: TableTab) => {
    const snapshot = explicitTab ?? tabs.find(t => t.id === tabId)
    if (!snapshot) return
    const db = stops.find(s => s.id === snapshot.stopId)?.db
    if (!db) return

    const page = override?.page ?? snapshot.page
    const pageSize = override?.pageSize ?? snapshot.pageSize

    setTab(tabId, { loading: true, error: undefined })

    // 构造 WHERE（搜索优先使用已知列）
    const where: string[] = []
    const knownCols = snapshot.data?.columns ?? []
    if (snapshot.globalSearch.trim() && knownCols.length > 0) {
      const like = formatValueForSQL(`%${snapshot.globalSearch.trim()}%`)
      where.push(`(${knownCols.map(c => `${quoteIdent(c)} LIKE ${like}`).join(' OR ')})`)
    }
    for (const f of snapshot.columnFilters) {
      const col = quoteIdent(f.column)
      switch (f.operator) {
        case 'contains':
          where.push(`${col} LIKE ${formatValueForSQL(`%${f.value}%`)}`)
          break
        case 'equals':
          where.push(`${col} = ${formatValueForSQL(f.value)}`)
          break
        case 'startsWith':
          where.push(`${col} LIKE ${formatValueForSQL(`${f.value}%`)}`)
          break
        case 'endsWith':
          where.push(`${col} LIKE ${formatValueForSQL(`%${f.value}`)}`)
          break
        case 'greaterThan':
          where.push(`${col} > ${Number.isNaN(Number(f.value)) ? formatValueForSQL(f.value) : String(Number(f.value))}`)
          break
        case 'lessThan':
          where.push(`${col} < ${Number.isNaN(Number(f.value)) ? formatValueForSQL(f.value) : String(Number(f.value))}`)
          break
        case 'isNull':
          where.push(`${col} IS NULL`)
          break
        case 'isNotNull':
          where.push(`${col} IS NOT NULL`)
          break
      }
    }
    const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
    const orderSql = snapshot.sortColumn
      ? ` ORDER BY ${quoteIdent(snapshot.sortColumn)} ${snapshot.sortDirection === 'desc' ? 'DESC' : 'ASC'}`
      : ''
    const offset = (page - 1) * pageSize
    // 分页交给后端 queryPage 包装，同时拿到准确的总行数；回退路径再自行拼接 LIMIT/OFFSET
    const sql = `SELECT * FROM ${quoteIdent(snapshot.tableName)}${whereSql}${orderSql}`
    const fallbackSql = `${sql} LIMIT ${pageSize} OFFSET ${offset}`

    void loadTableStructure(snapshot)

    try {
      if (window.electronAPI.sqlite.queryPage) {
        const res = await window.electronAPI.sqlite.queryPage(
          db.connectionId,
          db.path,
          sql,
          page,
          pageSize,
        )
        if (res.success) {
          setTab(tabId, {
            loading: false,
            data: { columns: res.columns ?? [], rows: res.rows ?? [], totalCount: res.total ?? (res.rows?.length ?? 0) },
            paged: res.paged !== false,
            page,
            pageSize,
          })
        } else {
          setTab(tabId, {
            loading: false,
            data: { columns: [], rows: [], totalCount: 0 },
            paged: false,
            error: res.message,
          })
        }
        return
      }

      // 回退：老接口
      const dataResult = await window.electronAPI.sqlite.query(db.connectionId, db.path, fallbackSql)
      if (dataResult.success) {
        let totalCount = dataResult.rows.length
        try {
          const countResult = await window.electronAPI.sqlite.query(
            db.connectionId,
            db.path,
            `SELECT COUNT(*) as cnt FROM ${quoteIdent(snapshot.tableName)}${whereSql}`,
          )
          if (countResult.success && countResult.rows.length > 0) {
            totalCount = Number(countResult.rows[0].cnt) || dataResult.rows.length
          }
        } catch (e) {
          console.error('获取总行数失败:', e)
        }
        setTab(tabId, {
          loading: false,
          data: { columns: dataResult.columns, rows: dataResult.rows, totalCount },
          paged: true,
          page,
          pageSize,
        })
      } else {
        setTab(tabId, {
          loading: false,
          data: { columns: [], rows: [], totalCount: 0 },
          paged: false,
          error: dataResult.message,
        })
      }
    } catch (error) {
      setTab(tabId, {
        loading: false,
        data: { columns: [], rows: [], totalCount: 0 },
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const openTable = (stopId: string, tableName: string) => {
    // 打开的是另一个库的表：先切库（切库会清空标签页），再新开一个标签
    if (activeStop?.id !== stopId) switchStop(stopId)

    // 已在标签页里：直接切换
    const existing = tabs.find(t => t.stopId === stopId && t.tableName === tableName)
    if (existing) {
      setActiveTabId(existing.id)
      return
    }

    const tab: TableTab = {
      id: `${stopId}:${tableName}:${Date.now()}`,
      stopId,
      tableName,
      data: null,
      loading: true,
      columnWidths: {},
      sortColumn: null,
      sortDirection: null,
      globalSearch: '',
      columnFilters: [],
      page: 1,
      pageSize: 200,
      paged: false,
    }
    setTabs(prev => [...prev, tab])
    setActiveTabId(tab.id)
    // 显式传入刚创建的 tab：定时器回调里的 tabs 是旧闭包，查不到这条新记录
    window.setTimeout(() => loadTableData(tab.id, { page: 1 }, tab), 0)
  }

  /** 关闭一个标签；关闭当前标签时切到相邻标签 */
  const closeTab = (tabId: string) => {
    setTabs(prev => {
      const idx = prev.findIndex(t => t.id === tabId)
      if (idx < 0) return prev
      const next = prev.filter(t => t.id !== tabId)
      if (activeTabId === tabId) {
        const neighbor = next[idx] ?? next[idx - 1] ?? null
        setActiveTabId(neighbor?.id ?? null)
      }
      return next
    })
    // 关掉的是正在编辑的标签时，清掉行编辑状态
    if (activeTabId === tabId) {
      setNewRowData(null)
      setEditingCell(null)
    }
  }

  /** 左栏分组折叠 */
  const toggleGroup = (stopId: string, group: 'tables' | 'views') => {
    setStops(prev =>
      prev.map(s => {
        if (s.id !== stopId) return s
        return group === 'tables' ? { ...s, tablesOpen: !s.tablesOpen } : { ...s, viewsOpen: !s.viewsOpen }
      }),
    )
  }

  /** 切换当前库：清空该库此前打开的标签页 */
  const switchStop = (stopId: string) => {
    const db = stops.find(s => s.id === stopId)?.db
    if (!db) return
    setTabs([])
    setActiveTabId(null)
    setNewRowData(null)
    setEditingCell(null)
    setActiveConnectionId(db.connectionId)
    setCurrentDatabase({ ...db, tables: db.tables.map(t => ({ ...t, columns: [], indexes: [] })) })
  }

  const selectStop = (stopId: string) => {
    if (activeStop?.id === stopId) return
    switchStop(stopId)
  }

  /** 关闭记录已打开的库：清标签 → 移除数据库 → 断开 SSH / 关闭本地文件 */
  const closeStop = async (stopId: string) => {
    const stop = stops.find(s => s.id === stopId)
    if (!stop) return
    setTabs(prev => prev.filter(t => t.stopId !== stopId))
    if (activeTab?.stopId === stopId) setActiveTabId(null)
    if (stop.isCurrent) {
      setCurrentDatabase(null)
      setNewRowData(null)
      setEditingCell(null)
    }
    useAppStore.getState().removeDatabase(stop.db.connectionId, stop.db.path)
    if (stop.db.connectionId === LOCAL_CONNECTION_ID) {
      try {
        await window.electronAPI.sqlite.closeLocal(stop.db.path)
      } catch (err) {
        console.error('关闭本地数据库失败:', err)
      }
      return
    }
    await useAppStore.getState().removeFromPool(stop.db.connectionId)
  }

  // ------------------------------ 数据库打开 / 刷新 / 删除表 ------------------------------

  const refreshDatabase = async () => {
    for (const stop of stops) {
      try {
        const result = await window.electronAPI.sqlite.getTables(stop.db.connectionId, stop.db.path)
        if (result.success) {
          addDatabase({
            ...stop.db,
            tables: result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
            views: result.views ?? [],
          })
        }
      } catch (err) {
        console.error('刷新数据库失败:', err)
      }
    }
  }

  const openDbModalFor = (record: ConnectionRecord) => {
    setOpenDbRecordId(record.id)
    setDbPath(record.dbPath ?? '')
    setDbPathError('')
    setShowOpenDbModal(true)
  }

  /** 在指定连接上打开一个库，并写回记录 */
  const loadRecordDatabase = async (
    record: ConnectionRecord,
    connectionId: string,
    path: string,
  ): Promise<boolean> => {
    setLoadingTables(true)
    setDbPathError('')
    try {
      const result = await window.electronAPI.sqlite.getTables(connectionId, path)
      if (!result.success) {
        setDbPathError(result.message || '无法访问该数据库')
        return false
      }
      addDatabase({
        path,
        name: record.name || basename(path),
        tables: result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
        views: result.views ?? [],
        connectionId,
        recordId: record.id,
      })
      if (record.kind === 'ssh' && record.dbPath !== path) {
        updateConnectionRecord(record.id, { dbPath: path })
      }
      // 打开的是另一个库：按「切换数据库清空标签页」处理
      if (activeStop?.id !== record.id) {
        setTabs([])
        setActiveTabId(null)
        setNewRowData(null)
        setEditingCell(null)
      }
      setActiveConnectionId(connectionId)
      setSelectedRecordId(record.id)
      return true
    } catch (error) {
      setDbPathError(error instanceof Error ? error.message : '加载数据库失败，请检查 SSH 连接')
      return false
    } finally {
      setLoadingTables(false)
    }
  }

  const loadDatabase = async () => {
    if (!openDbRecord) {
      setDbPathError('连接记录不存在，请重新添加')
      return
    }
    if (!openDbConnectionId) {
      setDbPathError('SSH 连接已断开，请重新双击连接')
      return
    }
    if (!dbPath.trim()) {
      setDbPathError('请输入数据库路径')
      return
    }
    const ok = await loadRecordDatabase(openDbRecord, openDbConnectionId, dbPath.trim())
    if (ok) {
      setShowOpenDbModal(false)
      setOpenDbRecordId(null)
      setDbPath('')
    }
  }

  // ------------------------------ 添加连接 ------------------------------

  /**
   * 远程 sqlite3 不满足要求时自动安装（仅 root / 免密 sudo）。
   * 无权限时弹窗给出手动命令；安装失败时弹窗展示日志。
   * 返回 true 表示环境已可用，可以继续打开数据库。
   */
  const ensureSqliteReady = async (
    connectionId: string,
    recordName: string,
    status: SqliteEnvStatus
  ): Promise<boolean> => {
    if (status.versionOk) return true

    if (!status.canInstall) {
      setSqliteSetup({ phase: 'manual', recordName, status })
      return false
    }

    setSqliteSetup({ phase: 'installing', recordName, status })
    try {
      const result = await window.electronAPI.ssh.installSqlite(connectionId)
      if (result.success) {
        setSqliteSetup(null)
        const version = result.status.version ? ` ${result.status.version}` : ''
        flash('ok', `已安装 SQLite${version}，正在打开数据库`)
        return true
      }
      setSqliteSetup({
        phase: 'failed',
        recordName,
        status: result.status,
        message: result.message,
        log: result.log,
      })
      return false
    } catch (error) {
      setSqliteSetup({
        phase: 'failed',
        recordName,
        status,
        message: error instanceof Error ? error.message : '自动安装失败',
      })
      return false
    }
  }

  /** 打开本地 SQLite 文件并切换过去 */
  const ensureRecordConnection = async (record: ConnectionRecord): Promise<string | null> => {
    if (record.kind === 'local') return LOCAL_CONNECTION_ID
    const live = liveForRecord(record)
    // 上次环境不可用：不复用旧会话，重新连接并复检（连接池里已有则原地覆盖）
    if (live && !sqliteBlockedRef.current.has(live.id)) return live.id
    if (!record.ssh) {
      flash('error', '连接信息不完整，请删除后重新添加')
      return null
    }
    setConnectingRecordId(record.id)
    const outcome = await connectSsh({ ...record.ssh, id: record.id })
    setConnectingRecordId(null)
    if (!outcome.success) {
      flash('error', outcome.message)
      return null
    }
    const connectionId = outcome.connectionId || record.id
    // 远程查询依赖 sqlite3 -json（≥ 3.33.0）：缺失或版本过低时先自动安装
    if (outcome.sqlite && !outcome.sqlite.versionOk) {
      const ready = await ensureSqliteReady(connectionId, record.name, outcome.sqlite)
      if (!ready) {
        sqliteBlockedRef.current.add(connectionId)
        return null
      }
    }
    sqliteBlockedRef.current.delete(connectionId)
    return connectionId
  }

  /** 双击记录：本地直接打开；远程先连接，没配库路径则弹出选库 */
  const openRecord = async (record: ConnectionRecord) => {
    setSelectedRecordId(record.id)
    const connectionId = await ensureRecordConnection(record)
    if (!connectionId) return

    if (record.kind === 'local') {
      if (!record.path) {
        flash('error', '记录缺少文件路径')
        return
      }
      await loadRecordDatabase(record, connectionId, record.path)
      return
    }

    if (!record.dbPath) {
      openDbModalFor(record)
      return
    }
    await loadRecordDatabase(record, connectionId, record.dbPath)
  }

  const handleRecordClick = (record: ConnectionRecord) => {
    setSelectedRecordId(record.id)
    const stop = stops.find(s => s.id === record.id)
    if (stop) selectStop(stop.id)
  }

  const handleDeleteRecord = async (record: ConnectionRecord) => {
    const opened = stops.some(s => s.id === record.id)
    const live = record.kind === 'ssh' ? liveForRecord(record) : null
    const message = opened
      ? `连接「${record.name}」正在使用，删除将先关闭连接。确定删除吗？`
      : `确定删除连接「${record.name}」吗？`
    if (!window.confirm(message)) return
    if (opened) {
      await closeStop(record.id)
    } else if (live) {
      // 已连接但库没打开（例如选库失败）时也要断开，避免连接池残留
      await useAppStore.getState().removeFromPool(live.id)
    }
    removeConnectionRecord(record.id)
    if (selectedRecordId === record.id) setSelectedRecordId(null)
    if (openDbRecordId === record.id) setOpenDbRecordId(null)
    flash('ok', `已删除连接「${record.name}」`)
  }

  const handleEditRecord = (record: ConnectionRecord) => {
    // 用 databases + 连接池判断“正在使用”，不依赖 stops 的派生 id
    // （可视化建表刷新库信息时可能丢失 recordId，导致 stops id 对不上记录）
    const opened = databases.some(db => {
      if (!connectionPool.connections.some(c => c.id === db.connectionId)) return false
      if (record.kind === 'local') {
        return db.connectionId === LOCAL_CONNECTION_ID &&
          (db.recordId === record.id || db.path === record.path)
      }
      return db.recordId === record.id || db.connectionId === record.id
    })
    const live = record.kind === 'ssh' ? liveForRecord(record) : null
    const connecting = connectingRecordId === record.id
    if (opened || live || connecting) {
      flash('error', `连接「${record.name}」正在使用，请先关闭连接后再编辑`)
      return
    }
    setEditingRecord(record)
  }

  const handleRecordContextMenu = (event: React.MouseEvent, record: ConnectionRecord) => {
    event.preventDefault()
    setRecordMenu({ isOpen: true, x: event.clientX, y: event.clientY, record })
  }

  const handleBrowse = async () => {
    if (isLocalMode) {
      const result = await window.electronAPI.file.openSqliteFile()
      if (result.success && result.paths.length > 0) {
        setDbPath(result.paths[0])
        setDbPathError('')
      }
      return
    }
    setShowFileBrowser(true)
  }

  // ------------------------------ 主区「选中数据库」面板 ------------------------------

  /** 在选库面板里连接并加载记录指定的库；成功后会写回记录的 dbPath */
  const openPendingPath = async (record: ConnectionRecord) => {
    if (pendingOpening) return
    const path = pendingPath.trim()
    if (!path) {
      flash('error', '请选择数据库文件')
      return
    }
    setPendingOpening(true)
    try {
      const connectionId = await ensureRecordConnection(record)
      if (!connectionId) return
      const ok = await loadRecordDatabase(record, connectionId, path)
      if (ok) {
        setSelectedRecordId(record.id)
        setPendingPath('')
        flash('ok', `已打开「${basename(path)}」`)
      } else {
        flash('error', '无法打开该数据库，请检查路径')
      }
    } finally {
      setPendingOpening(false)
    }
  }

  /** 浏览并选择库文件：连上服务器后走选库弹窗（弹窗内自带「浏览」） */
  const browsePending = async (record: ConnectionRecord) => {
    const connectionId = await ensureRecordConnection(record)
    if (!connectionId) return
    openDbModalFor(record)
  }

  const handleTableContextMenu = (e: React.MouseEvent, tableName: string) => {
    e.preventDefault()
    setContextMenu({ isOpen: true, x: e.clientX, y: e.clientY, tableName, type: 'table' })
  }

  const handleTablesHeaderContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    setContextMenu({ isOpen: true, x: e.clientX, y: e.clientY, tableName: null, type: 'tablesHeader' })
  }

  const handleViewTableStructure = (tableName: string) => {
    addDesignerTab({ id: `view_${tableName}_${Date.now()}`, mode: 'view', tableName, title: tableName } as DesignerTab)
    onNavigateToDesigner()
  }

  const handleNewTable = () => {
    addDesignerTab({ id: `create_${Date.now()}`, mode: 'create', title: '新建表' } as DesignerTab)
    onNavigateToDesigner()
  }

  const handleDropTable = async (tableName: string) => {
    if (!activeStop) return
    if (!confirm(`确定要删除表 "${tableName}" 吗？\n\n此操作不可撤销，表中的所有数据将被永久删除！`)) return
    try {
      const result = await window.electronAPI.sqlite.execute(
        activeStop.db.connectionId,
        activeStop.db.path,
        `DROP TABLE "${tableName}"`,
      )
      if (result.success) {
        flash('ok', `表 "${tableName}" 已删除`)
        const closed = tabs.find(t => t.stopId === activeStop.id && t.tableName === tableName)
        if (closed) closeTab(closed.id)
        await refreshDatabase()
      } else {
        flash('error', '删除表失败: ' + result.message)
      }
    } catch (error) {
      flash('error', '删除表失败: ' + (error instanceof Error ? error.message : '未知错误'))
    }
  }

  const handleRowContextMenu = (e: React.MouseEvent, row: any) => {
    e.preventDefault()
    setRowContextMenu({ isOpen: true, x: e.clientX, y: e.clientY, row })
  }

  const copyRowAsSqlInsert = (row: any) => {
    if (!activeTab) return
    const columns = Object.keys(row).filter(col => row[col] !== undefined)
    const values = columns.map(col => formatValueForSQL(row[col]))
    const sql = `INSERT INTO "${activeTab.tableName}" ("${columns.join('", "')}") VALUES (${values.join(', ')});`
    navigator.clipboard.writeText(sql).then(() => flash('ok', '已复制 INSERT 语句')).catch(() => flash('error', '复制失败'))
    setRowContextMenu(prev => ({ ...prev, isOpen: false }))
  }

  // ------------------------------ 行编辑 ------------------------------

  const isAutoIncrementColumn = (columnName: string): boolean => {
    if (!tableColumns || tableColumns.length === 0) return false
    const colInfo = tableColumns.find((c: any) => c.name === columnName)
    if (!colInfo) return false
    return colInfo.pk === 1 && colInfo.type?.toUpperCase() === 'INTEGER'
  }

  const openAddRow = () => {
    if (!tableData || !activeTab) return
    const emptyRow: Record<string, any> = {}
    tableData.columns.forEach(col => (emptyRow[col] = null))
    setNewRowData(emptyRow)
  }

  const cancelAddRow = () => {
    setNewRowData(null)
    setEditingCell(null)
    setTempCellValue('')
  }

  const submitAddRow = async () => {
    if (!activeStop || !activeTab || !newRowData || saving) return
    setSaving(true)
    try {
      const entries = Object.entries(newRowData).filter(
        ([col, val]) => !isAutoIncrementColumn(col) && val !== null && val !== undefined && String(val).trim() !== '',
      )
      const columns = entries.map(([col]) => col)
      const values = entries.map(([, val]) => formatValueForSQL(val)).join(', ')
      const sql =
        columns.length === 0
          ? `INSERT INTO "${activeTab.tableName}" DEFAULT VALUES`
          : `INSERT INTO "${activeTab.tableName}" ("${columns.join('", "')}") VALUES (${values})`
      const result = await window.electronAPI.sqlite.execute(activeStop.db.connectionId, activeStop.db.path, sql)
      if (result.success) {
        await loadTableData(activeTab.id)
        setNewRowData(null)
        setEditingCell(null)
        flash('ok', '新增成功')
      } else {
        flash('error', `新增失败: ${result.message}`)
      }
    } catch (error) {
      flash('error', `新增失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setSaving(false)
    }
  }

  const startCellEdit = (rowKey: string, column: string, currentValue: any) => {
    if (isAutoIncrementColumn(column)) return
    setEditingCell({ rowKey, column })
    setTempCellValue(currentValue === null ? '' : String(currentValue))
  }

  const saveCellEdit = async () => {
    if (!editingCell || !activeStop || !activeTab || !tableData) return
    const { rowKey, column } = editingCell

    if (newRowData && rowKey === '__new__') {
      setNewRowData(prev => (prev ? { ...prev, [column]: tempCellValue } : null))
      setEditingCell(null)
      return
    }

    const rowIndex = tableData.rows.findIndex((r, i) => getRowKey(r, tableData.columns, i) === rowKey)
    const row = rowIndex >= 0 ? tableData.rows[rowIndex] : null
    if (!row) {
      setEditingCell(null)
      return
    }

    const originalValue = row[column]
    const newValue = tempCellValue === '' ? null : tempCellValue
    if ((originalValue === null && newValue === null) || String(originalValue) === String(newValue)) {
      setEditingCell(null)
      return
    }

    try {
      const primaryKeyCol =
        tableData.columns.find(col => col === 'id' || col === `${activeTab.tableName}_id` || col.endsWith('_id')) ||
        tableData.columns[0]
      if (!primaryKeyCol) {
        flash('error', '无法确定主键列')
        setEditingCell(null)
        return
      }
      const sql = `UPDATE "${activeTab.tableName}" SET "${column}" = ${formatValueForSQL(newValue)} WHERE "${primaryKeyCol}" = ${formatValueForSQL(row[primaryKeyCol])}`
      const result = await window.electronAPI.sqlite.execute(activeStop.db.connectionId, activeStop.db.path, sql)
      if (result.success) await loadTableData(activeTab.id)
      else flash('error', `更新失败: ${result.message}`)
    } catch (error) {
      flash('error', `更新失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setEditingCell(null)
    }
  }

  const handleCellKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      saveCellEdit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setEditingCell(null)
    }
  }

  // ------------------------------ 列宽拖动 ------------------------------

  const [resizing, setResizing] = useState<{ column: string; startX: number; startWidth: number } | null>(null)

  const handleResizeStart = useCallback(
    (e: React.MouseEvent, column: string) => {
      e.preventDefault()
      e.stopPropagation()
      if (!activeTab) return
      setResizing({ column, startX: e.clientX, startWidth: activeTab.columnWidths[column] || 160 })
    },
    [activeTab],
  )

  const handleResizeMove = useCallback(
    (e: MouseEvent) => {
      if (!resizing) return
      const newWidth = Math.max(60, resizing.startWidth + (e.clientX - resizing.startX))
      setTabs(prev =>
        prev.map(t =>
          t.id === activeTabId ? { ...t, columnWidths: { ...t.columnWidths, [resizing.column]: newWidth } } : t,
        ),
      )
    },
    [resizing, activeTabId],
  )

  const handleResizeEnd = useCallback(() => setResizing(null), [])

  useEffect(() => {
    if (!resizing) return
    document.addEventListener('mousemove', handleResizeMove)
    document.addEventListener('mouseup', handleResizeEnd)
    return () => {
      document.removeEventListener('mousemove', handleResizeMove)
      document.removeEventListener('mouseup', handleResizeEnd)
    }
  }, [resizing, handleResizeMove, handleResizeEnd])

  

  const copyCell = (value: any, cellKey: string) => {
    navigator.clipboard.writeText(value === null ? 'NULL' : String(value))
    setCopiedCell(cellKey)
    window.setTimeout(() => setCopiedCell(null), 1200)
  }

  // ------------------------------ 搜索 / 筛选 / 排序 / 分页 ------------------------------

  const updateActiveTab = (patch: Partial<TableTab>) => {
    if (!activeTabId) return
    setTabs(prev => prev.map(t => (t.id === activeTabId ? { ...t, ...patch } : t)))
  }

  const handleGlobalSearch = (value: string) => {
    setSearchTerm(value)
    updateActiveTab({ globalSearch: value, page: 1 })
  }

  const addColumnFilter = () => {
    if (!activeTab || !filterColumn) return
    if (filterOperator !== 'isNull' && filterOperator !== 'isNotNull' && !filterValue.trim()) return
    updateActiveTab({
      columnFilters: [...activeTab.columnFilters, { column: filterColumn, operator: filterOperator, value: filterValue }],
      page: 1,
    })
    setFilterValue('')
    setFilterOpen(false)
  }

  const removeColumnFilter = (index: number) => {
    if (!activeTab) return
    updateActiveTab({ columnFilters: activeTab.columnFilters.filter((_, i) => i !== index), page: 1 })
  }

  const clearAllFilters = () => {
    setSearchTerm('')
    updateActiveTab({ globalSearch: '', columnFilters: [], page: 1 })
  }

  /** 服务端过滤/排序/翻页 → 变化即重新查询 */
  const lastQueryKey = useRef<string>('')
  useEffect(() => {
    if (!activeTab) return
    const key = JSON.stringify({
      id: activeTab.id,
      g: activeTab.globalSearch,
      f: activeTab.columnFilters,
      s: [activeTab.sortColumn, activeTab.sortDirection],
      p: activeTab.page,
      ps: activeTab.pageSize,
    })
    if (lastQueryKey.current === key || activeTab.loading) return
    lastQueryKey.current = key
    // 首次查询由 openTable 触发，这里只处理后续变化
    if (activeTab.data === null && activeTab.page === 1 && !activeTab.globalSearch && activeTab.columnFilters.length === 0) return
    void loadTableData(activeTab.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.globalSearch, activeTab?.columnFilters, activeTab?.sortColumn, activeTab?.sortDirection, activeTab?.page, activeTab?.pageSize, activeTab?.id])

  const handleSort = (column: string) => {
    if (!activeTab) return
    let next: SortDirection
    if (activeTab.sortColumn === column) {
      next = activeTab.sortDirection === 'asc' ? 'desc' : activeTab.sortDirection === 'desc' ? null : 'asc'
    } else next = 'asc'
    updateActiveTab({ sortColumn: next ? column : null, sortDirection: next, page: 1 })
  }

  const totalRows = tableData?.totalCount ?? tableData?.rows.length ?? 0
  const totalPages = Math.max(1, Math.ceil(totalRows / (activeTab?.pageSize || 200)))
  const currentPage = activeTab?.page ?? 1
  const gotoPage = (p: number) => {
    if (!activeTab) return
    const target = Math.min(Math.max(1, p), totalPages)
    if (target !== currentPage) updateActiveTab({ page: target })
  }

  

  // ------------------------------ 导出 ------------------------------

  const handleExport = () => {
    if (!tableData || tableData.rows.length === 0) {
      flash('error', '没有可导出的数据')
      return
    }
    setShowExportModal(true)
  }

  const executeExport = () => {
    if (!tableData || !activeTab) return
    setExporting(true)
    try {
      const rows = tableData.rows
      let content: string
      let filename: string
      let mimeType: string
      if (exportFormat === 'csv') {
        const headers = tableData.columns.join(',')
        const csvRows = rows.map(row =>
          tableData.columns
            .map(col => {
              const val = row[col]
              if (val === null || val === undefined) return ''
              const str = String(val)
              return str.includes(',') || str.includes('"') || str.includes('\n') ? `"${str.replace(/"/g, '""')}"` : str
            })
            .join(','),
        )
        content = [headers, ...csvRows].join('\n')
        filename = `${activeTab.tableName || 'export'}_${Date.now()}.csv`
        mimeType = 'text/csv'
      } else {
        content = JSON.stringify(rows, null, 2)
        filename = `${activeTab.tableName || 'export'}_${Date.now()}.json`
        mimeType = 'application/json'
      }
      const blob = new Blob([content], { type: mimeType })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      setShowExportModal(false)
      flash('ok', `已导出 ${rows.length} 行`)
    } catch (error) {
      flash('error', `导出失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setExporting(false)
    }
  }

  // 从连接页跳转过来时自动打开表
  const consumedTable = useRef<string>('')
  useEffect(() => {
    if (!selectedTable || !currentDatabase || !activeStop) return
    const key = `${activeStop.id}:${selectedTable}`
    if (consumedTable.current === key) return
    consumedTable.current = key
    if (!tabs.some(t => t.stopId === activeStop.id && t.tableName === selectedTable)) {
      openTable(activeStop.id, selectedTable)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTable, currentDatabase?.path, activeStop?.id])

  // ------------------------------ 渲染 ------------------------------

  return (
    <div className="db-shell">
      <aside className="db-side" style={{ width: sideWidth }}>
        <div className="db-side__head">
          <span className="db-side__title">对象浏览器</span>
          <Tooltip content="刷新表结构">
            <button className="icon-btn" onClick={refreshDatabase} disabled={loadingTables || stops.length === 0}>
              <RefreshCw size={13} className={loadingTables ? 'spin' : ''} />
            </button>
          </Tooltip>
        </div>

        <div className="db-side__body">
          {/* 连接记录：一条记录 = 一个库，双击打开 */}
          <div className="src-group" data-testid="conn-group">
            <div className="src-group__head">
              <span className="src-group__label">连接</span>
              <span className="src-group__count mono">{connectionRecords.length}</span>
              <div style={{ flex: 1 }} />
              <Tooltip content="添加连接">
                <button
                  className="icon-btn icon-btn--xs"
                  onClick={() => setShowAddConnection(true)}
                  data-testid="add-connection-btn"
                >
                  <Plus size={12} />
                </button>
              </Tooltip>
            </div>

            {connectionRecords.map(record => {
              const live = record.kind === 'ssh' ? liveForRecord(record) : null
              const opened = stops.some(s => s.id === record.id)
              const selected = selectedRecordId === record.id || (
                currentDatabase ? dbKey(currentDatabase) === record.id : false
              ) || (record.kind === 'local' && currentDatabase?.path === record.path)
              const busy = connectingRecordId === record.id
              const stop = stops.find(s => s.id === record.id)
              return (
                <div key={record.id} className="conn-record">
                  <div className="conn-record__row">
                    <button
                      className="src src--conn"
                      data-selected={selected}
                      data-opened={opened}
                      data-testid={`conn-record-${record.id}`}
                      onClick={() => handleRecordClick(record)}
                      onDoubleClick={() => void openRecord(record)}
                      onContextMenu={e => handleRecordContextMenu(e, record)}
                      disabled={busy}
                      title={
                        record.kind === 'local'
                          ? record.path || record.name
                          : `${record.ssh?.username ?? ''}@${record.ssh?.host ?? ''}:${record.ssh?.port ?? 22}${record.dbPath ? ` · ${record.dbPath}` : ''}`
                      }
                    >
                      {busy ? (
                        <Loader2 size={12} className="spin" />
                      ) : record.kind === 'local' ? (
                        <HardDrive size={13} className="src__icon" />
                      ) : (
                        <Server size={13} className="src__icon" />
                      )}
                      <span className="src__name">{record.name}</span>
                      {opened && <span className="dot dot--live" />}
                      {!opened && live && <span className="dot" title="已连接" />}
                    </button>
                    <span
                      className="conn-record__del"
                      role="button"
                      title="删除连接"
                      data-testid={`delete-record-${record.id}`}
                      onClick={e => {
                        e.stopPropagation()
                        void handleDeleteRecord(record)
                      }}
                    >
                      <X size={12} />
                    </span>
                  </div>

                  {stop && (
                    <div className="db-tables">
                      <button
                        className="db-tables__head"
                        onClick={() => toggleGroup(stop.id, 'tables')}
                        onContextMenu={handleTablesHeaderContextMenu}
                        data-testid={`group-tables-${stop.id}`}
                      >
                        {stop.tablesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <Table size={12} />
                        <span>表</span>
                        <span className="mono">{stop.db.tables.length}</span>
                        <span className="db-tables__add">
                          <PlusCircle
                            size={12}
                            onClick={e => {
                              e.stopPropagation()
                              handleNewTable()
                            }}
                          />
                        </span>
                      </button>
                      {stop.tablesOpen && (
                        <>
                          {stop.db.tables.length === 0 && <div className="db-tables__empty">没有表</div>}
                          {stop.db.tables.map(table => {
                            return (
                              <button
                                key={table.name}
                                className="db-table"
                                onClick={() => {
                                  setSelectedRecordId(record.id)
                                  openTable(stop.id, table.name)
                                }}
                                onContextMenu={e => handleTableContextMenu(e, table.name)}
                                title={table.name}
                                data-testid={`table-${table.name}`}
                              >
                                <FileSpreadsheet size={12} />
                                <span className="db-table__name">{table.name}</span>
                                {table.rowCount !== undefined && (
                                  <span className="db-table__count mono">{table.rowCount}</span>
                                )}
                              </button>
                            )
                          })}
                        </>
                      )}

                      {stop.db.views && stop.db.views.length > 0 && (
                        <>
                          <button
                            className="db-tables__head"
                            onClick={() => toggleGroup(stop.id, 'views')}
                            data-testid={`group-views-${stop.id}`}
                          >
                            {stop.viewsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <Eye size={12} />
                            <span>视图</span>
                            <span className="mono">{stop.db.views.length}</span>
                          </button>
                          {stop.viewsOpen &&
                            stop.db.views.map(view => {
                              return (
                                <button
                                  key={`view:${view}`}
                                  className="db-table"
                                  onClick={() => {
                                    setSelectedRecordId(record.id)
                                    openTable(stop.id, view)
                                  }}
                                  title={view}
                                  data-testid={`view-${view}`}
                                >
                                  <Eye size={12} />
                                  <span className="db-table__name">{view}</span>
                                </button>
                              )
                            })}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}

            {connectionRecords.length === 0 && (
              <div className="src-empty">还没有连接，点右上角 + 添加</div>
            )}
          </div>
        </div>
      </aside>

      <div
        className="db-splitter"
        role="separator"
        aria-orientation="vertical"
        title="拖动调整宽度，双击恢复默认"
        data-testid="db-splitter"
        onMouseDown={startSideDrag}
        onDoubleClick={() => setSideWidth(DEFAULT_SIDE_WIDTH)}
      />

      <main className="db-main">
        {activeStop ? (
          <>
            <div className="db-tabs" data-testid="table-tabs">
              {tabs.length === 0 && <span className="db-tabs__hint">从左栏选择一张表或视图</span>}
              {tabs.map(tab => (
                <div
                  key={tab.id}
                  className={`db-tab ${tab.id === activeTabId ? 'is-active' : ''}`}
                  onClick={() => setActiveTabId(tab.id)}
                  onAuxClick={e => {
                    if (e.button === 1) closeTab(tab.id)
                  }}
                  title={tab.tableName}
                  data-testid={`tab-${tab.tableName}`}
                >
                  <FileSpreadsheet size={12} />
                  <span className="db-tab__name">{tab.tableName}</span>
                  <span
                    className="db-tab__close"
                    role="button"
                    title="关闭"
                    data-testid={`tab-close-${tab.tableName}`}
                    onClick={e => {
                      e.stopPropagation()
                      closeTab(tab.id)
                    }}
                  >
                    <X size={11} />
                  </span>
                </div>
              ))}
            </div>

            <div className="db-cards">
              {!activeTab && (
                <div className="db-empty-state db-empty-state--fill">
                  <Table size={26} className="db-empty-state__icon" />
                  <p className="db-empty-state__hint">从左栏选择一张表或视图查看数据</p>
                </div>
              )}

              {tabs
                .filter(t => t.id === activeTabId)
                .map(tab => {
                    const isActive = tab.id === activeTabId
                    return (
                      <div key={tab.id} className={`db-card db-card--data ${isActive ? 'is-active' : ''}`}>
                        <div className="db-card__head">
                          <FileSpreadsheet size={13} />
                          <span className="mono">{tab.tableName}</span>
                          <span className="db-meta">
                            {tab.data ? `${(tab.data.totalCount ?? tab.data.rows.length).toLocaleString()} 行` : ''}
                            {tab.error ? ` · ${tab.error}` : ''}
                          </span>
                          <div className="db-card__grow" />
                          <button
                            className="icon-btn"
                            onClick={() => {
                              setActiveTabId(tab.id)
                              openAddRow()
                            }}
                            title="新增行"
                          >
                            <Plus size={13} />
                          </button>
                          <button
                            className="icon-btn"
                            onClick={() => {
                              setActiveTabId(tab.id)
                              handleExport()
                            }}
                            title="导出"
                          >
                            <Download size={13} />
                          </button>
                          <button
                            className="icon-btn"
                            onClick={() => {
                              setActiveTabId(tab.id)
                              handleViewTableStructure(tab.tableName)
                            }}
                            title="查看结构"
                          >
                            <Eye size={13} />
                          </button>
                          <button className="icon-btn" onClick={() => closeTab(tab.id)} title="关闭">
                            <X size={13} />
                          </button>
                        </div>

                        <div className="db-card__grid" onClick={() => !isActive && setActiveTabId(tab.id)}>
                          {tab.loading ? (
                            <div className="db-empty-state">
                              <Loader2 size={20} className="spin" />
                            </div>
                          ) : tab.data && tab.data.columns.length > 0 ? (
                            <table className="db-grid">
                              <thead>
                                <tr>
                                  {tab.data.columns.map(col => (
                                    <th key={col}>
                                      <div className="db-grid__th" onClick={() => handleSort(col)}>
                                        <span className="db-grid__th-name">{col}</span>
                                        {tab.sortColumn === col && (
                                          <span className="db-grid__th-sort">{tab.sortDirection === 'asc' ? '↑' : '↓'}</span>
                                        )}
                                        <div className="db-grid__resize" onMouseDown={e => handleResizeStart(e, col)} />
                                      </div>
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {newRowData && isActive && (
                                  <tr className="db-grid__row db-grid__row--new">
                                    {tab.data.columns.map(col => (
                                      <td key={col} className="mono">
                                        {isAutoIncrementColumn(col) ? (
                                          <span className="db-cell--auto">自动</span>
                                        ) : editingCell?.rowKey === '__new__' && editingCell.column === col ? (
                                          <input
                                            autoFocus
                                            className="db-cell-edit"
                                            value={tempCellValue}
                                            onChange={e => setTempCellValue(e.target.value)}
                                            onBlur={saveCellEdit}
                                            onKeyDown={handleCellKeyDown}
                                          />
                                        ) : (
                                          <span className="db-cell" onClick={() => startCellEdit('__new__', col, newRowData[col])}>
                                            {newRowData[col] === null ? <em className="db-null">NULL</em> : String(newRowData[col])}
                                          </span>
                                        )}
                                      </td>
                                    ))}
                                  </tr>
                                )}
                                {tab.data.rows.map((row, rowIdx) => {
                                  const rowKey = getRowKey(row, tab.data!.columns, rowIdx)
                                  return (
                                    <tr
                                      key={rowKey + rowIdx}
                                      className="db-grid__row"
                                      onContextMenu={e => {
                                        setActiveTabId(tab.id)
                                        handleRowContextMenu(e, row)
                                      }}
                                    >
                                      {tab.data!.columns.map(col => {
                                        const cellValue = row[col]
                                        const cellKey = `${rowKey}:${col}`
                                        const isEditing = isActive && editingCell?.rowKey === rowKey && editingCell.column === col
                                        return (
                                          <td
                                            key={col}
                                            className="mono"
                                            onDoubleClick={() => {
                                              setActiveTabId(tab.id)
                                              startCellEdit(rowKey, col, cellValue)
                                            }}
                                            title={cellValue === null ? 'NULL' : String(cellValue)}
                                          >
                                            {isEditing ? (
                                              <input
                                                autoFocus
                                                className="db-cell-edit"
                                                value={tempCellValue}
                                                onChange={e => setTempCellValue(e.target.value)}
                                                onBlur={saveCellEdit}
                                                onKeyDown={handleCellKeyDown}
                                              />
                                            ) : cellValue === null ? (
                                              <em className="db-null">NULL</em>
                                            ) : (
                                              <span className="db-cell">{String(cellValue)}</span>
                                            )}
                                            <button
                                              className="db-cell__copy"
                                              onClick={e => {
                                                e.stopPropagation()
                                                copyCell(cellValue, cellKey)
                                              }}
                                            >
                                              {copiedCell === cellKey ? <Check size={11} /> : <Copy size={11} />}
                                            </button>
                                          </td>
                                        )
                                      })}
                                    </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          ) : (
                            <div className="db-empty-state">
                              <Table size={26} className="db-empty-state__icon" />
                              <p className="db-empty-state__hint">这张表没有数据</p>
                            </div>
                          )}
                        </div>

                        <div className="db-card__foot">
                          <span className="db-status__dim mono">
                            {tab.paged ? `服务端分页 · ${tab.pageSize} 行/页` : '本地加载'}
                          </span>
                          <div className="db-card__grow" />
                          {isActive && newRowData ? (
                            <>
                              <button className="pager__btn" onClick={cancelAddRow} title="取消">
                                <X size={13} />
                              </button>
                              <button
                                className="pager__btn"
                                onClick={() => void submitAddRow()}
                                disabled={saving}
                                title="保存新行"
                              >
                                {saving ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                              </button>
                            </>
                          ) : (
                            <button
                              className="pager__btn"
                              onClick={() => {
                                setActiveTabId(tab.id)
                                openAddRow()
                              }}
                              title="新增行"
                            >
                              <Plus size={13} />
                            </button>
                          )}
                          {tab.paged && (
                            <>
                              <button className="pager__btn" onClick={() => gotoPage(1)} disabled={currentPage <= 1 || !isActive}>
                                <ChevronsLeft size={13} />
                              </button>
                              <button className="pager__btn" onClick={() => gotoPage(currentPage - 1)} disabled={currentPage <= 1 || !isActive}>
                                <ChevronLeft size={13} />
                              </button>
                              <span className="pager__info mono">
                                {currentPage} / {totalPages}
                              </span>
                              <button
                                className="pager__btn"
                                onClick={() => gotoPage(currentPage + 1)}
                                disabled={currentPage >= totalPages || !isActive}
                              >
                                <ChevronRight size={13} />
                              </button>
                              <button
                                className="pager__btn"
                                onClick={() => gotoPage(totalPages)}
                                disabled={currentPage >= totalPages || !isActive}
                              >
                                <ChevronsRight size={13} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}

              {activeTab && (filterOpen || activeTab.columnFilters.length > 0 || activeTab.globalSearch.trim() !== '') && (
                <div className="db-card db-card--filters">
                  <div className="pill-row">
                    {activeTab.globalSearch.trim() && (
                      <span className="pill">
                        搜索 “{activeTab.globalSearch}”
                        <X size={11} onClick={() => handleGlobalSearch('')} />
                      </span>
                    )}
                    {activeTab.columnFilters.map((f, idx) => (
                      <span key={idx} className="pill">
                        {f.column}
                        <span className="pill__op">{operatorLabels[f.operator]}</span>
                        {f.operator !== 'isNull' && f.operator !== 'isNotNull' && <span className="mono">{f.value}</span>}
                        <X size={11} onClick={() => removeColumnFilter(idx)} />
                      </span>
                    ))}
                    {(activeTab.columnFilters.length > 0 || activeTab.globalSearch) && (
                      <button className="pill pill--action" onClick={clearAllFilters}>
                        清除全部
                      </button>
                    )}
                    <div className="pill-add">
                      <select className="select pill-add__col" value={filterColumn} onChange={e => setFilterColumn(e.target.value)}>
                        <option value="">列…</option>
                        {(activeTab.data?.columns ?? []).map(col => (
                          <option key={col} value={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                      <select
                        className="select pill-add__op"
                        value={filterOperator}
                        onChange={e => setFilterOperator(e.target.value as FilterCondition['operator'])}
                      >
                        {Object.entries(operatorLabels).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                      {filterOperator !== 'isNull' && filterOperator !== 'isNotNull' && (
                        <input
                          className="input pill-add__val"
                          value={filterValue}
                          onChange={e => setFilterValue(e.target.value)}
                          onKeyDown={e => e.key === 'Enter' && addColumnFilter()}
                          placeholder="值"
                        />
                      )}
                      <button className="btn btn--sm btn--primary" onClick={addColumnFilter}>
                        添加
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : pendingRecord ? (
          <div className="db-pick" data-testid="pick-db-panel">
            <div className="db-pick__head">
              <span className="db-pick__icon">
                <Database size={16} />
              </span>
              <div className="db-pick__text">
                <p className="db-pick__title">为「{pendingRecord.name}」选择数据库</p>
                <p className="db-pick__sub mono">
                  {pendingRecord.ssh?.username ?? ''}@{pendingRecord.ssh?.host ?? ''}:
                  {pendingRecord.ssh?.port ?? 22}
                </p>
              </div>
            </div>

            <div className="db-pick__row">
              <input
                className="input mono"
                autoFocus
                value={pendingPath}
                onChange={e => setPendingPath(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') void openPendingPath(pendingRecord)
                }}
                placeholder="~/data/app.db"
                data-testid="pick-db-input"
              />
              <button
                className="btn btn--sm"
                onClick={() => void browsePending(pendingRecord)}
                disabled={!!connectingRecordId}
                data-testid="pick-db-browse"
              >
                {connectingRecordId === pendingRecord.id ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <FolderTree size={13} />
                )}
                浏览
              </button>
            </div>

            <p className="db-pick__hint">填写服务器上的 .db / .sqlite / .sqlite3 路径，或点「浏览」在远端目录里选</p>

            <div className="db-pick__actions">
              <button
                className="btn btn--sm btn--primary"
                onClick={() => void openPendingPath(pendingRecord)}
                disabled={pendingOpening || !!connectingRecordId}
                data-testid="pick-db-open"
              >
                {(pendingOpening || connectingRecordId === pendingRecord.id) && <Loader2 size={13} className="spin" />}
                打开数据库
              </button>
            </div>
          </div>
        ) : (
          <EmptyState
            icon={connectionRecords.length === 0 ? WifiOff : FolderOpen}
            title={connectionRecords.length === 0 ? '还没有连接' : '还没有打开的数据库'}
            hint={
              connectionRecords.length === 0
                ? '点左上角「连接」右侧的 + 添加本地文件或远程服务器'
                : '双击左侧任意一条连接即可打开'
            }
            action={
              <button className="btn btn--sm btn--primary" onClick={() => setShowAddConnection(true)}>
                <Plus size={13} />
                添加连接
              </button>
            }
          />
        )}

        <div className="db-status">
          <span className="db-status__count mono">{activeTab?.data ? `${(activeTab.data.rows ?? []).length.toLocaleString()} 行已加载` : '—'}</span>
          <span className="db-status__dim">{activeTab?.paged ? '服务端分页' : activeTab ? '本地加载' : ''}</span>
          <div className="db-status__spacer" />
          {activeTab && (
            <div className="db-search">
              <Search size={13} />
              <input
                className="db-search__input"
                placeholder="跨列搜索…"
                value={searchTerm}
                onChange={e => handleGlobalSearch(e.target.value)}
              />
              <button className={`icon-btn icon-btn--xs ${filterOpen ? 'is-on' : ''}`} onClick={() => setFilterOpen(v => !v)} title="筛选">
                <Filter size={11} />
              </button>
            </div>
          )}
        </div>
      </main>

      {notice && <div className={`toast ${notice.tone === 'error' ? 'toast--error' : 'toast--ok'}`}>{notice.text}</div>}

      <SqliteSetupDialog state={sqliteSetup} onClose={() => setSqliteSetup(null)} />

      {showOpenDbModal && (
        <div className="modal" style={{ zIndex: FILE_BROWSER_Z - 1 }} onClick={() => setShowOpenDbModal(false)}>
          <div className="modal__panel" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal__head">
              <span className="modal__title">{openDbRecord ? `选择「${openDbRecord.name}」的数据库` : '打开数据库'}</span>
              <button className="icon-btn" onClick={() => { setShowOpenDbModal(false); setOpenDbRecordId(null) }}>
                <X size={14} />
              </button>
            </div>
            <div className="modal__body">
              <div className="form-field">
                <label className="form-field__label">数据库路径</label>
                <div className="form-row">
                  <input
                    className="input mono"
                    autoFocus
                    value={dbPath}
                    onChange={e => setDbPath(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && loadDatabase()}
                    placeholder={isLocalMode ? 'C:\\data\\app.db' : '/var/lib/app.db'}
                  />
                  <button className="btn btn--sm" onClick={handleBrowse}>
                    {isLocalMode ? <FolderOpen size={13} /> : <FolderTree size={13} />}
                    浏览
                  </button>
                </div>
                {dbPathError && (
                  <div className="form-field__error">
                    <AlertCircle size={12} />
                    {dbPathError}
                  </div>
                )}
                <p className="form-field__hint">
                  {isLocalMode ? '本机文件路径，支持 .db / .sqlite / .sqlite3' : '远程服务器路径，通过 SSH 隧道访问'}
                </p>
              </div>
            </div>
            <div className="modal__foot">
              <button className="btn btn--sm btn--ghost" onClick={() => { setShowOpenDbModal(false); setOpenDbRecordId(null) }}>
                取消
              </button>
              <button className="btn btn--sm btn--primary" onClick={loadDatabase} disabled={loadingTables}>
                {loadingTables && <Loader2 size={13} className="spin" />}
                打开
              </button>
            </div>
          </div>
        </div>
      )}

      {showExportModal && (
        <div className="modal" onClick={() => setShowExportModal(false)}>
          <div className="modal__panel" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()}>
            <div className="modal__head">
              <span className="modal__title">导出数据</span>
              <button className="icon-btn" onClick={() => setShowExportModal(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal__body">
              <p className="form-field__hint">当前已加载 {tableData?.rows.length ?? 0} 行，选择导出格式：</p>
              <div className="seg">
                <button className={`seg__item ${exportFormat === 'csv' ? 'is-on' : ''}`} onClick={() => setExportFormat('csv')}>
                  <FileSpreadsheet size={13} /> CSV
                </button>
                <button className={`seg__item ${exportFormat === 'json' ? 'is-on' : ''}`} onClick={() => setExportFormat('json')}>
                  <Code size={13} /> JSON
                </button>
              </div>
            </div>
            <div className="modal__foot">
              <button className="btn btn--sm btn--ghost" onClick={() => setShowExportModal(false)}>
                取消
              </button>
              <button className="btn btn--sm btn--primary" onClick={executeExport} disabled={exporting}>
                {exporting && <Loader2 size={13} className="spin" />}
                导出
              </button>
            </div>
          </div>
        </div>
      )}

      {showFileBrowser && openDbConnectionId && (
        <FileBrowser
          isOpen={showFileBrowser}
          connectionId={openDbConnectionId}
          zIndex={FILE_BROWSER_Z}
          onClose={() => setShowFileBrowser(false)}
          onSelect={path => {
            setDbPath(path)
            setDbPathError('')
            setShowFileBrowser(false)
          }}
        />
      )}

      <ContextMenu
        isOpen={contextMenu.isOpen}
        x={contextMenu.x}
        y={contextMenu.y}
        onClose={() => setContextMenu({ ...contextMenu, isOpen: false })}
        items={
          contextMenu.type === 'table' && contextMenu.tableName
            ? [
                { label: '打开数据', icon: <FileSpreadsheet size={14} />, onClick: () => activeStop && openTable(activeStop.id, contextMenu.tableName!) },
                { label: '查看结构', icon: <Eye size={14} />, onClick: () => handleViewTableStructure(contextMenu.tableName!) },
                { label: '删除表', icon: <Trash size={14} />, danger: true, onClick: () => handleDropTable(contextMenu.tableName!) },
              ]
            : [
                { label: '新建表', icon: <PlusCircle size={14} />, onClick: handleNewTable },
                { label: '刷新', icon: <RefreshCw size={14} />, onClick: refreshDatabase },
              ]
        }
      />

      <ContextMenu
        isOpen={rowContextMenu.isOpen}
        x={rowContextMenu.x}
        y={rowContextMenu.y}
        onClose={() => setRowContextMenu({ ...rowContextMenu, isOpen: false })}
        items={[{ label: '复制为 INSERT', icon: <Copy size={14} />, onClick: () => copyRowAsSqlInsert(rowContextMenu.row) }]}
      />

      <NewConnectionDialog
        open={showAddConnection}
        onClose={() => setShowAddConnection(false)}
        onSaved={(record, existed) => {
          setShowAddConnection(false)
          flash(
            existed ? 'ok' : 'ok',
            existed ? `已存在连接「${record.name}」，直接打开` : `已添加连接「${record.name}」`,
          )
          if (record.kind === 'local') void openRecord(record)
        }}
      />

      <NewConnectionDialog
        mode="edit"
        open={editingRecord !== null}
        initialRecord={editingRecord}
        onClose={() => setEditingRecord(null)}
        onUpdated={(record) => {
          // 编辑前已要求关闭连接：同步或清理该记录“上次打开”的库元数据，
          // 避免下次重连按旧路径恢复出一份重复的库
          useAppStore.setState(state => {
            const targetPath = record.kind === 'local' ? record.path : record.dbPath
            const databases = state.databases.flatMap(db => {
              const mine = db.recordId === record.id ||
                (record.kind === 'ssh' && db.connectionId === record.id)
              if (!mine) return [db]
              // 用户清空了数据库路径：丢弃旧的“上次打开”，改为手动重新选择
              if (!targetPath) return []
              return [{ ...db, name: record.name, path: targetPath }]
            })
            const current = state.currentDatabase
            const currentIsMine = !!current && (
              current.recordId === record.id ||
              (record.kind === 'ssh' && current.connectionId === record.id)
            )
            const currentDatabase = currentIsMine
              ? (targetPath ? { ...current, name: record.name, path: targetPath } : null)
              : current
            return { databases, currentDatabase }
          })
          flash('ok', `已更新连接「${record.name}」`)
        }}
      />

      <ContextMenu
        isOpen={recordMenu.isOpen}
        x={recordMenu.x}
        y={recordMenu.y}
        onClose={() => setRecordMenu(prev => ({ ...prev, isOpen: false }))}
        items={recordMenu.record ? [
          {
            label: stops.some(s => s.id === recordMenu.record!.id) ? '切换到此库' : '打开连接',
            icon: <FolderOpen size={14} />,
            onClick: () => void openRecord(recordMenu.record!),
          },
          ...(stops.some(s => s.id === recordMenu.record!.id) || liveForRecord(recordMenu.record!)
            ? [{
                label: '关闭连接',
                icon: <Power size={14} />,
                onClick: () => {
                  const record = recordMenu.record!
                  if (stops.some(s => s.id === record.id)) {
                    void closeStop(record.id)
                    return
                  }
                  // 只连上、没成功打开库时也要能断开，否则无法编辑该记录
                  const live = liveForRecord(record)
                  if (live) void useAppStore.getState().removeFromPool(live.id)
                },
              }]
            : []),
          ...(recordMenu.record.kind === 'ssh'
            ? [{
                label: '更换数据库',
                icon: <FolderTree size={14} />,
                onClick: async () => {
                  const record = recordMenu.record!
                  const connId = await ensureRecordConnection(record)
                  if (connId) openDbModalFor(record)
                },
              }]
            : []),
          {
            label: '编辑连接',
            icon: <Pencil size={14} />,
            onClick: () => handleEditRecord(recordMenu.record!),
          },
          {
            label: '删除连接',
            icon: <Trash size={14} />,
            danger: true,
            onClick: () => void handleDeleteRecord(recordMenu.record!),
          },
        ] : []}
      />
    </div>
  )
}
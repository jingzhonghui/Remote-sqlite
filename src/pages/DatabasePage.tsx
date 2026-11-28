import { useState, useCallback, useEffect, useRef } from 'react'
import {
  Database, Table, Search, RefreshCw, Plus, Copy, Check,
  ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, FileSpreadsheet, Download, Loader2, AlertCircle,
  WifiOff, Server, X, FolderOpen, Filter, FolderTree, Eye, Trash, PlusCircle, Code, HardDrive, Link2, Settings2,
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { Tooltip } from '../components/Tooltip'
import FileBrowser from '../components/FileBrowser'
import ContextMenu from '../components/ContextMenu'
import EmptyState from '../components/EmptyState'
import AddConnectionDialog from '../components/AddConnectionDialog'
import ConnectionFormModal from '../components/ConnectionFormModal'
import { connectSsh } from '../lib/connectSsh'
import { basename } from '../utils/path'
import { LOCAL_CONNECTION_ID } from '../types'
import type { DesignerTab, SSHConfig } from '../types'
import '../styles/database.css'

type SortDirection = 'asc' | 'desc' | null

interface FilterCondition {
  column: string
  operator: 'contains' | 'equals' | 'startsWith' | 'endsWith' | 'greaterThan' | 'lessThan' | 'isNull' | 'isNotNull'
  value: string
}

/** 一个已打开的对象浏览器节点（= 一个已打开的数据库） */
interface DbStop {
  id: string
  db: { path: string; name: string; connectionId: string; tables: Array<{ name: string; rowCount?: number }> }
  isCurrent: boolean
  showTables: boolean
  selected: Set<string>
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
    activeConnectionId,
    savedConnections,
    databases,
    currentDatabase,
    selectedTable,
    setSelectedTable,
    setCurrentDatabase,
    setActiveConnectionId,
    addDatabase,
    removeDatabase,
    addDesignerTab,
  } = useAppStore()

  const [stops, setStops] = useState<DbStop[]>([])
  const [tabs, setTabs] = useState<TableTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)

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

  // 添加连接（选择方式 → SSH 表单 / 本地文件）
  const [showAddConnection, setShowAddConnection] = useState(false)
  const [showSshForm, setShowSshForm] = useState(false)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [localBusy, setLocalBusy] = useState(false)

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

  const activeConnection = connectionPool.connections.find(c => c.id === activeConnectionId)
  const isLocalMode = activeConnection?.kind === 'local'
  const currentConnectionDatabases = databases.filter(db => db.connectionId === activeConnectionId)
  const activeStop = stops.find(s => s.isCurrent) ?? null
  const activeTab = tabs.find(t => t.id === activeTabId) ?? null
  const tableData = activeTab?.data ?? null

  // ------------------------------ 外部数据库列表同步到浏览器节点 ------------------------------

  useEffect(() => {
    setStops(prev => {
      const next = prev.filter(s => currentConnectionDatabases.some(db => db.path === s.db.path))
      for (const db of currentConnectionDatabases) {
        const existing = next.find(s => s.db.path === db.path)
        if (existing) {
          existing.db = { ...existing.db, ...db }
        } else {
          next.push({
            id: `${db.connectionId}:${db.path}`,
            db: { path: db.path, name: db.name, connectionId: db.connectionId, tables: db.tables || [] },
            isCurrent: false,
            showTables: next.length === 0,
            selected: new Set(),
          })
        }
      }
      // 保证恰有一个 current
      const hasCurrent = next.some(s => s.isCurrent)
      if (next.length > 0 && (!hasCurrent || !activeStop)) {
        const wanted = currentDatabase?.path
        const pick = next.find(s => s.db.path === wanted) ?? next[next.length - 1]
        next.forEach(s => (s.isCurrent = s === pick))
      }
      return [...next]
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [databases, activeConnectionId])

  useEffect(() => {
    if (activeConnectionId) return
    setStops([])
    setTabs([])
    setActiveTabId(null)
  }, [activeConnectionId])

  // ------------------------------ 数据加载 ------------------------------

  const setTab = (tabId: string, patch: Partial<TableTab>) =>
    setTabs(prev => prev.map(t => (t.id === tabId ? { ...t, ...patch } : t)))

  const loadTableStructure = async (tab: TableTab) => {
    if (!activeConnection) return
    const db = stops.find(s => s.id === tab.stopId)?.db
    if (!db) return
    try {
      const result = await window.electronAPI.sqlite.getTableInfo(activeConnection.id, db.path, tab.tableName)
      if (result.success) setTableColumns(result.columns)
    } catch (err) {
      console.error('加载表结构失败:', err)
    }
  }

  const loadTableData = async (tabId: string, override?: { page?: number; pageSize?: number }, explicitTab?: TableTab) => {
    if (!activeConnection) return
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
          activeConnection.id,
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
      const dataResult = await window.electronAPI.sqlite.query(activeConnection.id, db.path, fallbackSql)
      if (dataResult.success) {
        let totalCount = dataResult.rows.length
        try {
          const countResult = await window.electronAPI.sqlite.query(
            activeConnection.id,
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

  const closeOpenTable = (stopId: string, tableName: string) => {
    setTabs(prev => {
      const closed = prev.find(t => t.stopId === stopId && t.tableName === tableName)
      if (closed && closed.id === activeTabId) setActiveTabId(null)
      return prev.filter(t => t.id !== closed?.id)
    })
  }

  const toggleTable = (stopId: string, tableName?: string) => {
    setStops(prev =>
      prev.map(s => {
        if (s.id !== stopId) return s
        if (tableName === undefined) return { ...s, showTables: !s.showTables }
        const selected = new Set(s.selected)
        if (selected.has(tableName)) selected.delete(tableName)
        else selected.add(tableName)
        return { ...s, selected }
      }),
    )
  }

  const selectStop = (stopId: string) => {
    setStops(prev => prev.map(s => ({ ...s, isCurrent: s.id === stopId })))
    setActiveTabId(null)
    setNewRowData(null)
    setEditingCell(null)
    const db = stops.find(s => s.id === stopId)?.db
    if (db) setCurrentDatabase({ ...db, tables: db.tables.map(t => ({ ...t, columns: [], indexes: [] })) } as any)
  }

  const removeStop = (path: string) => {
    const stop = stops.find(s => s.db.path === path)
    setTabs(prev => prev.filter(t => t.stopId !== stop?.id))
    if (tabs.some(t => t.stopId === stop?.id && t.id === activeTabId)) setActiveTabId(null)
    setStops(prev => prev.filter(s => s.db.path !== path))
    if (activeConnection) removeDatabase(activeConnection.id, path)
    if (currentDatabase?.path === path) setCurrentDatabase(null)
  }

  // ------------------------------ 数据库打开 / 刷新 / 删除表 ------------------------------

  const refreshDatabase = async () => {
    if (!activeConnection) return
    for (const stop of stops) {
      try {
        const result = await window.electronAPI.sqlite.getTables(activeConnection.id, stop.db.path)
        if (result.success) {
          addDatabase({
            path: stop.db.path,
            name: stop.db.name,
            tables: result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
            connectionId: activeConnection.id,
          })
        }
      } catch (err) {
        console.error('刷新数据库失败:', err)
      }
    }
  }

  const loadDatabaseWithPath = async (path: string): Promise<boolean> => {
    if (!activeConnection) {
      setDbPathError(isLocalMode ? '本地模式不可用' : 'SSH 连接已断开，请重新连接')
      return false
    }
    setLoadingTables(true)
    setDbPathError('')
    try {
      const result = await window.electronAPI.sqlite.getTables(activeConnection.id, path)
      if (result.success) {
        addDatabase({
          path,
          name: basename(path),
          tables: result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
          connectionId: activeConnection.id,
        })
        return true
      }
      setDbPathError(result.message || '无法访问该数据库')
      return false
    } catch (error) {
      setDbPathError(error instanceof Error ? error.message : '加载数据库失败，请检查 SSH 连接')
      return false
    } finally {
      setLoadingTables(false)
    }
  }

  const loadDatabase = async () => {
    if (!activeConnection) {
      setDbPathError('SSH 连接已断开，请重新连接')
      return
    }
    if (!dbPath.trim()) {
      setDbPathError('请输入数据库路径')
      return
    }
    // 直接用返回值判断，避免读到上一次渲染的 dbPathError
    const ok = await loadDatabaseWithPath(dbPath.trim())
    if (ok) {
      setShowOpenDbModal(false)
      setDbPath('')
    }
  }

  const openDbModal = () => {
    setDbPath('')
    setDbPathError('')
    setShowOpenDbModal(true)
  }

  // ------------------------------ 添加连接 ------------------------------

  /** 打开本地 SQLite 文件并切换过去 */
  const handleOpenLocalFiles = async () => {
    const picked = await window.electronAPI.file.openSqliteFile()
    if (!picked.success || picked.paths.length === 0) return

    setLocalBusy(true)
    let opened = 0
    const failures: string[] = []
    for (const path of picked.paths) {
      const result = await window.electronAPI.sqlite.getTables(LOCAL_CONNECTION_ID, path)
      if (!result.success) {
        failures.push(`${basename(path)}：${result.message ?? '无法打开'}`)
        continue
      }
      addDatabase({
        path,
        name: basename(path),
        tables: result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
        connectionId: LOCAL_CONNECTION_ID,
      })
      setActiveConnectionId(LOCAL_CONNECTION_ID)
      opened += 1
    }
    setLocalBusy(false)
    setShowAddConnection(false)

    if (failures.length > 0) flash('error', failures.join('；'))
    else if (opened > 0) flash('ok', `已打开 ${opened} 个数据库`)
  }

  /** 点击已保存的服务器：在线则切换，离线则建立连接 */
  const handleConnectSaved = async (conn: SSHConfig) => {
    if (!conn.id) return
    const live = connectionPool.connections.find(c => c.kind !== 'local' && c.configId === conn.id)
    if (live) {
      setActiveConnectionId(live.id)
      return
    }

    setConnectingId(conn.id)
    const outcome = await connectSsh(conn)
    setConnectingId(null)
    if (!outcome.success) {
      flash('error', outcome.message)
      return
    }
    flash('ok', outcome.message)
    // 该连接还没有打开过数据库，直接进入「打开数据库」流程
    if (!outcome.restored) openDbModal()
  }

  /** 新建 SSH 连接并连接成功后，若没有可恢复的库则让用户选库 */
  const handleSshConnected = (_config: SSHConfig, _connectionId: string) => {
    setShowSshForm(false)
    setShowAddConnection(false)
    const restoredDbs = useAppStore.getState().databases.filter(db => db.connectionId === _connectionId)
    if (restoredDbs.length === 0) window.setTimeout(openDbModal, 0)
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
    if (!activeConnection || !activeStop) return
    if (!confirm(`确定要删除表 "${tableName}" 吗？\n\n此操作不可撤销，表中的所有数据将被永久删除！`)) return
    try {
      const result = await window.electronAPI.sqlite.execute(
        activeConnection.id,
        activeStop.db.path,
        `DROP TABLE "${tableName}"`,
      )
      if (result.success) {
        flash('ok', `表 "${tableName}" 已删除`)
        closeOpenTable(activeStop.id, tableName)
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
    if (!activeConnection || !activeStop || !activeTab || !newRowData || saving) return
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
      const result = await window.electronAPI.sqlite.execute(activeConnection.id, activeStop.db.path, sql)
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
    if (!editingCell || !activeConnection || !activeStop || !activeTab || !tableData) return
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
      const result = await window.electronAPI.sqlite.execute(activeConnection.id, activeStop.db.path, sql)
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

  const localDatabaseCount = databases.filter(db => db.connectionId === LOCAL_CONNECTION_ID).length

  return (
    <div className="db-shell">
      <aside className="db-side">
        <div className="db-side__head">
          <span className="db-side__title">对象浏览器</span>
          <Tooltip content="刷新表结构">
            <button className="icon-btn" onClick={refreshDatabase} disabled={loadingTables}>
              <RefreshCw size={13} className={loadingTables ? 'spin' : ''} />
            </button>
          </Tooltip>
        </div>

        <div className="db-side__body">
          {/* 连接列表：本地文件 + 已保存的服务器，点击即切换/连接 */}
          <div className="src-group" data-testid="conn-group">
            <div className="src-group__head">
              <span className="src-group__label">连接</span>
              <span className="src-group__count mono">{savedConnections.length + 1}</span>
              <div style={{ flex: 1 }} />
              <Tooltip content="管理连接（编辑 / 删除）">
                <button
                  className="icon-btn icon-btn--xs"
                  onClick={() => useAppStore.getState().navigate('connection')}
                  data-testid="manage-connections-btn"
                >
                  <Settings2 size={12} />
                </button>
              </Tooltip>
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

            <button
              className="src src--conn"
              data-selected={activeConnection?.kind === 'local'}
              onClick={() => setActiveConnectionId(LOCAL_CONNECTION_ID)}
              title="本地 SQLite 文件"
            >
              <HardDrive size={13} className="src__icon" />
              <span className="src__name">本地文件</span>
              {localDatabaseCount > 0 && (
                <span className="src__badge src__badge--idle mono">{localDatabaseCount}</span>
              )}
            </button>

            {savedConnections.map(conn => {
              const live = connectionPool.connections.find(c => c.kind !== 'local' && c.configId === conn.id)
              const selected = !!live && live.id === activeConnectionId
              const busy = connectingId === conn.id
              return (
                <button
                  key={conn.id}
                  className="src src--conn"
                  data-selected={selected}
                  onClick={() => handleConnectSaved(conn)}
                  disabled={busy}
                  title={live ? `${conn.username}@${conn.host}:${conn.port}` : '点击连接'}
                >
                  <Server size={13} className="src__icon" />
                  <span className="src__name">{conn.name}</span>
                  {busy ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <span className={`dot ${live ? 'dot--live' : ''}`} />
                  )}
                </button>
              )
            })}

            {savedConnections.length === 0 && <div className="src-empty">还没有保存的服务器</div>}

            <button className="src-add" onClick={() => setShowAddConnection(true)}>
              <Link2 size={13} />
              添加连接
            </button>
          </div>

          {/* 当前连接下的数据库与表 */}
          <div className="src-group">
            <div className="src-group__head">
              <span className="src-group__label">数据库</span>
              <span className="src-group__count mono">{stops.length}</span>
            </div>
            {stops.map(stop => (
              <div key={stop.id} className="db-stop">
                <button
                  data-selected={stop.isCurrent}
                  className="src src--db"
                  onClick={() => selectStop(stop.id)}
                  title={stop.db.path}
                >
                  <ChevronDown
                    size={12}
                    onClick={e => {
                      e.stopPropagation()
                      toggleTable(stop.id)
                    }}
                  />
                  <Database size={13} className="src__icon" />
                  <span className="src__name">{stop.db.name}</span>
                  <span className="src__badge src__badge--idle mono">{stop.db.tables.length}</span>
                  <X
                    size={12}
                    className="src__x"
                    onClick={e => {
                      e.stopPropagation()
                      removeStop(stop.db.path)
                    }}
                  />
                </button>

                <div className="db-tables">
                  <button className="db-tables__head" onContextMenu={handleTablesHeaderContextMenu}>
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
                  {stop.db.tables.length === 0 && <div className="db-tables__empty">没有表</div>}
                  {stop.db.tables.map(table => {
                    const active = tabs.some(t => t.stopId === stop.id && t.tableName === table.name && t.id === activeTabId)
                    return (
                      <button
                        key={table.name}
                        className={`db-table ${active ? 'is-active' : ''}`}
                        onDoubleClick={() => openTable(stop.id, table.name)}
                        onClick={() => setSelectedTable(table.name)}
                        onContextMenu={e => handleTableContextMenu(e, table.name)}
                        title={table.name}
                      >
                        <FileSpreadsheet size={12} />
                        <span className="db-table__name">{table.name}</span>
                        {table.rowCount !== undefined && <span className="db-table__count mono">{table.rowCount}</span>}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}

            {stops.length === 0 && (
              <div className="src-empty">
                {activeConnection ? '还没有打开数据库' : '请先选择一个连接'}
              </div>
            )}

            <button className="src-add" onClick={openDbModal} disabled={!activeConnection}>
              <FolderOpen size={13} />
              添加数据库
            </button>
          </div>
        </div>
      </aside>

      <main className="db-main">
        {activeStop ? (
          <>
            <div className="db-stopbar">
              <button
                className={`chip chip--db ${activeStop.showTables ? 'is-on' : ''}`}
                onClick={() => toggleTable(activeStop.id)}
                title="选择表"
              >
                <Table size={12} />
                {activeStop.db.name}
              </button>
              <div className="db-stopbar__sep" />
              <div className="db-stopbar__tables">
                {activeStop.db.tables.map(t => (
                  <button
                    key={t.name}
                    className={`chip ${tabs.some(x => x.stopId === activeStop.id && x.tableName === t.name) ? 'is-on' : ''}`}
                    onClick={() => {
                      setSelectedTable(t.name)
                      openTable(activeStop.id, t.name)
                    }}
                    onDoubleClick={() => {
                      setSelectedTable(t.name)
                      openTable(activeStop.id, t.name)
                    }}
                    onContextMenu={e => handleTableContextMenu(e, t.name)}
                    title={t.name}
                  >
                    <FileSpreadsheet size={11} />
                    <span className="chip__tname">{t.name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="db-cards">
              {activeStop.showTables && (
                <div className="db-card db-card--tables">
                  <div className="db-card__head">
                    <Table size={13} />
                    <span>点选表或多选 · 加入数据</span>
                    <div className="db-card__grow" />
                    <button className="icon-btn" onClick={() => toggleTable(activeStop.id)}>
                      <X size={13} />
                    </button>
                  </div>
                  <div className="db-card__list">
                    {activeStop.db.tables.map(t => {
                      const checked = activeStop.selected.has(t.name)
                      return (
                        <button
                          key={t.name}
                          className={`db-pick ${checked ? 'is-on' : ''}`}
                          onClick={() => toggleTable(activeStop.id, t.name)}
                        >
                          <span className="db-pick__check">{checked ? <Check size={11} /> : null}</span>
                          <FileSpreadsheet size={13} />
                          <span className="db-pick__name">{t.name}</span>
                        </button>
                      )
                    })}
                    {activeStop.db.tables.length === 0 && <div className="db-tables__empty">这个库里没有表</div>}
                    <nav style={{ marginTop: 12 }}>
                      <button
                        className="btn btn--sm btn--primary"
                        style={{ width: '100%', justifyContent: 'center' }}
                        disabled={activeStop.selected.size === 0}
                        onClick={() => {
                          for (const name of activeStop.selected) openTable(activeStop.id, name)
                          setStops(prev =>
                            prev.map(s => (s.id === activeStop.id ? { ...s, showTables: false, selected: new Set() } : s)),
                          )
                        }}
                      >
                        <Download size={13} />
                        加入当前数据（{activeStop.selected.size}）
                      </button>
                    </nav>
                  </div>
                </div>
              )}

              {tabs
                .filter(t => t.stopId === activeStop.id)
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
                          <button className="icon-btn" onClick={() => closeOpenTable(tab.stopId, tab.tableName)}>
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
        ) : (
          <EmptyState
            icon={activeConnection ? FolderOpen : WifiOff}
            title={activeConnection ? '还没有打开的数据库' : '还没有连接'}
            hint={
              activeConnection
                ? '在左侧「数据库」分组点击「添加数据库」，选择服务器文件或本机 SQLite 文件'
                : '在左侧「连接」分组添加一个 SSH 服务器，或直接打开本地 SQLite 文件'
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

      {showOpenDbModal && (
        <div className="modal" onClick={() => setShowOpenDbModal(false)}>
          <div className="modal__panel" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal__head">
              <span className="modal__title">打开数据库</span>
              <button className="icon-btn" onClick={() => setShowOpenDbModal(false)}>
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
              <button className="btn btn--sm btn--ghost" onClick={() => setShowOpenDbModal(false)}>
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

      {showFileBrowser && activeConnection && (
        <FileBrowser
          isOpen={showFileBrowser}
          connectionId={activeConnection.id}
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

      <AddConnectionDialog
        open={showAddConnection}
        onClose={() => setShowAddConnection(false)}
        localBusy={localBusy}
        onPickSsh={() => {
          setShowAddConnection(false)
          setShowSshForm(true)
        }}
        onPickLocal={handleOpenLocalFiles}
      />

      <ConnectionFormModal
        open={showSshForm}
        onClose={() => setShowSshForm(false)}
        onConnected={handleSshConnected}
      />
    </div>
  )
}
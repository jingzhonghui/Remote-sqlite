import { useState, useRef, useEffect, useCallback } from 'react'
import Editor from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import {
  Play, Save, Clock, History, ChevronRight, Table2, Terminal,
  XCircle, Trash2, Database, AlertTriangle, Copy, Check,
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { Tooltip } from '../components/Tooltip'
import EmptyState from '../components/EmptyState'
import '../styles/sidebar.css'
import '../styles/database.css'
import '../styles/editor.css'

type SortDirection = 'asc' | 'desc' | null

// SQL 关键字列表
const SQL_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP',
  'TABLE', 'INDEX', 'VIEW', 'TRIGGER', 'ALTER', 'ADD', 'COLUMN', 'VALUES',
  'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'BETWEEN', 'LIKE', 'EXISTS',
  'ORDER', 'BY', 'ASC', 'DESC', 'LIMIT', 'OFFSET', 'GROUP', 'HAVING',
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON',
  'AS', 'DISTINCT', 'ALL', 'UNION', 'INTERSECT', 'EXCEPT', 'WITH',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'IF', 'WHILE', 'FOR',
  'PRAGMA', 'ATTACH', 'DETACH', 'VACUUM', 'ANALYZE', 'REINDEX',
  'BEGIN', 'COMMIT', 'ROLLBACK', 'TRANSACTION', 'SAVEPOINT', 'RELEASE'
]

// SQLite 函数列表
const SQLITE_FUNCTIONS = [
  'ABS', 'AVG', 'COUNT', 'MAX', 'MIN', 'SUM', 'TOTAL',
  'LENGTH', 'LOWER', 'UPPER', 'SUBSTR', 'TRIM', 'REPLACE',
  'ROUND', 'RANDOM', 'COALESCE', 'IFNULL', 'NULLIF',
  'DATE', 'TIME', 'DATETIME', 'JULIANDAY', 'STRFTIME',
  'CHANGES', 'LAST_INSERT_ROWID', 'SQLITE_VERSION',
  'GLOB', 'LIKE', 'INSTR', 'PRINTF', 'QUOTE',
  'HEX', 'UNICODE', 'SOUNDEX'
]

const MIN_EDITOR_FONT_SIZE = 8
const MAX_EDITOR_FONT_SIZE = 32

export default function SqlEditorPage({ active = true }: { active?: boolean }) {
  const { 
    sqlHistory, 
    savedQueries, 
    addSqlHistory,
    removeSqlHistory,
    clearSqlHistory,
    saveQuery, 
    removeSavedQuery,
    clearSavedQueries,
    getActiveConnection,
    currentDatabase,
    theme,
    fontSize,
    databases,
    connectionPool,
    setCurrentDatabase,
    setActiveConnectionId,
  } = useAppStore()
  
  const activeConnection = getActiveConnection()
  const [sql, setSql] = useState('SELECT * FROM sqlite_master LIMIT 10;')
  const [result, setResult] = useState<{ columns: string[]; rows: any[]; executionTime: number; rowCount?: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeSidebar, setActiveSidebar] = useState<'history' | 'saved'>('history')
  const [showSaveDialog, setShowSaveDialog] = useState(false)
  const [queryName, setQueryName] = useState('')
  const [editorLoaded, setEditorLoaded] = useState(false)
  const [editorLoadError, setEditorLoadError] = useState(false)
  const [editorFontSize, setEditorFontSize] = useState(fontSize)
  const editorRef = useRef<any>(null)
  const monacoRef = useRef<typeof monaco | null>(null)

  // 查询结果表格相关状态
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({})
  const [sortColumn, setSortColumn] = useState<string | null>(null)
  const [sortDirection, setSortDirection] = useState<SortDirection>(null)
  const [resizing, setResizing] = useState<{ column: string; startX: number; startWidth: number } | null>(null)
  const [copiedCell, setCopiedCell] = useState<string | null>(null)

  // 查询工作台视图状态（仅影响布局，不影响业务逻辑）
  const [historyOpen, setHistoryOpen] = useState(true)
  const [resultTab, setResultTab] = useState<'result' | 'message'>('result')
  
  // 数据库 schema 缓存，用于智能提示
  const [dbSchema, setDbSchema] = useState<{
    tables: string[]
    columns: Record<string, string[]>
  }>({ tables: [], columns: {} })
  // 使用 ref 保存最新 schema，确保 Monaco 提示回调能获取最新数据
  const dbSchemaRef = useRef(dbSchema)
  useEffect(() => {
    dbSchemaRef.current = dbSchema
  }, [dbSchema])

  // 加载数据库 schema（表名和列名）用于智能提示
  const loadDatabaseSchema = useCallback(async () => {
    if (!activeConnection || !currentDatabase) return
    try {
      // 获取所有表名
      const tablesResult = await window.electronAPI.sqlite.getTables(activeConnection.id, currentDatabase.path)
      if (!tablesResult.success) return
      
      const tables = tablesResult.tables
      const columns: Record<string, string[]> = {}
      
      // 获取每个表的列信息
      for (const tableName of tables.slice(0, 20)) { // 限制前20个表避免过多请求
        try {
          const infoResult = await window.electronAPI.sqlite.getTableInfo(activeConnection.id, currentDatabase.path, tableName)
          if (infoResult.success) {
            columns[tableName] = infoResult.columns.map((c: any) => c.name)
          }
        } catch (e) {
          console.warn(`获取表 ${tableName} 列信息失败:`, e)
        }
      }
      
      setDbSchema({ tables, columns })
    } catch (e) {
      console.error('加载数据库 schema 失败:', e)
    }
  }, [activeConnection, currentDatabase])

  // 当数据库变化时重新加载 schema
  useEffect(() => {
    if (activeConnection && currentDatabase) {
      loadDatabaseSchema()
    }
  }, [activeConnection, currentDatabase, loadDatabaseSchema])

  // Monaco Editor 加载超时检测
  // 注意：SQL 页在后台是 display:none 挂载的，若从应用启动就开始计时，
  // 用户 15 秒后再打开这个页面会看到一个永远修不好的「加载失败」提示。
  // 因此只在页面首次可见后开始计时。
  useEffect(() => {
    if (!active || editorLoaded || editorLoadError) return
    const timer = setTimeout(() => {
      if (!editorLoaded) {
        console.warn('Monaco Editor 加载超时，切换到降级模式')
        setEditorLoadError(true)
      }
    }, 15000) // 增加超时时间到 15 秒
    return () => clearTimeout(timer)
  }, [active, editorLoaded, editorLoadError])

  // 设置 SQL 智能提示
  const setupSqlCompletion = useCallback((monacoInstance: typeof monaco) => {
    // 注册 SQL 自动完成提供程序
    const disposable = monacoInstance.languages.registerCompletionItemProvider('sql', {
      triggerCharacters: ['.', ' ', '('],
      provideCompletionItems: (model, position) => {
        const word = model.getWordUntilPosition(position)
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn
        }

        // 获取当前行内容以判断上下文
        const lineContent = model.getLineContent(position.lineNumber)
        const textBeforeCursor = lineContent.substring(0, position.column - 1).toUpperCase()

        const suggestions: monaco.languages.CompletionItem[] = []
        
        // 使用 ref 获取最新的 schema 数据
        const currentSchema = dbSchemaRef.current

        // 检测是否在表名上下文中（FROM, JOIN, INTO, UPDATE, TABLE, DROP, ALTER等）
        const isTableContext = /\b(FROM|JOIN|INTO|UPDATE|TABLE|DROP|ALTER|DELETE\s+FROM|INSERT\s+INTO)\b/i.test(textBeforeCursor)

        // 检测是否在列名上下文中（SELECT, WHERE, SET, ORDER, GROUP, BY, AND, OR, HAVING等）
        const isColumnContext = /\b(SELECT|WHERE|SET|ORDER|GROUP|BY|AND|OR|HAVING|ON|SET|VALUES)\b/i.test(textBeforeCursor)

        // 1. 表名提示 - 在表名上下文中优先提示
        if (isTableContext && currentSchema.tables.length > 0) {
          currentSchema.tables.forEach(tableName => {
            suggestions.push({
              label: tableName,
              kind: monacoInstance.languages.CompletionItemKind.Class,
              insertText: tableName,
              detail: '数据库表',
              sortText: '0', // 表名上下文中优先排序
              range
            })
          })
        }

        // 2. 列名提示 - 在列名上下文中提示
        if (isColumnContext) {
          // 收集所有列名
          const allColumns = new Set<string>()
          Object.values(currentSchema.columns).forEach(cols => {
            cols.forEach(col => allColumns.add(col))
          })

          allColumns.forEach(colName => {
            suggestions.push({
              label: colName,
              kind: monacoInstance.languages.CompletionItemKind.Field,
              insertText: colName,
              detail: '列',
              sortText: '1',
              range
            })
          })

          // 表名.列名 格式
          Object.entries(currentSchema.columns).forEach(([tableName, cols]) => {
            cols.forEach(colName => {
              suggestions.push({
                label: `${tableName}.${colName}`,
                kind: monacoInstance.languages.CompletionItemKind.Field,
                insertText: `${tableName}.${colName}`,
                detail: `${tableName} 表的列`,
                sortText: '1',
                range
              })
            })
          })
        }

        // 3. SQL 关键字提示 - 始终提供
        SQL_KEYWORDS.forEach(keyword => {
          suggestions.push({
            label: keyword,
            kind: monacoInstance.languages.CompletionItemKind.Keyword,
            insertText: keyword,
            detail: '关键字',
            sortText: '3',
            range
          })
        })

        // 4. SQLite 函数提示 - 始终提供
        SQLITE_FUNCTIONS.forEach(func => {
          suggestions.push({
            label: func,
            kind: monacoInstance.languages.CompletionItemKind.Function,
            insertText: `${func}()`,
            insertTextRules: monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            detail: 'SQLite 函数',
            sortText: '3',
            range
          })
        })

        return { suggestions }
      }
    })

    return disposable
  }, [])

  // Ctrl+= 放大 / Ctrl+- 缩小 编辑器字体（仅影响编辑器，不影响全局）
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return
      if (e.key === '=' || e.key === '+') {
        e.preventDefault()
        setEditorFontSize(prev => {
          const newSize = Math.min(MAX_EDITOR_FONT_SIZE, prev + 1)
          if (editorRef.current) editorRef.current.updateOptions({ fontSize: newSize })
          return newSize
        })
      } else if (e.key === '-') {
        e.preventDefault()
        setEditorFontSize(prev => {
          const newSize = Math.max(MIN_EDITOR_FONT_SIZE, prev - 1)
          if (editorRef.current) editorRef.current.updateOptions({ fontSize: newSize })
          return newSize
        })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // 获取要执行的 SQL：优先使用选中的文本，否则使用全部
  const getExecutableSql = (): string => {
    if (!editorRef.current) return sql.trim()
    
    const selection = editorRef.current.getSelection()
    if (!selection || selection.isEmpty()) {
      return sql.trim()
    }
    
    const selectedText = editorRef.current.getModel().getValueInRange(selection)
    return selectedText.trim() || sql.trim()
  }

  const handleExecute = async () => {
    if (!activeConnection || !currentDatabase) return
    
    const executableSql = getExecutableSql()
    if (!executableSql) return
    
    setLoading(true)
    setError(null)
    const startTime = Date.now()

    try {
      // 真正执行 SQL
      const execResult = await window.electronAPI.sqlite.query(
        activeConnection.id, 
        currentDatabase.path, 
        executableSql
      )
      
      if (execResult.success) {
        setResult({
          columns: execResult.columns,
          rows: execResult.rows,
          executionTime: Date.now() - startTime,
          rowCount: execResult.rows.length,
        })
        setResultTab('result')
      } else {
        throw new Error(execResult.message || 'SQL 执行失败')
      }

      addSqlHistory({
        id: `hist_${Date.now()}`,
        sql: executableSql,
        timestamp: new Date(),
        executionTime: Date.now() - startTime,
        success: true,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行失败')
      setResult(null)
      setResultTab('result')
      addSqlHistory({
        id: `hist_${Date.now()}`,
        sql: executableSql,
        timestamp: new Date(),
        executionTime: Date.now() - startTime,
        success: false,
      })
    } finally {
      setLoading(false)
    }
  }

  const handleSaveQuery = () => {
    if (queryName.trim()) {
      saveQuery(queryName.trim(), sql)
      setShowSaveDialog(false)
      setQueryName('')
    }
  }

  const loadQuery = (savedSql: string) => {
    setSql(savedSql)
  }

  const formatSql = () => {
    // 简单的 SQL 格式化
    const formatted = sql
      .replace(/\s+/g, ' ')
      .replace(/\s*,\s*/g, ', ')
      .replace(/\s*\(\s*/g, ' (')
      .replace(/\s*\)\s*/g, ') ')
      .replace(/\s*;\s*/g, ';')
      .trim()
    setSql(formatted)
  }

  // ========== 结果表格相关函数 ==========

  // 获取列宽
  const getColumnWidth = (column: string) => columnWidths[column] || 150

  // 列宽拖动开始
  const handleResizeStart = useCallback((e: React.MouseEvent, column: string) => {
    e.preventDefault()
    e.stopPropagation()
    const currentWidth = columnWidths[column] || 150
    setResizing({ column, startX: e.clientX, startWidth: currentWidth })
  }, [columnWidths])

  // 列宽拖动中
  const handleResizeMove = useCallback((e: MouseEvent) => {
    if (!resizing) return
    const diff = e.clientX - resizing.startX
    const newWidth = Math.max(60, resizing.startWidth + diff)
    setColumnWidths(prev => ({ ...prev, [resizing.column]: newWidth }))
  }, [resizing])

  // 列宽拖动结束
  const handleResizeEnd = useCallback(() => {
    setResizing(null)
  }, [])

  // 添加全局鼠标事件监听
  useEffect(() => {
    if (resizing) {
      document.addEventListener('mousemove', handleResizeMove)
      document.addEventListener('mouseup', handleResizeEnd)
      return () => {
        document.removeEventListener('mousemove', handleResizeMove)
        document.removeEventListener('mouseup', handleResizeEnd)
      }
    }
  }, [resizing, handleResizeMove, handleResizeEnd])

  // 双击表头排序
  const handleSort = (column: string) => {
    if (sortColumn === column) {
      // 切换排序方向: asc -> desc -> null
      if (sortDirection === 'asc') {
        setSortDirection('desc')
      } else if (sortDirection === 'desc') {
        setSortDirection(null)
        setSortColumn(null)
      } else {
        setSortDirection('asc')
      }
    } else {
      setSortColumn(column)
      setSortDirection('asc')
    }
  }

  // 获取排序后的数据
  const getSortedData = () => {
    if (!result || !sortColumn || !sortDirection) return result

    const sortedRows = [...result.rows].sort((a, b) => {
      const aVal = a[sortColumn]
      const bVal = b[sortColumn]

      // 处理 null 值
      if (aVal === null && bVal === null) return 0
      if (aVal === null) return 1
      if (bVal === null) return -1

      // 数字比较
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return sortDirection === 'asc' ? aVal - bVal : bVal - aVal
      }

      // 字符串比较
      const aStr = String(aVal).toLowerCase()
      const bStr = String(bVal).toLowerCase()
      if (aStr < bStr) return sortDirection === 'asc' ? -1 : 1
      if (aStr > bStr) return sortDirection === 'asc' ? 1 : -1
      return 0
    })

    return { ...result, rows: sortedRows }
  }

  // 复制单元格数据
  const copyCell = (value: any, cellKey: string) => {
    const text = value === null ? 'NULL' : String(value)
    navigator.clipboard.writeText(text)
    setCopiedCell(cellKey)
    setTimeout(() => setCopiedCell(null), 1500)
  }

  // 获取显示的数据（排序后）
  const displayResult = getSortedData()

  // ========== 派生展示数据（只用于渲染） ==========

  const currentQueries = databases.filter(db => db.connectionId === currentDatabase?.connectionId)
  const statementKeyword = sql.trim().split(/\s+/)[0]?.toUpperCase() || ''

  // 最近一次执行的 SQL（用于消息面板）
  const lastExecutedSql = sqlHistory[0]?.sql ?? ''
  const lastExecutedSuccess = sqlHistory[0]?.success ?? true

  // 运行选中：仅当编辑器有非空选区时可用
  const hasSelection = (): boolean => {
    if (!editorRef.current) return false
    const selection = editorRef.current.getSelection()
    return !!selection && !selection.isEmpty()
  }

  // 运行选中：用显式区间执行（不改动 handleExecute 的逻辑）
  const handleExecuteSelection = async () => {
    if (!activeConnection || !currentDatabase) return
    const editor = editorRef.current
    if (!editor) return
    const selection = editor.getSelection()
    if (!selection || selection.isEmpty()) return

    let selectedSql = ''
    if (typeof editor.getModel().getValueInRange === 'function') {
      selectedSql = editor.getModel().getValueInRange(selection).trim()
    } else {
      const model = editor.getModel()
      const startPos = model.getPositionAt(model.getOffsetAt(selection.getStartPosition()))
      const endPos = model.getPositionAt(model.getOffsetAt(selection.getEndPosition()))
      selectedSql = model.getValueInRange({
        startLineNumber: startPos.lineNumber,
        startColumn: startPos.column,
        endLineNumber: endPos.lineNumber,
        endColumn: endPos.column,
      }).trim()
    }
    if (!selectedSql) return

    setLoading(true)
    setError(null)
    const startTime = Date.now()

    try {
      const execResult = await window.electronAPI.sqlite.query(
        activeConnection.id,
        currentDatabase.path,
        selectedSql
      )

      if (execResult.success) {
        setResult({
          columns: execResult.columns,
          rows: execResult.rows,
          executionTime: Date.now() - startTime,
          rowCount: execResult.rows.length,
        })
        setResultTab('result')
      } else {
        throw new Error(execResult.message || 'SQL 执行失败')
      }

      addSqlHistory({
        id: `hist_${Date.now()}`,
        sql: selectedSql,
        timestamp: new Date(),
        executionTime: Date.now() - startTime,
        success: true,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行失败')
      setResult(null)
      setResultTab('result')
      addSqlHistory({
        id: `hist_${Date.now()}`,
        sql: selectedSql,
        timestamp: new Date(),
        executionTime: Date.now() - startTime,
        success: false,
      })
    } finally {
      setLoading(false)
    }
  }

  // 复制结果（TSV，可直接粘贴到表格软件）
  const copyResultTsv = () => {
    if (!displayResult) return
    const header = displayResult.columns.join('\t')
    const body = displayResult.rows
      .map(row => displayResult.columns.map(col => (row[col] === null ? '' : String(row[col]))).join('\t'))
      .join('\n')
    navigator.clipboard.writeText(`${header}\n${body}`)
  }

  // 导出 CSV
  const exportResultCsv = () => {
    if (!displayResult) return
    const escape = (value: any) => {
      if (value === null || value === undefined) return ''
      const text = String(value)
      return /[",\n\r\t]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
    }
    const lines = [
      displayResult.columns.map(escape).join(','),
      ...displayResult.rows.map(row => displayResult.columns.map(col => escape(row[col])).join(',')),
    ]
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `query-result-${Date.now()}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  if (!activeConnection || !currentDatabase) {
    return (
      <div className="ed-shell">
        <EmptyState
          icon={Database}
          title={!activeConnection ? '还没有连接' : '请先打开一个数据库'}
          hint={
            !activeConnection
              ? '在「数据」页添加一个 SSH 服务器，或直接打开本地 SQLite 文件'
              : '在「数据」页的对象浏览器里打开一个数据库'
          }
          action={
            <button
              type="button"
              className="btn btn--sm btn--primary"
              onClick={() => useAppStore.getState().navigate('database')}
            >
              去数据页选择
            </button>
          }
        />
      </div>
    )
  }

  return (
    <>
    <div className="ed-shell">
      {/* ============ 顶部工具条 ============ */}
      <div className="ed-bar">
        <select
          className="ed-pick"
          value={activeConnection.id}
          onChange={(e) => setActiveConnectionId(e.target.value)}
          title="当前连接"
          aria-label="切换连接"
        >
          {connectionPool.connections.map((conn) => (
            <option key={conn.id} value={conn.id}>
              {conn.name} · {conn.host}
            </option>
          ))}
        </select>

        <ChevronRight size={12} className="ed-chev" />

        <select
          className="ed-pick ed-pick--db"
          value={currentDatabase.path}
          onChange={(e) => {
            const next = currentQueries.find(db => db.path === e.target.value)
            if (next) setCurrentDatabase(next)
          }}
          title={currentDatabase.path}
          aria-label="切换数据库"
        >
          {!currentQueries.some(db => db.path === currentDatabase.path) && (
            <option value={currentDatabase.path}>{currentDatabase.name}</option>
          )}
          {currentQueries.map((db) => (
            <option key={db.path} value={db.path}>
              {db.name}
            </option>
          ))}
        </select>

        <div className="ed-bar__sep" />

        <button
          type="button"
          className="ed-name ed-name--empty"
          onClick={() => setShowSaveDialog(true)}
          title="保存为命名查询"
        >
          <Save size={13} />
          <span className="ed-name__text">未命名查询</span>
        </button>

        {statementKeyword && <span className="ed-kw">{statementKeyword}</span>}

        <div className="ed-bar__spacer" />

        <span className="ed-size" title="Ctrl+= 放大 / Ctrl+- 缩小">
          {editorFontSize}px
        </span>

        <div className="ed-bar__sep" />

        <button
          type="button"
          className="btn btn--primary"
          onClick={handleExecute}
          disabled={loading}
          title="执行（Ctrl+Enter）"
        >
          {loading ? (
            <span className="spin" style={{ display: 'inline-flex' }}>
              <Play size={13} />
            </span>
          ) : (
            <Play size={13} />
          )}
          运行
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={handleExecuteSelection}
          disabled={loading || !hasSelection()}
          title="仅运行编辑器中选中的 SQL"
        >
          <Play size={13} />
          运行选中
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={formatSql}
          title="格式化 SQL"
        >
          格式化
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => setShowSaveDialog(true)}
          title="保存查询"
        >
          <Save size={13} />
          保存
        </button>

        {loading && (
          <button type="button" className="btn btn--danger btn--sm" disabled title="执行中，无法停止">
            <XCircle size={13} />
            停止
          </button>
        )}

        <div className="ed-bar__sep" />

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={exportResultCsv}
          disabled={!displayResult}
          title="把当前结果导出为 CSV"
        >
          <Table2 size={13} />
          导出
        </button>

        <button
          type="button"
          className={`icon-btn ${historyOpen ? 'is-on' : ''}`}
          onClick={() => setHistoryOpen(prev => !prev)}
          title={historyOpen ? '收起历史侧栏' : '展开历史侧栏'}
          aria-pressed={historyOpen}
        >
          <History size={15} />
        </button>
      </div>

      {/* ============ 主分栏：编辑器 + 结果 / 历史侧栏 ============ */}
      <div className="ed-split">
        <div className="ed-main">
          {/* 编辑器 */}
          <div className="ed-code">
            {editorLoadError ? (
              <div className="ed-degrade">
                <div className="ed-degrade__hint">
                  <AlertTriangle size={13} />
                  <span>代码编辑器加载失败，已切换到兼容模式</span>
                </div>
                <textarea
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  className="ed-degrade__ta"
                  style={{ fontSize: `${editorFontSize}px` }}
                  spellCheck={false}
                  placeholder="在此输入 SQL 语句..."
                />
              </div>
            ) : (
              <Editor
                height="100%"
                defaultLanguage="sql"
                value={sql}
                onChange={(value) => setSql(value || '')}
                onMount={(editor, monacoInstance) => {
                  editorRef.current = editor
                  monacoRef.current = monacoInstance
                  setEditorLoaded(true)
                  setEditorLoadError(false)

                  // 配置编辑器以增强 SQL 支持
                  monacoInstance.languages.setLanguageConfiguration('sql', {
                    wordPattern: /[a-zA-Z_][a-zA-Z0-9_]*/,
                    indentationRules: {
                      increaseIndentPattern: /\b(BEGIN|CASE|CREATE|INSERT|UPDATE|DELETE|SELECT)\b/i,
                      decreaseIndentPattern: /\b(END|COMMIT|ROLLBACK)\b/i
                    }
                  })

                  // 设置 SQL 智能提示
                  const disposable = setupSqlCompletion(monacoInstance)

                  // 清理函数
                  editor.onDidDispose(() => {
                    disposable?.dispose()
                  })
                }}
                loading={
                  <div className="ed-loading">
                    <span className="ed-loading__spin" />
                    <span>正在加载编辑器...</span>
                  </div>
                }
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFontSize,
                  lineNumbers: 'on',
                  roundedSelection: false,
                  scrollBeyondLastLine: false,
                  readOnly: false,
                  automaticLayout: true,
                  theme: theme === 'dark' ? 'vs-dark' : 'vs',
                  padding: { top: 8 },
                }}
              />
            )}
          </div>

          {/* 结果区 */}
          <div className="ed-result">
            <div className="ed-result__bar">
              <div className="ed-result__tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={resultTab === 'result'}
                  className={`ed-result__tab ${resultTab === 'result' ? 'is-on' : ''}`}
                  onClick={() => setResultTab('result')}
                >
                  <Table2 size={13} />
                  结果
                  {displayResult && <span className="ed-result__count">{displayResult.rows.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={resultTab === 'message'}
                  className={`ed-result__tab ${resultTab === 'message' ? 'is-on' : ''}`}
                  onClick={() => setResultTab('message')}
                >
                  <Terminal size={13} />
                  消息
                </button>
              </div>

              {result && (
                <span className="ed-result__meta">
                  <span className="ed-result__meta-sep">·</span>
                  <b>{displayResult?.rows.length ?? 0}</b> 行
                  <span className="ed-result__meta-sep">·</span>
                  {result.executionTime}ms
                  {sortColumn && sortDirection && (
                    <span className="ed-result__sort">
                      <span className="ed-result__meta-sep">·</span>
                      排序 {sortColumn} {sortDirection === 'asc' ? '↑' : '↓'}
                    </span>
                  )}
                </span>
              )}

              <div className="ed-result__actions">
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  onClick={copyResultTsv}
                  disabled={!displayResult}
                  title="复制结果（TSV）"
                >
                  <Copy size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  onClick={exportResultCsv}
                  disabled={!displayResult}
                  title="导出 CSV"
                >
                  <Table2 size={13} />
                </button>
              </div>
            </div>

            <div className="ed-result__body">
              {resultTab === 'message' ? (
                error ? (
                  <div className="ed-alert" role="alert">
                    <XCircle size={14} />
                    <span>{error}</span>
                  </div>
                ) : (
                  <div className="ed-msg">
                    <div className="ed-msg__row">
                      <span className="ed-msg__k">状态</span>
                      <span className="ed-msg__v">
                        {sqlHistory[0] ? (lastExecutedSuccess ? '执行成功' : '执行失败') : '尚未执行'}
                      </span>
                    </div>
                    <div className="ed-msg__row">
                      <span className="ed-msg__k">耗时</span>
                      <span className="ed-msg__v">
                        {result
                          ? `${result.executionTime} ms · 返回 ${displayResult?.rows.length ?? 0} 行`
                          : sqlHistory[0]
                            ? `${sqlHistory[0].executionTime} ms`
                            : '—'}
                      </span>
                    </div>
                    <div className="ed-msg__row">
                      <span className="ed-msg__k">数据库</span>
                      <span className="ed-msg__v">{currentDatabase.path}</span>
                    </div>
                    {lastExecutedSql && (
                      <pre className="ed-msg__sql">{lastExecutedSql}</pre>
                    )}
                  </div>
                )
              ) : error ? (
                <div className="ed-alert" role="alert">
                  <XCircle size={14} />
                  <span>{error}</span>
                </div>
              ) : displayResult ? (
                <table className="db-grid ed-grid">
                  <colgroup>
                    {displayResult.columns.map((col) => (
                      <col key={col} style={{ width: getColumnWidth(col), minWidth: '60px' }} />
                    ))}
                  </colgroup>
                  <thead>
                    <tr>
                      {displayResult.columns.map((col) => {
                        const isSorted = sortColumn === col
                        return (
                          <th key={col}>
                            <div className="db-grid__th" onClick={() => handleSort(col)} title="点击排序">
                              <span className="db-grid__th-name">{col}</span>
                              {isSorted && sortDirection ? (
                                <span className="db-grid__th-sort">{sortDirection === 'asc' ? '↑' : '↓'}</span>
                              ) : (
                                <span className="db-grid__th-sort" style={{ color: 'var(--fg-dim)', opacity: 0.5 }}>⇅</span>
                              )}
                              <div
                                className="db-grid__resize"
                                onMouseDown={(e) => handleResizeStart(e, col)}
                              />
                            </div>
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {displayResult.rows.map((row, idx) => (
                      <tr key={idx} className="db-grid__row">
                        {displayResult.columns.map((col) => {
                          const cellValue = row[col]
                          const tooltipContent = cellValue === null ? 'NULL' : String(cellValue)
                          const cellKey = `${idx}-${col}-${String(cellValue)}`
                          const isCopied = copiedCell === cellKey

                          return (
                            <td key={col} className="mono">
                              <Tooltip content={tooltipContent}>
                                <span className="ed-grid__cell">
                                  {cellValue === null ? (
                                    <em className="db-null">NULL</em>
                                  ) : (
                                    <span>{String(cellValue)}</span>
                                  )}
                                </span>
                              </Tooltip>
                              <button
                                type="button"
                                className="db-cell__copy"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  copyCell(cellValue, cellKey)
                                }}
                                title="复制"
                              >
                                {isCopied ? <Check size={11} /> : <Copy size={11} />}
                              </button>
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="db-empty-state">
                  <Table2 size={26} className="db-empty-state__icon" />
                  <p className="db-empty-state__title">执行 SQL 查看结果</p>
                  <p className="db-empty-state__hint">Ctrl+Enter 运行整段，或选中后点「运行选中」</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 历史 / 已保存侧栏 */}
        {historyOpen && (
          <aside className="ed-history" aria-label="查询历史与已保存查询">
            <div className="ed-history__tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeSidebar === 'history'}
                onClick={() => setActiveSidebar('history')}
                className={`ed-history__tab ${activeSidebar === 'history' ? 'is-on' : ''}`}
              >
                <History size={13} />
                历史记录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSidebar === 'saved'}
                onClick={() => setActiveSidebar('saved')}
                className={`ed-history__tab ${activeSidebar === 'saved' ? 'is-on' : ''}`}
              >
                <Clock size={13} />
                已保存
              </button>
            </div>

            <div className="ed-history__subhead">
              <span>{activeSidebar === 'history' ? '历史记录' : '已保存查询'}</span>
              <b>
                {activeSidebar === 'history' ? sqlHistory.length : savedQueries.length}
              </b>
              {activeSidebar === 'history' ? (
                sqlHistory.length > 0 && (
                  <button
                    type="button"
                    className="ed-history__clear"
                    onClick={() => {
                      if (confirm('确定要清空所有历史记录吗？')) {
                        clearSqlHistory()
                      }
                    }}
                    title="清空历史记录"
                  >
                    <Trash2 size={11} />
                    清空
                  </button>
                )
              ) : (
                savedQueries.length > 0 && (
                  <button
                    type="button"
                    className="ed-history__clear"
                    onClick={() => {
                      if (confirm('确定要清空所有保存的查询吗？')) {
                        clearSavedQueries()
                      }
                    }}
                    title="清空保存的查询"
                  >
                    <Trash2 size={11} />
                    清空
                  </button>
                )
              )}
            </div>

            <div className="ed-history__list">
              {activeSidebar === 'history' ? (
                sqlHistory.length === 0 ? (
                  <div className="ed-empty">
                    <History size={20} className="db-empty-state__icon" />
                    <span>暂无历史记录</span>
                  </div>
                ) : (
                  <div className="ed-history__group">
                    {sqlHistory.map((item) => (
                      <div key={item.id} className="ed-history__item">
                        <button
                          type="button"
                          className="ed-history__main"
                          onClick={() => loadQuery(item.sql)}
                          title={item.sql}
                        >
                          <span
                            className="ed-history__dot"
                            data-ok={item.success ? '1' : '0'}
                            aria-hidden="true"
                          />
                          <span className="ed-history__text">
                            <span className="ed-history__sql">{item.sql.slice(0, 60)}</span>
                            <span className="ed-history__meta">
                              {item.executionTime}ms · {item.timestamp.toLocaleTimeString()}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--xs ed-history__del"
                          onClick={() => removeSqlHistory(item.id)}
                          title="删除此记录"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )
              ) : savedQueries.length === 0 ? (
                <div className="ed-empty">
                  <Clock size={20} className="db-empty-state__icon" />
                  <span>暂无保存的查询</span>
                </div>
              ) : (
                <div className="ed-history__group">
                  {savedQueries.map((item) => (
                    <div key={item.name} className="ed-history__item">
                      <button
                        type="button"
                        className="ed-history__main"
                        onClick={() => loadQuery(item.sql)}
                        title={item.sql}
                      >
                        <span className="ed-history__text">
                          <span className="ed-history__name">{item.name}</span>
                          <span className="ed-history__meta">{item.sql.slice(0, 40)}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--xs ed-history__del"
                        onClick={() => removeSavedQuery(item.name)}
                        title="删除此查询"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>

    {/* Save Dialog */}
    {showSaveDialog && (
      <div className="modal" onClick={() => setShowSaveDialog(false)}>
        <div
          className="modal__panel"
          style={{ maxWidth: 380 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="modal__head">
            <h2 className="modal__title">保存查询</h2>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowSaveDialog(false)}
              title="关闭"
            >
              <XCircle size={14} />
            </button>
          </div>
          <div className="modal__body">
            <label className="form-field__label" htmlFor="sql-query-name">查询名称</label>
            <input
              id="sql-query-name"
              type="text"
              value={queryName}
              onChange={(e) => setQueryName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleSaveQuery() }}
              placeholder="例如: 活跃用户查询"
              className="input"
              autoFocus
            />
            <p className="form-field__hint">保存后可在右侧「已保存」中随时载入。</p>
          </div>
          <div className="modal__foot">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setShowSaveDialog(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSaveQuery}
              disabled={!queryName.trim()}
            >
              保存
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  )
}

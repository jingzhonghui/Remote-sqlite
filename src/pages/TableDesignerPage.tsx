import { useState, useEffect } from 'react'
import {
  Plus, Trash2, ArrowUp, ArrowDown, Key, Lock,
  Hash, Type, ToggleLeft, Save, Copy,
  X, Eye, Loader2, Database, Table2, FileSpreadsheet, AlertCircle,
  Braces
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import EmptyState from '../components/EmptyState'
import { basename } from '../utils/path'
import type { ColumnDefinition, ForeignKeyDefinition, IndexDefinition } from '../types'
import '../styles/designer.css'

const DATA_TYPES = [
  'INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC',
  'VARCHAR', 'CHAR', 'BOOLEAN', 'DATE', 'DATETIME',
  'DECIMAL', 'FLOAT', 'DOUBLE', 'SMALLINT', 'BIGINT'
]

/* ============================ 结构查看（只读） ============================ */

function TableStructureViewer({ tableName }: { tableName: string }) {
  const getActiveConnection = useAppStore(s => s.getActiveConnection)
  const currentDatabase = useAppStore(s => s.currentDatabase)
  const [columns, setColumns] = useState<any[]>([])
  const [indexes, setIndexes] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const conn = getActiveConnection()
    if (!conn || !currentDatabase) {
      setError('未连接数据库')
      setLoading(false)
      return
    }
    Promise.all([
      window.electronAPI.sqlite.getTableInfo(conn.id, currentDatabase.path, tableName),
      window.electronAPI.sqlite.getIndexes(conn.id, currentDatabase.path, tableName),
    ]).then(([infoRes, idxRes]) => {
      if (infoRes.success) {
        setColumns(infoRes.columns)
        setIndexes(idxRes.success ? idxRes.indexes : [])
      } else {
        setError(infoRes.message || '获取表结构失败')
      }
      setLoading(false)
    }).catch(e => {
      setError(e instanceof Error ? e.message : '未知错误')
      setLoading(false)
    })
  }, [tableName, getActiveConnection, currentDatabase])

  if (loading) {
    return (
      <div className="ds-view__center">
        <Loader2 className="w-4 h-4 spin" />加载表结构…
      </div>
    )
  }
  if (error) {
    return (
      <div className="ds-view__center">
        <AlertCircle className="w-4 h-4" />{error}
      </div>
    )
  }

  return (
    <div className="ds-view">
      <div className="ds-block">
        <div className="ds-block__head">
          <span className="ds-block__title">
            <Table2 className="w-3.5 h-3.5" />
            列定义
            <span className="ds-block__count">{columns.length}</span>
          </span>
        </div>
        <div className="ds-grid ds-grid--idx">
          <div className="ds-grid__head">
            <span>名称</span>
            <span>类型</span>
            <span className="ds-grid__c">主键 / 非空</span>
            <span className="ds-grid__c">默认值</span>
          </div>
          {columns.map((col) => (
            <div key={col.cid} className="ds-grid__row">
              <span className="ds-view__name ds-view__mono" title={col.name}>{col.name}</span>
              <span className="ds-view__name ds-view__mono">{col.type}</span>
              <span className="ds-grid__c">
                {col.pk
                  ? <span className="tag tag--live">PK</span>
                  : <span className="ds-view__dim">—</span>}
                {col.notnull
                  ? <span className="ds-view__ok ds-view__flag">NOT NULL</span>
                  : null}
              </span>
              <span className="ds-view__mono ds-grid__c">
                {col.dflt_value !== null && col.dflt_value !== undefined
                  ? col.dflt_value
                  : <span className="db-null">NULL</span>}
              </span>
            </div>
          ))}
          {columns.length === 0 && (
            <div className="ds-grid__row ds-grid__row--empty">暂无列</div>
          )}
        </div>
      </div>

      {indexes.length > 0 && (
        <div className="ds-block">
          <div className="ds-block__head">
            <span className="ds-block__title">
              <FileSpreadsheet className="w-3.5 h-3.5" />
              索引
              <span className="ds-block__count">{indexes.length}</span>
            </span>
          </div>
          <div className="ds-grid ds-grid--idx">
            <div className="ds-grid__head">
              <span>索引名</span>
              <span>列</span>
              <span className="ds-grid__c">唯一</span>
              <span />
            </div>
            {indexes.map((idx: any, i: number) => (
              <div key={i} className="ds-grid__row">
                <span className="ds-view__name ds-view__mono">{idx.name}</span>
                <span className="ds-view__name ds-view__mono">{idx.columns?.join(', ') || '—'}</span>
                <span className="ds-grid__c">
                  {idx.unique
                    ? <span className="ds-view__ok">唯一</span>
                    : <span className="ds-view__dim">—</span>}
                </span>
                <span />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================== 建表编辑器 ============================== */

function TableCreateEditor() {
  const getActiveConnection = useAppStore(s => s.getActiveConnection)
  const currentDatabase = useAppStore(s => s.currentDatabase)
  const addDatabase = useAppStore(s => s.addDatabase)
  const [tableName, setTableName] = useState('')
  const [columns, setColumns] = useState<ColumnDefinition[]>([
    { id: 'col_1', name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true, isAutoIncrement: true, isUnique: false },
  ])
  const [foreignKeys] = useState<ForeignKeyDefinition[]>([])
  const [indexes, setIndexes] = useState<IndexDefinition[]>([])
  const [ddlOpen, setDdlOpen] = useState(true)
  const [copied, setCopied] = useState(false)
  const [executing, setExecuting] = useState(false)

  const addColumn = () => {
    setColumns([...columns, {
      id: `col_${Date.now()}`, name: '', type: 'TEXT',
      nullable: true, isPrimaryKey: false, isAutoIncrement: false, isUnique: false,
    }])
  }

  const removeColumn = (id: string) => setColumns(columns.filter(c => c.id !== id))

  const updateColumn = (id: string, updates: Partial<ColumnDefinition>) => {
    setColumns(columns.map(c => c.id === id ? { ...c, ...updates } : c))
  }

  const moveColumn = (id: string, direction: 'up' | 'down') => {
    const idx = columns.findIndex(c => c.id === id)
    if (idx === -1) return
    if (direction === 'up' && idx === 0) return
    if (direction === 'down' && idx === columns.length - 1) return
    const arr = [...columns]
    const t = direction === 'up' ? idx - 1 : idx + 1
    ;[arr[idx], arr[t]] = [arr[t], arr[idx]]
    setColumns(arr)
  }

  const generateDDL = (): string => {
    if (!tableName || columns.length === 0) return ''
    const colDefs = columns.map(col => {
      let d = `  ${col.name} ${col.type}`
      if (col.isPrimaryKey) d += ' PRIMARY KEY'
      if (col.isAutoIncrement) d += ' AUTOINCREMENT'
      if (col.isUnique && !col.isPrimaryKey) d += ' UNIQUE'
      if (!col.nullable) d += ' NOT NULL'
      if (col.defaultValue) d += ` DEFAULT ${col.defaultValue}`
      return d
    })
    const fkDefs = foreignKeys.map(fk => `  FOREIGN KEY (${fk.column}) REFERENCES ${fk.refTable}(${fk.refColumn})`)
    return `CREATE TABLE ${tableName} (\n${[...colDefs, ...fkDefs].join(',\n')}\n);`
  }

  const handleExecute = async () => {
    const conn = getActiveConnection()
    if (!conn || !currentDatabase || !tableName.trim()) return
    const ddl = generateDDL()
    if (!ddl) return
    setExecuting(true)
    try {
      const result = await window.electronAPI.sqlite.execute(conn.id, currentDatabase.path, ddl)
      if (result.success) {
        alert(`表 "${tableName}" 创建成功`)
        // 刷新数据库表列表
        try {
          const tablesResult = await window.electronAPI.sqlite.getTables(conn.id, currentDatabase.path)
          if (tablesResult.success) {
            const dbName = basename(currentDatabase.path)
            addDatabase({
              // 保留 recordId 等元信息，否则左栏的停靠/记录关联会断
              ...currentDatabase,
              name: dbName,
              tables: tablesResult.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
              connectionId: conn.id,
            })
          }
        } catch (e) {
          console.error('刷新数据库表列表失败:', e)
        }
      } else {
        alert(`创建失败: ${result.message}`)
      }
    } catch (e) {
      alert(`创建失败: ${e instanceof Error ? e.message : '未知错误'}`)
    } finally {
      setExecuting(false)
    }
  }

  // 保存前的基础校验（仅用于提示，不阻断原有执行流程）
  const validationErrors: string[] = (() => {
    const errs: string[] = []
    if (!tableName.trim()) errs.push('表名不能为空')
    if (columns.length === 0) errs.push('至少需要一个列定义')
    const names = columns.map(c => c.name.trim()).filter(Boolean)
    if (names.length !== columns.length) errs.push('存在未命名的列')
    const dup = names.find((n, i) => names.indexOf(n) !== i)
    if (dup) errs.push(`列名重复：${dup}`)
    return errs
  })()

  const ddl = generateDDL()

  const copyDDL = async () => {
    try {
      await navigator.clipboard.writeText(ddl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    } catch {
      /* 剪贴板不可用时静默失败，保持原行为 */
    }
  }

  const dbLabel = currentDatabase ? basename(currentDatabase.path) : '未选择数据库'

  return (
    <div className="ds-root">
      {/* 顶部工具条 */}
      <div className="ds-bar">
        <input
          type="text"
          value={tableName}
          onChange={e => setTableName(e.target.value)}
          placeholder="输入表名"
          aria-label="表名"
          className="input ds-bar__name"
        />
        <span className="tag ds-bar__db" title={currentDatabase?.path}>
          <Database className="w-3 h-3" />
          {dbLabel}
        </span>
        <span className="ds-bar__spacer" />
        <div className="ds-bar__tools">
          <button type="button" onClick={() => setDdlOpen(v => !v)} className={`icon-btn${ddlOpen ? ' is-on' : ''}`} title={ddlOpen ? '隐藏 DDL 预览' : '显示 DDL 预览'} aria-pressed={ddlOpen}>
            <Braces className="w-3.5 h-3.5" />
          </button>
          <span className="ds-bar__sep" />
          <button type="button" onClick={() => setTableName('')} className="btn btn--ghost btn--sm" disabled={executing}>
            <X className="w-3.5 h-3.5" />
            取消
          </button>
          <button
            type="button"
            onClick={handleExecute}
            disabled={executing || validationErrors.length > 0}
            className="btn btn--primary btn--sm"
          >
            {executing ? <Loader2 className="w-3.5 h-3.5 spin" /> : <Save className="w-3.5 h-3.5" />}
            保存
          </button>
        </div>
      </div>

      {/* 校验提示 */}
      {validationErrors.length > 0 && (
        <div className="ds-alert ds-alert--error" role="alert">
          <AlertCircle className="w-3.5 h-3.5" />
          <div className="ds-alert__list">
            {validationErrors.map(msg => <span key={msg}>{msg}</span>)}
          </div>
        </div>
      )}

      {/* 主体分栏 */}
      <div className="ds-split">
        <div className="ds-main">
          {/* 列 */}
          <section className="ds-block">
            <div className="ds-block__head">
              <span className="ds-block__title">
                <Type className="w-3.5 h-3.5" />
                列
                <span className="ds-block__count">{columns.length}</span>
              </span>
              <span className="ds-block__grow" />
              <span className="ds-block__hint">列名与类型以等宽字体显示</span>
            </div>

            <div className="ds-grid">
              <div className="ds-grid__head">
                <span>列名</span>
                <span>类型</span>
                <span>默认值</span>
                <span className="ds-grid__c" title="主键">主键</span>
                <span className="ds-grid__c" title="自增">自增</span>
                <span className="ds-grid__c" title="非空">非空</span>
                <span className="ds-grid__c" title="唯一">唯一</span>
                <span className="ds-grid__c">删除</span>
                <span className="ds-grid__c">排序</span>
              </div>

              {columns.map((col, idx) => (
                <div key={col.id} className="ds-grid__row">
                  <input
                    type="text"
                    value={col.name}
                    onChange={e => updateColumn(col.id, { name: e.target.value })}
                    className="ds-cell ds-cell--mono"
                    placeholder="列名"
                    aria-label="列名"
                  />
                  <select
                    value={col.type}
                    onChange={e => updateColumn(col.id, { type: e.target.value })}
                    className="ds-cell select"
                    aria-label="类型"
                  >
                    {DATA_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <input
                    type="text"
                    value={col.defaultValue || ''}
                    onChange={e => updateColumn(col.id, { defaultValue: e.target.value })}
                    className="ds-cell ds-cell--mono"
                    placeholder="NULL"
                    aria-label="默认值"
                  />
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, { isPrimaryKey: !col.isPrimaryKey })}
                      className={`ds-toggle${col.isPrimaryKey ? ' is-on' : ''}`}
                      title="主键"
                      aria-pressed={col.isPrimaryKey}
                    >
                      <Key className="w-3.5 h-3.5" />
                    </button>
                  </span>
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, { isAutoIncrement: !col.isAutoIncrement })}
                      className={`ds-toggle${col.isAutoIncrement ? ' is-on' : ''}`}
                      disabled={!col.isPrimaryKey}
                      title="自增"
                      aria-pressed={col.isAutoIncrement}
                    >
                      <Hash className="w-3.5 h-3.5" />
                    </button>
                  </span>
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, { nullable: !col.nullable })}
                      className={`ds-toggle${!col.nullable ? ' is-on' : ''}`}
                      title="非空"
                      aria-pressed={!col.nullable}
                    >
                      <Lock className="w-3.5 h-3.5" />
                    </button>
                  </span>
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, { isUnique: !col.isUnique })}
                      className={`ds-toggle${col.isUnique ? ' is-on' : ''}`}
                      title="唯一"
                      aria-pressed={col.isUnique}
                    >
                      <ToggleLeft className="w-3.5 h-3.5" />
                    </button>
                  </span>
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => removeColumn(col.id)}
                      className="icon-btn icon-btn--danger"
                      title="删除列"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </span>
                  <span className="ds-grid__c">
                    <span className="ds-sort">
                      <button
                        type="button"
                        onClick={() => moveColumn(col.id, 'up')}
                        disabled={idx === 0}
                        className="ds-sort__btn"
                        title="上移"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveColumn(col.id, 'down')}
                        disabled={idx === columns.length - 1}
                        className="ds-sort__btn"
                        title="下移"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </span>
                  </span>
                </div>
              ))}

              {columns.length === 0 && (
                <div className="ds-grid__row ds-grid__row--empty">还没有列，先添加一列</div>
              )}

              <div className="ds-grid__foot">
                <button type="button" onClick={addColumn} className="ds-add">
                  <Plus className="w-3.5 h-3.5" />
                  添加列
                </button>
              </div>
            </div>
          </section>

          {/* 索引 */}
          <section className="ds-block">
            <div className="ds-block__head">
              <span className="ds-block__title">
                <Hash className="w-3.5 h-3.5" />
                索引
                <span className="ds-block__count">{indexes.length}</span>
              </span>
            </div>

            <div className="ds-grid ds-grid--idx">
              <div className="ds-grid__head">
                <span>索引名</span>
                <span>列（逗号分隔）</span>
                <span className="ds-grid__c">唯一</span>
                <span className="ds-grid__c">操作</span>
              </div>

              {indexes.map(idx => (
                <div key={idx.id} className="ds-grid__row">
                  <input
                    type="text"
                    value={idx.name}
                    onChange={e => setIndexes(indexes.map(i => i.id === idx.id ? { ...i, name: e.target.value } : i))}
                    placeholder="索引名"
                    aria-label="索引名"
                    className="ds-cell ds-cell--mono"
                  />
                  <span className="ds-cell ds-cell--mono ds-view__dim ds-cell--readonly">
                    {idx.columns.length ? idx.columns.join(', ') : '—'}
                  </span>
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => setIndexes(indexes.map(i => i.id === idx.id ? { ...i, unique: !i.unique } : i))}
                      className={`ds-toggle${idx.unique ? ' is-on' : ''}`}
                      title="唯一索引"
                      aria-pressed={idx.unique}
                    >
                      <ToggleLeft className="w-3.5 h-3.5" />
                    </button>
                  </span>
                  <span className="ds-grid__c">
                    <button
                      type="button"
                      onClick={() => setIndexes(indexes.filter(i => i.id !== idx.id))}
                      className="icon-btn icon-btn--danger"
                      title="删除索引"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </span>
                </div>
              ))}

              {indexes.length === 0 && (
                <div className="ds-grid__row ds-grid__row--empty">暂无索引定义</div>
              )}

              <div className="ds-grid__foot">
                <button
                  type="button"
                  onClick={() => setIndexes([...indexes, { id: `idx_${Date.now()}`, name: '', columns: [], unique: false }])}
                  className="ds-add"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加索引
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* DDL 常驻面板 */}
        {ddlOpen && (
          <aside className="ds-ddl" aria-label="DDL 预览">
            <div className="ds-ddl__head">
              <span className="ds-ddl__title">
                <Braces className="w-3.5 h-3.5" />
                DDL 预览
              </span>
              <span className="ds-ddl__grow" />
              <button
                type="button"
                onClick={copyDDL}
                className="icon-btn icon-btn--sm"
                title="复制 DDL"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              {copied && <span className="ds-ddl__copied">已复制</span>}
            </div>
            <pre className={`ds-ddl__code${ddl ? '' : ' ds-ddl__code--empty'}`}>
              {ddl || '-- 请输入表名并添加列定义'}
            </pre>
          </aside>
        )}
      </div>
    </div>
  )
}

/* ================================ 页面 ================================ */

export default function TableDesignerPage() {
  const {
    designerTabs,
    activeDesignerTabId,
    removeDesignerTab,
    setActiveDesignerTabId,
    addDesignerTab,
    currentDatabase,
    connectionPool,
    activeConnectionId,
  } = useAppStore()

  const activeConnection = connectionPool.connections.find(c => c.id === activeConnectionId)
  const activeTab = designerTabs.find(t => t.id === activeDesignerTabId)

  const handleNewTable = () => {
    addDesignerTab({
      id: `create_${Date.now()}`,
      mode: 'create',
      title: '新建表',
    })
  }

  const handleCloseTab = (tabId: string, e?: React.MouseEvent) => {
    e?.stopPropagation()
    removeDesignerTab(tabId)
  }

  if (!activeConnection) {
    return (
      <EmptyState
        icon={Database}
        title="还没有连接"
        hint="在「数据」页添加一个 SSH 服务器，或直接打开本地 SQLite 文件"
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
    )
  }

  if (!currentDatabase) {
    return (
      <EmptyState
        icon={Database}
        title="请先打开一个数据库"
        hint="在「数据」页的对象浏览器里打开一个数据库"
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
    )
  }

  return (
    <div className="ds-root">
      {/* Tab bar */}
      <div className="ds-tabs">
        {designerTabs.map(tab => {
          const isActive = activeDesignerTabId === tab.id
          return (
            <div
              key={tab.id}
              onClick={() => setActiveDesignerTabId(tab.id)}
              className={`ds-tab${isActive ? ' is-active' : ''}`}
            >
              {tab.mode === 'view' ? <Eye className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{tab.title}</span>
              <button
                type="button"
                onClick={e => handleCloseTab(tab.id, e)}
                className="icon-btn icon-btn--xs"
                title="关闭"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )
        })}
        <button
          type="button"
          onClick={handleNewTable}
          className="icon-btn icon-btn--sm ds-tabs__add"
          title="新建表"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Tab content */}
      <div className="ds-content">
        {activeTab ? (
          activeTab.mode === 'view' && activeTab.tableName ? (
            <TableStructureViewer key={activeTab.id} tableName={activeTab.tableName} />
          ) : (
            <TableCreateEditor key={activeTab.id} />
          )
        ) : (
          <div className="ds-empty">
            <Table2 className="w-16 h-16 ds-empty__icon" />
            <p className="ds-empty__title">可视化表设计器</p>
            <p className="ds-empty__hint">点击「+」新建表，或在数据页右键表名查看结构</p>
            <button type="button" onClick={handleNewTable} className="btn btn--primary btn--sm">
              <Plus className="w-3.5 h-3.5" />新建表
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
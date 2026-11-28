import { useEffect, useMemo, useState } from 'react'
import {
  Plus, Pencil, Trash2, Loader2, FolderOpen, X, Link2, Unlink,
  Activity, Database, Server, ArrowRight, ArrowLeft, RefreshCw, AlertCircle,
  CheckCircle2, FolderClosed,
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { LOCAL_CONNECTION_ID } from '../types'
import { basename, dirname } from '../utils/path'
import type { SSHConfig, DatabaseInfo, TableInfo } from '../types'
import '../styles/connection.css'

const ICON = 15
const STROKE = 1.6

type NoticeTone = 'ok' | 'error'
interface Notice {
  tone: NoticeTone
  text: string
}

const EMPTY_FORM: SSHConfig = {
  name: '',
  host: '',
  port: 22,
  username: '',
  authType: 'password',
  password: '',
  privateKey: '',
  passphrase: '',
}

const AUTH_LABEL: Record<SSHConfig['authType'], string> = {
  password: '密码',
  privateKey: '私钥',
}

const AUTH_OPTIONS: Array<{ value: SSHConfig['authType']; label: string }> = [
  { value: 'password', label: '密码' },
  { value: 'privateKey', label: '私钥' },
]

/** 详情面板当前选中的来源 */
type Selection =
  | { kind: 'local' }
  | { kind: 'server'; configId: string }
  | { kind: 'database'; connectionId: string; path: string }

function formatBytes(size?: number) {
  if (!size || size <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = size
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i += 1
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`
}

function formatCount(n: number) {
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export default function ConnectionPage() {
  const {
    savedConnections,
    addConnection,
    removeConnection,
    connectionPool,
    activeConnectionId,
    addToPool,
    removeFromPool,
    setActiveConnectionId,
    currentDatabase,
    databases,
    addDatabase,
    removeDatabase,
    setCurrentDatabase,
    updateDatabaseTables,
  } = useAppStore()

  const navigate = useAppStore((state) => state.navigate)

  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; action: 'test' | 'connect' | 'disconnect' } | null>(null)
  const [notices, setNotices] = useState<Record<string, Notice>>({})
  const [localBusy, setLocalBusy] = useState(false)
  const [formData, setFormData] = useState<SSHConfig>(EMPTY_FORM)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const sshConnections = connectionPool.connections.filter((c) => c.kind !== 'local')
  const connectedCount = sshConnections.filter((c) => c.status === 'connected').length
  const localDatabases = databases.filter((db) => db.connectionId === LOCAL_CONNECTION_ID)

  const setNotice = (id: string, notice: Notice | null) => {
    setNotices((prev) => {
      const next = { ...prev }
      if (notice) next[id] = notice
      else delete next[id]
      return next
    })
  }

  /** 根据 id 取当前选中的来源；来源被删除时回退 */
  const currentSelection = useMemo<Selection>(() => {
    if (!selection) {
      if (currentDatabase) {
        return { kind: 'database', connectionId: currentDatabase.connectionId, path: currentDatabase.path }
      }
      if (localDatabases.length > 0) {
        return { kind: 'database', connectionId: LOCAL_CONNECTION_ID, path: localDatabases[0].path }
      }
      if (savedConnections.length > 0 && savedConnections[0].id) {
        return { kind: 'server', configId: savedConnections[0].id }
      }
      return { kind: 'local' }
    }
    if (selection.kind === 'database') {
      const exists = databases.some(
        (db) => db.connectionId === selection.connectionId && db.path === selection.path,
      )
      if (exists) return selection
      return { kind: 'local' }
    }
    if (selection.kind === 'server') {
      const exists = savedConnections.some((c) => c.id === selection.configId)
      if (exists) return selection
      return { kind: 'local' }
    }
    return selection
  }, [selection, currentDatabase, databases, localDatabases, savedConnections])

  // 启动时校验上次打开的本地库，文件被移动或删除时给出明确提示
  useEffect(() => {
    const saved = useAppStore.getState().databases.filter((db) => db.connectionId === LOCAL_CONNECTION_ID)
    if (saved.length === 0) return
    let cancelled = false

    const refresh = async () => {
      for (const db of saved) {
        const result = await window.electronAPI.sqlite.getTables(LOCAL_CONNECTION_ID, db.path)
        if (cancelled) return
        if (result.success) {
          updateDatabaseTables(
            LOCAL_CONNECTION_ID,
            db.path,
            result.tables.map((name) => ({ name, columns: [], indexes: [], rowCount: undefined })),
          )
        } else {
          setNotice('local', { tone: 'error', text: `${db.name}：${result.message ?? '无法打开'}` })
        }
      }
    }

    refresh()
    return () => {
      cancelled = true
    }
  }, [updateDatabaseTables])

  useEffect(() => {
    if (!showForm) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowForm(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showForm])

  const openCreate = () => {
    setFormData(EMPTY_FORM)
    setEditingId(null)
    setShowForm(true)
  }

  const openEdit = (conn: SSHConfig) => {
    setFormData(conn)
    setEditingId(conn.id ?? null)
    setShowForm(true)
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (editingId) {
      useAppStore.getState().updateConnection(editingId, formData)
    } else {
      addConnection({ ...formData, id: `conn_${Date.now()}` })
    }
    setShowForm(false)
    setEditingId(null)
    setFormData(EMPTY_FORM)
  }

  const handleTest = async (conn: SSHConfig) => {
    if (!conn.id) return
    setBusy({ id: conn.id, action: 'test' })
    setNotice(conn.id, null)
    try {
      const result = await window.electronAPI.ssh.testConnection(conn)
      setNotice(conn.id, { tone: result.success ? 'ok' : 'error', text: result.message })
    } catch (error) {
      setNotice(conn.id, {
        tone: 'error',
        text: error instanceof Error ? error.message : '测试失败',
      })
    } finally {
      setBusy(null)
    }
  }

  const handleConnect = async (conn: SSHConfig) => {
    if (!conn.id) return
    setBusy({ id: conn.id, action: 'connect' })
    setNotice(conn.id, null)

    try {
      const result = await window.electronAPI.ssh.connect(conn)
      if (!result.success) {
        setNotice(conn.id, { tone: 'error', text: result.message || '连接失败' })
        return
      }

      addToPool({
        id: result.connectionId,
        configId: conn.id,
        kind: 'ssh',
        name: conn.name,
        host: conn.host,
        port: conn.port,
        username: conn.username,
        status: 'connected',
        connectedAt: new Date(),
      })
      setActiveConnectionId(result.connectionId)

      // 恢复该连接上次打开的数据库
      const savedDbs = useAppStore.getState().databases.filter((db) => db.connectionId === result.connectionId)
      let restored = 0
      for (const db of savedDbs) {
        const tablesResult = await window.electronAPI.sqlite.getTables(result.connectionId, db.path)
        if (tablesResult.success) {
          useAppStore.getState().addDatabase({
            ...db,
            tables: tablesResult.tables.map((name) => ({ name, columns: [], indexes: [], rowCount: undefined })),
          })
          restored += 1
        }
      }

      setNotice(conn.id, {
        tone: 'ok',
        text: restored > 0 ? `已连接，恢复了 ${restored} 个数据库` : '已连接',
      })
      setSelection({ kind: 'server', configId: conn.id })
    } catch (error) {
      setNotice(conn.id, {
        tone: 'error',
        text: error instanceof Error ? error.message : '连接失败',
      })
    } finally {
      setBusy(null)
    }
  }

  const handleDisconnect = async (conn: SSHConfig) => {
    if (!conn.id) return
    const poolConn = connectionPool.connections.find((c) => c.configId === conn.id)
    if (!poolConn) return

    setBusy({ id: conn.id, action: 'disconnect' })
    try {
      await removeFromPool(poolConn.id)
      setNotice(conn.id, null)
    } catch (error) {
      setNotice(conn.id, {
        tone: 'error',
        text: error instanceof Error ? error.message : '断开失败',
      })
    } finally {
      setBusy(null)
    }
  }

  const handleDelete = async (conn: SSHConfig) => {
    if (!conn.id) return
    const poolConn = connectionPool.connections.find((c) => c.configId === conn.id)
    const message = poolConn
      ? `「${conn.name}」正在使用中，删除配置会同时断开连接。继续？`
      : `删除「${conn.name}」的连接配置？`
    if (!window.confirm(message)) return
    await removeConnection(conn.id)
  }

  const handleOpenLocal = async () => {
    const picked = await window.electronAPI.file.openSqliteFile()
    if (!picked.success) return

    setLocalBusy(true)
    setNotice('local', null)
    const failures: string[] = []
    let opened = 0
    let lastPath: string | null = null

    for (const filePath of picked.paths) {
      const result = await window.electronAPI.sqlite.getTables(LOCAL_CONNECTION_ID, filePath)
      if (!result.success) {
        failures.push(`${basename(filePath)}：${result.message ?? '无法打开'}`)
        continue
      }
      addDatabase({
        path: filePath,
        name: basename(filePath),
        tables: result.tables.map((name) => ({ name, columns: [], indexes: [], rowCount: undefined })),
        connectionId: LOCAL_CONNECTION_ID,
      })
      opened += 1
      lastPath = filePath
    }

    setActiveConnectionId(LOCAL_CONNECTION_ID)
    setLocalBusy(false)

    if (lastPath) {
      setSelection({ kind: 'database', connectionId: LOCAL_CONNECTION_ID, path: lastPath })
    }
    if (failures.length > 0) {
      setNotice('local', { tone: 'error', text: failures.join('；') })
    } else if (opened > 0) {
      setNotice('local', { tone: 'ok', text: `已打开 ${opened} 个数据库` })
    }
  }

  const handleSelectDatabase = (db: DatabaseInfo) => {
    setCurrentDatabase(db)
    setActiveConnectionId(db.connectionId)
    setSelection({ kind: 'database', connectionId: db.connectionId, path: db.path })
  }

  const handleCloseDatabase = async (db: DatabaseInfo) => {
    removeDatabase(db.connectionId, db.path)
    if (db.connectionId === LOCAL_CONNECTION_ID) {
      try {
        await window.electronAPI.sqlite.closeLocal(db.path)
      } catch {
        // 关闭句柄失败不影响列表移除
      }
    }
  }

  const handleRefreshDatabase = async (db: DatabaseInfo) => {
    setRefreshing(true)
    try {
      const result = await window.electronAPI.sqlite.getTables(db.connectionId, db.path)
      if (result.success) {
        updateDatabaseTables(
          db.connectionId,
          db.path,
          result.tables.map((name) => ({ name, columns: [], indexes: [], rowCount: undefined })),
        )
      } else {
        setNotice('local', { tone: 'error', text: `${db.name}：${result.message ?? '刷新失败'}` })
      }
    } finally {
      setRefreshing(false)
    }
  }

  // ------------------------------ 左栏渲染 ------------------------------

  const renderLocalGroup = () => (
    <div className="src-group">
      <div className="src-group__head">
        <span className="src-group__label">本机</span>
        <span className="src-group__count mono">{localDatabases.length}</span>
      </div>

      {localDatabases.map((db) => {
        const selected =
          currentSelection.kind === 'database' &&
          currentSelection.connectionId === LOCAL_CONNECTION_ID &&
          currentSelection.path === db.path
        const isCurrent =
          currentDatabase?.path === db.path &&
          currentDatabase?.connectionId === LOCAL_CONNECTION_ID &&
          activeConnectionId === LOCAL_CONNECTION_ID
        return (
          <button
            type="button"
            key={db.path}
            className="src"
            data-selected={selected}
            onClick={() => handleSelectDatabase(db)}
            title={db.path}
          >
            <span className="src__glyph">
              <Database size={ICON} strokeWidth={STROKE} />
            </span>
            <span className="src__body">
              <span className="src__name">{db.name}</span>
              <span className="src__meta">{db.path}</span>
            </span>
            {isCurrent ? (
              <span className="src__badge src__badge--cur">当前</span>
            ) : (
              <span className="src__tables">{formatCount(db.tables.length)}</span>
            )}
          </button>
        )
      })}

      {localDatabases.length === 0 && <p className="src-empty">还没有打开本地库</p>}

      <button type="button" className="src-add" onClick={handleOpenLocal} disabled={localBusy}>
        {localBusy ? <Loader2 size={13} className="spin" /> : <Plus size={13} />}
        打开本地 .db
      </button>
    </div>
  )

  const renderRemoteGroup = () => (
    <div className="src-group">
      <div className="src-group__head">
        <span className="src-group__label">远程服务器</span>
        <span className="src-group__count mono">{savedConnections.length}</span>
      </div>

      {savedConnections.map((conn) => {
        const poolConn = connectionPool.connections.find((c) => c.configId === conn.id)
        const isConnected = poolConn?.status === 'connected'
        const notice = conn.id ? notices[conn.id] : undefined
        const isBusy = busy !== null && busy.id === conn.id
        const serverSelected = currentSelection.kind === 'server' && currentSelection.configId === conn.id
        const dbs = poolConn ? databases.filter((db) => db.connectionId === poolConn.id) : []

        return (
          <div className="src-server" key={conn.id}>
            <button
              type="button"
              className="src src--server"
              data-selected={serverSelected}
              onClick={() => conn.id && setSelection({ kind: 'server', configId: conn.id })}
              title={`${conn.username}@${conn.host}:${conn.port}`}
            >
              <span
                className="pulse"
                data-state={
                  isBusy ? 'busy' : isConnected ? 'on' : notice?.tone === 'error' ? 'bad' : 'off'
                }
              />
              <span className="src__body">
                <span className="src__name">{conn.name}</span>
                <span className="src__meta">
                  {conn.username}@{conn.host}:{conn.port}
                </span>
              </span>
              <span
                className={`src__badge ${
                  isConnected ? '' : notice?.tone === 'error' ? 'src__badge--bad' : 'src__badge--idle'
                }`}
              >
                {isBusy && busy?.action === 'connect'
                  ? '连接中'
                  : isConnected
                    ? '已连接'
                    : notice?.tone === 'error'
                      ? '失败'
                      : '未连接'}
              </span>
            </button>

            {isConnected && (
              <div className="src-children">
                {dbs.map((db) => {
                  const selected =
                    currentSelection.kind === 'database' &&
                    currentSelection.connectionId === db.connectionId &&
                    currentSelection.path === db.path
                  const isCurrent = currentDatabase?.path === db.path && currentDatabase?.connectionId === db.connectionId
                  return (
                    <button
                      type="button"
                      key={db.path}
                      className="src src--db"
                      data-selected={selected}
                      onClick={() => handleSelectDatabase(db)}
                      title={db.path}
                    >
                      <span className="src__branch" />
                      <span className="src__glyph">
                        <Database size={14} strokeWidth={STROKE} />
                      </span>
                      <span className="src__body">
                        <span className="src__name">{db.name}</span>
                        <span className="src__meta">
                          {dirname(db.path) || '/'} · {db.tables.length} 表
                        </span>
                      </span>
                      {isCurrent && <span className="src__badge src__badge--cur">当前</span>}
                    </button>
                  )
                })}
                {dbs.length === 0 && <p className="src-empty">还没有打开远端数据库</p>}
              </div>
            )}
          </div>
        )
      })}

      {savedConnections.length === 0 && <p className="src-empty">还没有添加服务器</p>}

      <button type="button" className="src-add" onClick={openCreate}>
        <Plus size={13} />
        新建 SSH 连接
      </button>
    </div>
  )

  // ------------------------------ 右栏渲染 ------------------------------

  const renderEmpty = () => (
    <div className="dt-empty">
      <FolderClosed size={26} strokeWidth={1.4} />
      <p className="dt-empty__title">选择左侧的来源</p>
      <p className="dt-empty__desc">
        打开一个本机 .db 文件，或先建立一个 SSH 连接再从服务器上打开数据库。
      </p>
      <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
        <button type="button" className="btn" onClick={handleOpenLocal} disabled={localBusy}>
          <FolderOpen size={ICON} strokeWidth={STROKE} />
          打开本地文件
        </button>
        <button type="button" className="btn btn--primary" onClick={openCreate}>
          <Plus size={ICON} strokeWidth={STROKE} />
          新建 SSH 连接
        </button>
      </div>
    </div>
  )

  const renderDatabaseDetail = (connectionId: string, path: string) => {
    const db = databases.find((d) => d.connectionId === connectionId && d.path === path)
    if (!db) return renderEmpty()

    const isLocal = connectionId === LOCAL_CONNECTION_ID
    const poolConn = connectionPool.connections.find((c) => c.id === connectionId)
    const isCurrent = currentDatabase?.path === db.path && currentDatabase?.connectionId === db.connectionId
    const withIndex = db.tables.filter((t: TableInfo) => (t.indexes?.length ?? 0) > 0).length

    return (
      <>
        <div className="dt-hero">
          <div className="dt-hero__glyph">
            <Database size={20} strokeWidth={STROKE} />
          </div>
          <div className="dt-hero__text">
            <h2 className="dt-hero__name">{db.name}</h2>
            <p className="dt-hero__path" title={db.path}>
              {db.path}
            </p>
          </div>
          <div className="dt-hero__actions">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => handleRefreshDatabase(db)}
              disabled={refreshing}
              title="刷新表结构"
            >
              {refreshing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} strokeWidth={STROKE} />}
              刷新
            </button>
            {!isCurrent && (
              <button type="button" className="btn btn--sm" onClick={() => handleSelectDatabase(db)}>
                设为当前
              </button>
            )}
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => {
                handleSelectDatabase(db)
                navigate?.('database')
              }}
            >
              打开数据浏览
              <ArrowRight size={14} strokeWidth={STROKE} />
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => handleCloseDatabase(db)}
              title="关闭数据库"
            >
              <X size={ICON} strokeWidth={STROKE} />
            </button>
          </div>
        </div>

        <div className="dt-metrics">
          <div className="dt-metric">
            <span className="dt-metric__label">来源</span>
            <span className="dt-metric__value">{isLocal ? '本机文件' : poolConn?.name ?? '远程'}</span>
            <span className="dt-metric__hint">{isLocal ? '无需网络' : 'SSH 隧道'}</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">表</span>
            <span className="dt-metric__value">{db.tables.length}</span>
            <span className="dt-metric__hint">{withIndex} 个带索引</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">大小</span>
            <span className="dt-metric__value">{formatBytes(db.size)}</span>
            <span className="dt-metric__hint">SQLite 3</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">状态</span>
            <span className="dt-metric__value">{isCurrent ? '当前' : '已打开'}</span>
            <span className="dt-metric__hint">{isLocal ? '本地句柄' : `已连接 · ${poolConn?.username ?? ''}`}</span>
          </div>
        </div>

        {notices.local && connectionId === LOCAL_CONNECTION_ID && (
          <div className="dt-alert">
            <span className="dt-alert__icon">
              <AlertCircle size={15} strokeWidth={STROKE} />
            </span>
            <div className="dt-alert__text">
              <span className="dt-alert__title">无法读取数据库</span>
              <span className="dt-alert__desc">{notices.local.text}</span>
            </div>
          </div>
        )}

        <section className="dt-section">
          <div className="dt-section__head">
            <h3 className="dt-section__title">表</h3>
            <span className="dt-section__count mono">{db.tables.length}</span>
            <span className="dt-section__spacer" />
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => handleRefreshDatabase(db)}>
              <RefreshCw size={12} strokeWidth={STROKE} />
              刷新结构
            </button>
          </div>

          {db.tables.length === 0 ? (
            <p className="src-empty">这个库还没有表</p>
          ) : (
            <div className="dt-tables">
              {db.tables.map((table) => (
                <button
                  type="button"
                  key={table.name}
                  className="dt-table"
                  title={table.name}
                  onClick={() => {
                    handleSelectDatabase(db)
                    navigate?.('database', { table: table.name })
                  }}
                >
                  <span className="dt-table__n">{table.name}</span>
                  <span className="dt-table__c">
                    {table.rowCount !== undefined ? formatCount(table.rowCount) : formatCount(table.columns?.length ?? 0)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </>
    )
  }

  const renderServerDetail = (configId: string) => {
    const conn = savedConnections.find((c) => c.id === configId)
    if (!conn) return renderEmpty()
    const poolConn = connectionPool.connections.find((c) => c.configId === configId)
    const isConnected = poolConn?.status === 'connected'
    const notice = notices[configId]
    const isBusy = busy !== null && busy.id === configId
    const dbs = poolConn ? databases.filter((db) => db.connectionId === poolConn.id) : []

    return (
      <>
        <div className="dt-hero">
          <div className="dt-hero__glyph" data-kind="ssh">
            <Server size={20} strokeWidth={STROKE} />
          </div>
          <div className="dt-hero__text">
            <h2 className="dt-hero__name">{conn.name}</h2>
            <p className="dt-hero__path">
              {conn.username}@{conn.host}:{conn.port}
            </p>
          </div>
          <div className="dt-hero__actions">
            {isConnected ? (
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => handleDisconnect(conn)}
                disabled={isBusy}
              >
                {isBusy && busy?.action === 'disconnect' ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Unlink size={14} strokeWidth={STROKE} />
                )}
                断开
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => handleConnect(conn)}
                disabled={isBusy}
              >
                {isBusy && busy?.action === 'connect' ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Link2 size={14} strokeWidth={STROKE} />
                )}
                {isBusy && busy?.action === 'connect' ? '连接中' : '连接'}
              </button>
            )}
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => handleTest(conn)}
              disabled={isBusy}
            >
              {isBusy && busy?.action === 'test' ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <Activity size={14} strokeWidth={STROKE} />
              )}
              测试
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => openEdit(conn)} title="编辑">
              <Pencil size={ICON} strokeWidth={STROKE} />
            </button>
            <button
              type="button"
              className="btn btn--danger btn--sm"
              onClick={() => handleDelete(conn)}
              title="删除"
            >
              <Trash2 size={ICON} strokeWidth={STROKE} />
            </button>
          </div>
        </div>

        <div className="dt-metrics">
          <div className="dt-metric">
            <span className="dt-metric__label">状态</span>
            <span className="dt-metric__value">{isConnected ? '已连接' : '未连接'}</span>
            <span className="dt-metric__hint">{isConnected ? '会话保持中' : '点击「连接」建立会话'}</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">数据库</span>
            <span className="dt-metric__value">{dbs.length}</span>
            <span className="dt-metric__hint">已打开</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">认证</span>
            <span className="dt-metric__value">{AUTH_LABEL[conn.authType]}</span>
            <span className="dt-metric__hint">{conn.authType === 'privateKey' ? 'OpenSSH / PEM' : '密码登录'}</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">端口</span>
            <span className="dt-metric__value">{conn.port}</span>
            <span className="dt-metric__hint">SSH</span>
          </div>
        </div>

        {notice && (
          <div className="dt-alert" data-tone={notice.tone}>
            <span className="dt-alert__icon">
              {notice.tone === 'ok' ? (
                <CheckCircle2 size={15} strokeWidth={STROKE} />
              ) : (
                <AlertCircle size={15} strokeWidth={STROKE} />
              )}
            </span>
            <div className="dt-alert__text">
              <span className="dt-alert__title">{notice.tone === 'ok' ? '操作成功' : '操作失败'}</span>
              <span className="dt-alert__desc">{notice.text}</span>
            </div>
          </div>
        )}

        <section className="dt-section">
          <div className="dt-section__head">
            <h3 className="dt-section__title">SSH 隧道</h3>
            <span className="dt-section__count mono">{isConnected ? '已认证' : '未建立'}</span>
          </div>
          <div className="tunnel">
            <div className="tunnel__node">
              <span className="tunnel__cap">本机</span>
              <span className="tunnel__val">RemoteSQLite</span>
            </div>
            <div className="tunnel__link">
              <span className="tunnel__line" />
              <span className="tunnel__proto">ssh2 · rustls</span>
            </div>
            <div className="tunnel__node tunnel__node--end">
              <span className="tunnel__cap">远端</span>
              <span className="tunnel__val">:{conn.port}</span>
            </div>
          </div>
          <dl className="kv">
            <div className="kv__row">
              <dt>身份</dt>
              <dd>{conn.username}</dd>
            </div>
            <div className="kv__row">
              <dt>认证</dt>
              <dd>{AUTH_LABEL[conn.authType]}</dd>
            </div>
            <div className="kv__row">
              <dt>主机</dt>
              <dd title={conn.host}>{conn.host}</dd>
            </div>
            <div className="kv__row">
              <dt>已打开库</dt>
              <dd>{dbs.length}</dd>
            </div>
          </dl>
        </section>

        {isConnected && (
          <section className="dt-section">
            <div className="dt-section__head">
              <h3 className="dt-section__title">远端数据库</h3>
              <span className="dt-section__count mono">{dbs.length}</span>
              <span className="dt-section__spacer" />
              <span className="src-empty" style={{ padding: 0 }}>
                在「数据浏览」中打开远端文件
              </span>
            </div>
            {dbs.length === 0 ? (
              <p className="src-empty">还没有打开远端数据库</p>
            ) : (
              <div className="dt-tables">
                {dbs.map((db) => (
                  <button
                    type="button"
                    key={db.path}
                    className="dt-table"
                    title={db.path}
                    onClick={() => handleSelectDatabase(db)}
                  >
                    <span className="dt-table__n">{db.name}</span>
                    <span className="dt-table__c">{db.tables.length} 表</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </>
    )
  }

  const renderLocalDetail = () => {
    const poolCount = localDatabases.length
    return (
      <>
        <div className="dt-hero">
          <div className="dt-hero__glyph">
            <FolderClosed size={20} strokeWidth={STROKE} />
          </div>
          <div className="dt-hero__text">
            <h2 className="dt-hero__name">本机文件</h2>
            <p className="dt-hero__path">直接从磁盘打开 SQLite 文件</p>
          </div>
          <div className="dt-hero__actions">
            <button type="button" className="btn btn--primary btn--sm" onClick={handleOpenLocal} disabled={localBusy}>
              {localBusy ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} strokeWidth={STROKE} />}
              打开本地 .db
            </button>
          </div>
        </div>

        <div className="dt-metrics">
          <div className="dt-metric">
            <span className="dt-metric__label">来源</span>
            <span className="dt-metric__value">本机文件</span>
            <span className="dt-metric__hint">无需网络</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">已打开</span>
            <span className="dt-metric__value">{poolCount}</span>
            <span className="dt-metric__hint">个数据库</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">表</span>
            <span className="dt-metric__value">
              {localDatabases.reduce((sum, db) => sum + db.tables.length, 0)}
            </span>
            <span className="dt-metric__hint">合计</span>
          </div>
          <div className="dt-metric">
            <span className="dt-metric__label">状态</span>
            <span className="dt-metric__value">就绪</span>
            <span className="dt-metric__hint">SQLite 3</span>
          </div>
        </div>

        {notices.local && (
          <div className="dt-alert" data-tone={notices.local.tone}>
            <span className="dt-alert__icon">
              {notices.local.tone === 'ok' ? (
                <CheckCircle2 size={15} strokeWidth={STROKE} />
              ) : (
                <AlertCircle size={15} strokeWidth={STROKE} />
              )}
            </span>
            <div className="dt-alert__text">
              <span className="dt-alert__desc">{notices.local.text}</span>
            </div>
          </div>
        )}

        <section className="dt-section">
          <div className="dt-section__head">
            <h3 className="dt-section__title">已打开的库</h3>
            <span className="dt-section__count mono">{localDatabases.length}</span>
          </div>
          {localDatabases.length === 0 ? (
            <div className="dt-empty" style={{ padding: '28px 20px' }}>
              <p className="dt-empty__title">还没有打开数据库</p>
              <p className="dt-empty__desc">选择本机的 .db 文件即可直接浏览，无需上传或转换。</p>
            </div>
          ) : (
            <div className="dt-tables">
              {localDatabases.map((db) => (
                <button
                  type="button"
                  key={db.path}
                  className="dt-table"
                  title={db.path}
                  onClick={() => handleSelectDatabase(db)}
                >
                  <span className="dt-table__n">{db.name}</span>
                  <span className="dt-table__c">{db.tables.length} 表</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </>
    )
  }

  const renderDetail = () => {
    if (currentSelection.kind === 'database') {
      return renderDatabaseDetail(currentSelection.connectionId, currentSelection.path)
    }
    if (currentSelection.kind === 'server') {
      return renderServerDetail(currentSelection.configId)
    }
    return renderLocalDetail()
  }

  return (
    <div className="screen" style={{ border: 0, borderRadius: 0 }}>
      <header className="screen__head conn-head" style={{ display: 'flex', alignItems: 'flex-end', flex: 'none' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p className="eyebrow">CONNECTIONS</p>
          <h1 className="screen__title" style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em' }}>
            连接
          </h1>
          <p className="screen__sub" style={{ marginTop: 5, fontSize: 12, color: 'var(--fg-muted)' }}>
            先连服务器，再从它上面打开库 —— {savedConnections.length} 台已保存 · {connectedCount} 个在线 ·{' '}
            {localDatabases.length} 个本地库
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flex: 'none' }}>
          <button type="button" className="btn" onClick={() => navigate('database')}>
            <ArrowLeft size={ICON} strokeWidth={STROKE} />
            返回数据页
          </button>
          <button type="button" className="btn" onClick={handleOpenLocal} disabled={localBusy}>
            {localBusy ? <Loader2 size={ICON} className="spin" /> : <FolderOpen size={ICON} strokeWidth={STROKE} />}
            打开本地文件
          </button>
          <button type="button" className="btn btn--primary" onClick={openCreate}>
            <Plus size={ICON} strokeWidth={STROKE} />
            新建连接
          </button>
        </div>
      </header>

      <div className="conn-body">
        <div className="conn-sources">
          <div className="src-scroll">
            {renderLocalGroup()}
            {renderRemoteGroup()}
          </div>
        </div>

        <div className="conn-detail">{databases.length === 0 && savedConnections.length === 0 && !selection ? renderEmpty() : renderDetail()}</div>
      </div>

      {showForm && (
        <div
          className="modal"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowForm(false)
          }}
        >
          <div className="modal__panel" role="dialog" aria-modal="true" style={{ width: 480 }}>
            <div className="modal__head">
              <h2 className="modal__title">{editingId ? '编辑连接' : '新建 SSH 连接'}</h2>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowForm(false)} title="关闭">
                <X size={ICON} strokeWidth={STROKE} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="modal__body conn-form">
                <div className="form-field">
                  <label className="form-label" htmlFor="conn-name">
                    名称
                  </label>
                  <input
                    id="conn-name"
                    className="input"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="生产服务器"
                    required
                  />
                </div>

                <div className="form-row">
                  <div className="form-field">
                    <label className="form-label" htmlFor="conn-host">
                      主机
                    </label>
                    <input
                      id="conn-host"
                      className="input"
                      value={formData.host}
                      onChange={(e) => setFormData({ ...formData, host: e.target.value })}
                      placeholder="10.0.0.12"
                      required
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label" htmlFor="conn-port">
                      端口
                    </label>
                    <input
                      id="conn-port"
                      className="input"
                      type="number"
                      value={formData.port}
                      onChange={(e) => setFormData({ ...formData, port: parseInt(e.target.value) || 22 })}
                      min={1}
                      max={65535}
                      required
                    />
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label" htmlFor="conn-user">
                    用户名
                  </label>
                  <input
                    id="conn-user"
                    className="input"
                    value={formData.username}
                    onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                    placeholder="root"
                    required
                  />
                </div>

                <div className="form-field">
                  <span className="form-label">认证方式</span>
                  <div className="seg" style={{ alignSelf: 'flex-start' }}>
                    {AUTH_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="seg__item"
                        data-active={formData.authType === option.value}
                        onClick={() => setFormData({ ...formData, authType: option.value })}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                {formData.authType === 'password' && (
                  <div className="form-field">
                    <label className="form-label" htmlFor="conn-password">
                      密码
                    </label>
                    <input
                      id="conn-password"
                      className="input"
                      type="password"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    />
                  </div>
                )}

                {formData.authType === 'privateKey' && (
                  <>
                    <div className="form-field">
                      <label className="form-label" htmlFor="conn-key">
                        私钥内容
                      </label>
                      <textarea
                        id="conn-key"
                        className="input"
                        style={{ height: 120, padding: '8px 9px', resize: 'vertical' }}
                        value={formData.privateKey}
                        onChange={(e) => setFormData({ ...formData, privateKey: e.target.value })}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label" htmlFor="conn-passphrase">
                        私钥口令
                      </label>
                      <input
                        id="conn-passphrase"
                        className="input"
                        type="password"
                        value={formData.passphrase}
                        onChange={(e) => setFormData({ ...formData, passphrase: e.target.value })}
                        placeholder="留空表示私钥未加密"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="modal__foot form-actions">
                <button type="button" className="btn" onClick={() => setShowForm(false)}>
                  取消
                </button>
                <button type="submit" className="btn btn--primary">
                  {editingId ? '保存' : '创建'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
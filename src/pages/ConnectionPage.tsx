import { useEffect, useState } from 'react'
import {
  Plus, Pencil, Trash2, Loader2, FolderOpen, X, Link2, Unlink,
  Activity, Database
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { LOCAL_CONNECTION_ID } from '../types'
import { basename } from '../utils/path'
import type { SSHConfig } from '../types'
import '../styles/connection.css'

const ICON = 15
const STROKE = 1.5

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
  agent: 'SSH Agent',
}

const AUTH_OPTIONS: Array<{ value: SSHConfig['authType']; label: string }> = [
  { value: 'password', label: '密码' },
  { value: 'privateKey', label: '私钥' },
  { value: 'agent', label: 'SSH Agent' },
]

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

  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; action: 'test' | 'connect' | 'disconnect' } | null>(null)
  const [notices, setNotices] = useState<Record<string, Notice>>({})
  const [localBusy, setLocalBusy] = useState(false)
  const [formData, setFormData] = useState<SSHConfig>(EMPTY_FORM)

  const sshConnections = connectionPool.connections.filter(c => c.kind !== 'local')
  const connectedCount = sshConnections.filter(c => c.status === 'connected').length
  const localDatabases = databases.filter(db => db.connectionId === LOCAL_CONNECTION_ID)

  const setNotice = (id: string, notice: Notice | null) => {
    setNotices(prev => {
      const next = { ...prev }
      if (notice) next[id] = notice
      else delete next[id]
      return next
    })
  }

  // 启动时校验上次打开的本地库，文件被移动或删除时给出明确提示
  useEffect(() => {
    const saved = useAppStore.getState().databases.filter(db => db.connectionId === LOCAL_CONNECTION_ID)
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
            result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined }))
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
      const savedDbs = useAppStore.getState().databases.filter(db => db.connectionId === result.connectionId)
      let restored = 0
      for (const db of savedDbs) {
        const tablesResult = await window.electronAPI.sqlite.getTables(result.connectionId, db.path)
        if (tablesResult.success) {
          useAppStore.getState().addDatabase({
            ...db,
            tables: tablesResult.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
          })
          restored += 1
        }
      }

      setNotice(conn.id, {
        tone: 'ok',
        text: restored > 0 ? `已连接，恢复了 ${restored} 个数据库` : '已连接',
      })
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
    const poolConn = connectionPool.connections.find(c => c.configId === conn.id)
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
    const poolConn = connectionPool.connections.find(c => c.configId === conn.id)
    const message = poolConn
      ? `「${conn.name}」正在使用中，删除配置会同时断开连接。继续？`
      : `删除「${conn.name}」的连接配置？`
    if (!window.confirm(message)) return
    await removeConnection(conn.id)
  }

  const handleActivate = (conn: SSHConfig) => {
    const poolConn = connectionPool.connections.find(c => c.configId === conn.id)
    if (poolConn) setActiveConnectionId(poolConn.id)
  }

  const handleOpenLocal = async () => {
    const picked = await window.electronAPI.file.openSqliteFile()
    if (!picked.success) return

    setLocalBusy(true)
    setNotice('local', null)
    const failures: string[] = []
    let opened = 0

    for (const filePath of picked.paths) {
      const result = await window.electronAPI.sqlite.getTables(LOCAL_CONNECTION_ID, filePath)
      if (!result.success) {
        failures.push(`${basename(filePath)}：${result.message ?? '无法打开'}`)
        continue
      }
      addDatabase({
        path: filePath,
        name: basename(filePath),
        tables: result.tables.map(name => ({ name, columns: [], indexes: [], rowCount: undefined })),
        connectionId: LOCAL_CONNECTION_ID,
      })
      opened += 1
    }

    setActiveConnectionId(LOCAL_CONNECTION_ID)
    setLocalBusy(false)

    if (failures.length > 0) {
      setNotice('local', { tone: 'error', text: failures.join('；') })
    } else if (opened > 0) {
      setNotice('local', { tone: 'ok', text: `已打开 ${opened} 个数据库` })
    }
  }

  const handleSelectDatabase = (db: typeof databases[number]) => {
    setCurrentDatabase(db)
    setActiveConnectionId(db.connectionId)
  }

  const handleCloseDatabase = async (db: typeof databases[number]) => {
    removeDatabase(db.connectionId, db.path)
    if (db.connectionId === LOCAL_CONNECTION_ID) {
      try {
        await window.electronAPI.sqlite.closeLocal(db.path)
      } catch {
        // 关闭句柄失败不影响列表移除
      }
    }
  }

  const sourceLabel = (connectionId: string) => {
    if (connectionId === LOCAL_CONNECTION_ID) return '本地'
    const conn = connectionPool.connections.find(c => c.id === connectionId)
    return conn ? conn.name : '离线'
  }

  const connectionDatabaseCount = (configId: string) => {
    const poolConn = connectionPool.connections.find(c => c.configId === configId)
    if (!poolConn) return 0
    return databases.filter(db => db.connectionId === poolConn.id).length
  }

  return (
    <div className="conn-page">
      <header className="cn-header">
        <div className="cn-header-inner">
          <div>
            <h1 className="cn-title">连接</h1>
            <p className="cn-subtitle">
              {savedConnections.length} 台服务器 · {connectedCount} 个已连接 · {localDatabases.length} 个本地库
            </p>
          </div>
          <div className="cn-header-actions">
            <button type="button" className="cn-btn cn-btn-ghost" onClick={handleOpenLocal} disabled={localBusy}>
              {localBusy
                ? <Loader2 size={ICON} strokeWidth={STROKE} className="animate-spin" />
                : <FolderOpen size={ICON} strokeWidth={STROKE} />}
              打开本地文件
            </button>
            <button type="button" className="cn-btn cn-btn-primary" onClick={openCreate}>
              <Plus size={ICON} strokeWidth={STROKE} />
              新建 SSH 连接
            </button>
          </div>
        </div>
      </header>

      <div className="cn-body">
        <div className="cn-inner">
          <section>
            <div className="cn-section-head">
              <h2 className="cn-section-title">已打开的数据库</h2>
              <span className="cn-count">{databases.length}</span>
            </div>

            <div className="cn-list">
              {databases.length === 0 ? (
                <div className="cn-empty">
                  <p className="cn-empty-title">还没有打开数据库</p>
                  <p className="cn-empty-sub">打开本机的 .db 文件，或连接服务器后从远端打开</p>
                  <div className="cn-empty-actions">
                    <button type="button" className="cn-btn cn-btn-ghost" onClick={handleOpenLocal} disabled={localBusy}>
                      <FolderOpen size={ICON} strokeWidth={STROKE} />
                      选择文件
                    </button>
                  </div>
                </div>
              ) : (
                databases.map(db => {
                  const isCurrent = currentDatabase?.path === db.path
                    && currentDatabase?.connectionId === db.connectionId
                    && db.connectionId === activeConnectionId
                  return (
                    <div className="cn-row cn-row-db" key={`${db.connectionId}-${db.path}`} data-active={isCurrent}>
                      <button
                        type="button"
                        className="cn-row-main cn-row-hit"
                        onClick={() => handleSelectDatabase(db)}
                        title="设为当前数据库"
                      >
                        <span className="cn-row-title">
                          <Database size={ICON} strokeWidth={STROKE} className="cn-row-icon" />
                          <span className="cn-row-name">{db.name}</span>
                          {isCurrent && <span className="cn-current">当前</span>}
                        </span>
                        <span className="cn-row-meta" title={db.path}>{db.path}</span>
                      </button>

                      <span className="cn-row-tables">{db.tables.length} 表</span>
                      <span className="cn-row-source">{sourceLabel(db.connectionId)}</span>

                      <button
                        type="button"
                        className="cn-icon-btn"
                        data-tone="danger"
                        onClick={() => handleCloseDatabase(db)}
                        title="关闭数据库"
                      >
                        <X size={ICON} strokeWidth={STROKE} />
                      </button>
                    </div>
                  )
                })
              )}
            </div>

            {notices.local && (
              <div className="cn-notice" data-tone={notices.local.tone}>{notices.local.text}</div>
            )}
          </section>

          <section>
            <div className="cn-section-head">
              <h2 className="cn-section-title">SSH 服务器</h2>
              <span className="cn-count">{savedConnections.length}</span>
            </div>

            <div className="cn-list">
              {savedConnections.length === 0 ? (
                <div className="cn-empty">
                  <p className="cn-empty-title">还没有添加服务器</p>
                  <p className="cn-empty-sub">填好主机、账号和认证方式即可通过 SSH 直接读写远端数据库</p>
                  <div className="cn-empty-actions">
                    <button type="button" className="cn-btn cn-btn-primary" onClick={openCreate}>
                      <Plus size={ICON} strokeWidth={STROKE} />
                      新建 SSH 连接
                    </button>
                  </div>
                </div>
              ) : (
                savedConnections.map(conn => {
                  const poolConn = connectionPool.connections.find(c => c.configId === conn.id)
                  const status = poolConn?.status ?? 'disconnected'
                  const isConnected = status === 'connected'
                  const isActive = !!poolConn && activeConnectionId === poolConn.id
                  const isBusy = busy !== null && busy.id === conn.id
                  const notice = conn.id ? notices[conn.id] : undefined
                  const dbCount = connectionDatabaseCount(conn.id!)

                  return (
                    <div className="cn-row" key={conn.id} data-active={isActive}>
                      <span className="cn-dot" data-state={status} />

                      <div className="cn-row-main">
                        <div className="cn-row-title">
                          <span className="cn-row-name">{conn.name}</span>
                          {isActive && <span className="cn-current">当前</span>}
                        </div>
                        <div className="cn-row-meta">
                          {conn.username}@{conn.host}:{conn.port} · {AUTH_LABEL[conn.authType]}
                          {dbCount > 0 ? ` · ${dbCount} 个库` : ''}
                        </div>
                        {notice && (
                          <div className="cn-notice" data-tone={notice.tone}>{notice.text}</div>
                        )}
                      </div>

                      <div className="cn-row-actions">
                        {isConnected ? (
                          <>
                            {!isActive && (
                              <button type="button" className="cn-btn cn-btn-text" onClick={() => handleActivate(conn)}>
                                切换
                              </button>
                            )}
                            <button
                              type="button"
                              className="cn-icon-btn"
                              onClick={() => handleDisconnect(conn)}
                              disabled={isBusy}
                              title="断开连接"
                            >
                              {isBusy && busy?.action === 'disconnect'
                                ? <Loader2 size={ICON} strokeWidth={STROKE} className="animate-spin" />
                                : <Unlink size={ICON} strokeWidth={STROKE} />}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="cn-btn cn-btn-ghost"
                            onClick={() => handleConnect(conn)}
                            disabled={isBusy}
                          >
                            {isBusy && busy?.action === 'connect'
                              ? <Loader2 size={ICON} strokeWidth={STROKE} className="animate-spin" />
                              : <Link2 size={ICON} strokeWidth={STROKE} />}
                            {isBusy && busy?.action === 'connect' ? '连接中' : '连接'}
                          </button>
                        )}

                        <button
                          type="button"
                          className="cn-icon-btn"
                          onClick={() => handleTest(conn)}
                          disabled={isBusy}
                          title="测试连接"
                        >
                          {isBusy && busy?.action === 'test'
                            ? <Loader2 size={ICON} strokeWidth={STROKE} className="animate-spin" />
                            : <Activity size={ICON} strokeWidth={STROKE} />}
                        </button>
                        <button
                          type="button"
                          className="cn-icon-btn"
                          onClick={() => openEdit(conn)}
                          title="编辑"
                        >
                          <Pencil size={ICON} strokeWidth={STROKE} />
                        </button>
                        <button
                          type="button"
                          className="cn-icon-btn"
                          data-tone="danger"
                          onClick={() => handleDelete(conn)}
                          title="删除"
                        >
                          <Trash2 size={ICON} strokeWidth={STROKE} />
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </section>
        </div>
      </div>

      {showForm && (
        <div
          className="cn-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowForm(false)
          }}
        >
          <div className="cn-modal" role="dialog" aria-modal="true">
            <div className="cn-modal-head">
              <h2 className="cn-modal-title">{editingId ? '编辑连接' : '新建 SSH 连接'}</h2>
              <button type="button" className="cn-icon-btn" onClick={() => setShowForm(false)} title="关闭">
                <X size={ICON} strokeWidth={STROKE} />
              </button>
            </div>

            <form onSubmit={handleSubmit} style={{ display: 'contents' }}>
              <div className="cn-modal-body">
                <div>
                  <label className="cn-label" htmlFor="conn-name">名称</label>
                  <input
                    id="conn-name"
                    className="cn-input"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="生产服务器"
                    required
                  />
                </div>

                <div className="cn-field-grid">
                  <div>
                    <label className="cn-label" htmlFor="conn-host">主机</label>
                    <input
                      id="conn-host"
                      className="cn-input"
                      value={formData.host}
                      onChange={(e) => setFormData({ ...formData, host: e.target.value })}
                      placeholder="10.0.0.12"
                      required
                    />
                  </div>
                  <div>
                    <label className="cn-label" htmlFor="conn-port">端口</label>
                    <input
                      id="conn-port"
                      className="cn-input"
                      type="number"
                      value={formData.port}
                      onChange={(e) => setFormData({ ...formData, port: parseInt(e.target.value) })}
                      min={1}
                      max={65535}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="cn-label" htmlFor="conn-user">用户名</label>
                  <input
                    id="conn-user"
                    className="cn-input"
                    value={formData.username}
                    onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                    placeholder="root"
                    required
                  />
                </div>

                <div>
                  <span className="cn-label">认证方式</span>
                  <div className="cn-segment">
                    {AUTH_OPTIONS.map(option => (
                      <button
                        key={option.value}
                        type="button"
                        data-selected={formData.authType === option.value}
                        onClick={() => setFormData({ ...formData, authType: option.value })}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                {formData.authType === 'password' && (
                  <div>
                    <label className="cn-label" htmlFor="conn-password">密码</label>
                    <input
                      id="conn-password"
                      className="cn-input"
                      type="password"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    />
                  </div>
                )}

                {formData.authType === 'privateKey' && (
                  <>
                    <div>
                      <label className="cn-label" htmlFor="conn-key">私钥内容</label>
                      <textarea
                        id="conn-key"
                        className="cn-input cn-textarea"
                        value={formData.privateKey}
                        onChange={(e) => setFormData({ ...formData, privateKey: e.target.value })}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                      />
                    </div>
                    <div>
                      <label className="cn-label" htmlFor="conn-passphrase">私钥口令</label>
                      <input
                        id="conn-passphrase"
                        className="cn-input"
                        type="password"
                        value={formData.passphrase}
                        onChange={(e) => setFormData({ ...formData, passphrase: e.target.value })}
                        placeholder="留空表示私钥未加密"
                      />
                    </div>
                  </>
                )}

                {formData.authType === 'agent' && (
                  <p className="cn-empty-sub">
                    使用系统 SSH Agent 中的密钥认证，需要本机已启动 ssh-agent 并添加私钥
                  </p>
                )}
              </div>

              <div className="cn-modal-foot">
                <button type="button" className="cn-btn cn-btn-ghost" onClick={() => setShowForm(false)}>
                  取消
                </button>
                <button type="submit" className="cn-btn cn-btn-primary">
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

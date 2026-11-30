import { useEffect, useState } from 'react'
import {
  FileSpreadsheet,
  FolderOpen,
  HardDrive,
  Loader2,
  Server,
  X,
} from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { basename } from '../utils/path'
import type { ConnectionRecord, SSHConfig } from '../types'

type Kind = 'local' | 'ssh'

const EMPTY_SSH: SSHConfig = {
  name: '',
  host: '',
  port: 22,
  username: '',
  authType: 'password',
  password: '',
  privateKey: '',
  passphrase: '',
}

const AUTH_OPTIONS: Array<{ value: SSHConfig['authType']; label: string }> = [
  { value: 'password', label: '密码' },
  { value: 'privateKey', label: '私钥' },
]

interface NewConnectionDialogProps {
  open: boolean
  onClose: () => void
  /** create 新建（默认）；edit 编辑已有记录 */
  mode?: 'create' | 'edit'
  /** 编辑模式下的原始记录，仅 mode='edit' 时使用 */
  initialRecord?: ConnectionRecord | null
  /**
   * 新建保存成功后回调。existed=true 表示该本地文件已有同名记录，未新建。
   */
  onSaved?: (record: ConnectionRecord, existed: boolean) => void
  /** 编辑模式保存成功后回调 */
  onUpdated?: (record: ConnectionRecord) => void
}

/**
 * 新建 / 编辑连接：左侧选连接类型，右侧填对应信息。
 * 一条记录 = 一个库：本地选 .db 文件，远程填服务器信息 + 远端 .db 路径。
 * 编辑模式复用同一表单，但禁止切换连接类型，且记录 id 保持不变。
 */
export default function NewConnectionDialog({
  open,
  onClose,
  mode = 'create',
  initialRecord = null,
  onSaved,
  onUpdated,
}: NewConnectionDialogProps) {
  const isEdit = mode === 'edit' && initialRecord !== null
  const [kind, setKind] = useState<Kind>('local')
  const [name, setName] = useState('')
  const [localPath, setLocalPath] = useState('')
  const [ssh, setSsh] = useState<SSHConfig>(EMPTY_SSH)
  const [dbPath, setDbPath] = useState('')
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const disabled = busy !== null

  useEffect(() => {
    if (!open) return
    if (mode === 'edit' && initialRecord) {
      // 编辑：按记录预填，避免残留上一条记录的数据
      setKind(initialRecord.kind)
      setName(initialRecord.name)
      setLocalPath(initialRecord.path ?? '')
      setSsh(initialRecord.ssh ? { ...initialRecord.ssh } : { ...EMPTY_SSH })
      setDbPath(initialRecord.dbPath ?? '')
    } else {
      setKind('local')
      setName('')
      setLocalPath('')
      setSsh({ ...EMPTY_SSH })
      setDbPath('')
    }
    setBusy(null)
    setError('')
    setNotice('')
  }, [open, mode, initialRecord])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !disabled) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, disabled, onClose])

  if (!open) return null

  const switchKind = (next: Kind) => {
    if (isEdit) return
    setKind(next)
    setError('')
    setNotice('')
  }

  const pickLocalFile = async () => {
    const picked = await window.electronAPI.file.openSqliteFile()
    if (!picked.success || picked.paths.length === 0) return
    const path = picked.paths[0]
    setLocalPath(path)
    // 名称没填过就跟着文件名走，填过则保留用户输入
    if (!name.trim()) setName(basename(path))
    setError('')
  }

  const validateSsh = (): string => {
    if (!name.trim()) return '请填写连接名称'
    if (!ssh.host.trim()) return '请填写主机地址'
    if (!ssh.username.trim()) return '请填写用户名'
    if (ssh.authType === 'password' && !ssh.password) return '请填写密码'
    if (ssh.authType === 'privateKey' && !ssh.privateKey?.trim()) return '请填写私钥内容'
    return ''
  }

  const handleTest = async () => {
    const message = validateSsh()
    if (message) {
      setError(message)
      return
    }
    setError('')
    setNotice('')
    setBusy('test')
    try {
      const result = await window.electronAPI.ssh.testConnection(ssh)
      if (result.success) setNotice(result.message || '连接成功')
      else setError(result.message || '连接失败')
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试失败')
    } finally {
      setBusy(null)
    }
  }

  const submit = () => {
    const store = useAppStore.getState()
    const trimmedName = name.trim()

    // ---------------- 编辑：原地更新记录，id / createdAt 不变 ----------------
    if (mode === 'edit' && initialRecord) {
      if (initialRecord.kind === 'local') {
        if (!localPath.trim()) {
          setError('请选择 SQLite 文件')
          return
        }
        if (!trimmedName) {
          setError('请填写连接名称')
          return
        }
        const path = localPath.trim()
        const dup = store.connectionRecords.find(
          (r) => r.id !== initialRecord.id && r.kind === 'local' && r.path === path,
        )
        if (dup) {
          setError(`已存在指向该文件的连接「${dup.name}」`)
          return
        }
        const next: ConnectionRecord = { ...initialRecord, name: trimmedName, path }
        store.updateConnectionRecord(initialRecord.id, { name: next.name, path: next.path })
        onUpdated?.(next)
        onClose()
        return
      }

      const message = validateSsh()
      if (message) {
        setError(message)
        return
      }
      setBusy('save')
      const config: SSHConfig = { ...ssh, id: initialRecord.id, name: trimmedName }
      const next: ConnectionRecord = {
        ...initialRecord,
        name: trimmedName,
        ssh: config,
        dbPath: dbPath.trim() || undefined,
      }
      store.updateConnectionRecord(initialRecord.id, {
        name: next.name,
        ssh: next.ssh,
        dbPath: next.dbPath,
      })
      setBusy(null)
      onUpdated?.(next)
      onClose()
      return
    }

    // ---------------- 新建 ----------------
    if (kind === 'local') {
      if (!localPath.trim()) {
        setError('请选择 SQLite 文件')
        return
      }
      if (!trimmedName) {
        setError('请填写连接名称')
        return
      }
      const existed = store.connectionRecords.find(
        (r) => r.kind === 'local' && r.path === localPath.trim(),
      )
      if (existed) {
        onSaved?.(existed, true)
        onClose()
        return
      }
      const record: ConnectionRecord = {
        id: `local_${Date.now()}`,
        kind: 'local',
        name: trimmedName,
        path: localPath.trim(),
        createdAt: Date.now(),
      }
      store.addConnectionRecord(record)
      onSaved?.(record, false)
      onClose()
      return
    }

    const message = validateSsh()
    if (message) {
      setError(message)
      return
    }
    setBusy('save')
    const id = `conn_${Date.now()}`
    const config: SSHConfig = { ...ssh, id, name: trimmedName }
    const record: ConnectionRecord = {
      id,
      kind: 'ssh',
      name: trimmedName,
      ssh: config,
      dbPath: dbPath.trim() || undefined,
      createdAt: Date.now(),
    }
    store.addConnectionRecord(record)
    setBusy(null)
    onSaved?.(record, false)
    onClose()
  }

  return (
    <div
      className="modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !disabled) onClose()
      }}
    >
      <div
        className="modal__panel conn-new"
        role="dialog"
        aria-modal="true"
        style={{ width: 760, maxWidth: 760 }}
        data-testid="new-connection"
      >
        <div className="modal__head">
          <h2 className="modal__title">{isEdit ? '编辑连接' : '新建连接'}</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} title="关闭" disabled={disabled}>
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <div className="conn-new__body">
          {/* 左：连接类型 */}
          <aside className="conn-new__types" aria-label="连接类型">
            <button
              type="button"
              className="conn-type"
              data-active={kind === 'local'}
              data-testid="pick-local"
              onClick={() => switchKind('local')}
              disabled={isEdit}
              title={isEdit ? '连接类型不可更改' : undefined}
            >
              <span className="conn-type__icon">
                <HardDrive size={17} strokeWidth={1.6} />
              </span>
              <span className="conn-type__text">
                <span className="conn-type__title">本地 SQLite</span>
                <span className="conn-type__desc">本机的 .db 文件</span>
              </span>
            </button>

            <button
              type="button"
              className="conn-type"
              data-active={kind === 'ssh'}
              data-testid="pick-ssh"
              onClick={() => switchKind('ssh')}
              disabled={isEdit}
              title={isEdit ? '连接类型不可更改' : undefined}
            >
              <span className="conn-type__icon">
                <Server size={17} strokeWidth={1.6} />
              </span>
              <span className="conn-type__text">
                <span className="conn-type__title">SSH 远程</span>
                <span className="conn-type__desc">服务器上的 .db 文件</span>
              </span>
            </button>
            {isEdit && <p className="conn-new__type-hint">连接类型不可更改</p>}
          </aside>

          {/* 右：按类型切换的表单 */}
          <div className="conn-new__main">
            <form
              className="conn-new__form conn-form"
              onSubmit={(event) => {
                event.preventDefault()
                submit()
              }}
            >
              {kind === 'local' ? (
                <>
                  <div className="form-field">
                    <label className="form-label" htmlFor="local-name">
                      连接名称
                    </label>
                    <input
                      id="local-name"
                      className="input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="test.db"
                      autoFocus
                    />
                  </div>

                  <div className="form-field">
                    <label className="form-label" htmlFor="local-path">
                      数据库文件
                    </label>
                    <div className="form-row">
                      <input
                        id="local-path"
                        className="input mono"
                        value={localPath}
                        onChange={(e) => setLocalPath(e.target.value)}
                        placeholder="C:\data\app.db"
                      />
                      <button type="button" className="btn btn--sm" onClick={pickLocalFile}>
                        <FolderOpen size={13} />
                        选择
                      </button>
                    </div>
                    <p className="form-field__hint">
                      <FileSpreadsheet size={11} /> 支持 .db / .sqlite / .sqlite3 文件
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="form-field">
                    <label className="form-label" htmlFor="conn-name">
                      连接名称
                    </label>
                    <input
                      id="conn-name"
                      className="input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="生产服务器 · main.db"
                      autoFocus
                    />
                  </div>

                  <div className="form-row">
                    <div className="form-field">
                      <label className="form-label" htmlFor="conn-host">
                        主机地址
                      </label>
                      <input
                        id="conn-host"
                        className="input"
                        value={ssh.host}
                        onChange={(e) => setSsh({ ...ssh, host: e.target.value })}
                        placeholder="10.0.0.12"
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
                        value={ssh.port}
                        onChange={(e) => setSsh({ ...ssh, port: parseInt(e.target.value) || 22 })}
                        min={1}
                        max={65535}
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
                      value={ssh.username}
                      onChange={(e) => setSsh({ ...ssh, username: e.target.value })}
                      placeholder="root"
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
                          data-active={ssh.authType === option.value}
                          onClick={() => setSsh({ ...ssh, authType: option.value })}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {ssh.authType === 'password' ? (
                    <div className="form-field">
                      <label className="form-label" htmlFor="conn-password">
                        密码
                      </label>
                      <input
                        id="conn-password"
                        className="input"
                        type="password"
                        value={ssh.password}
                        onChange={(e) => setSsh({ ...ssh, password: e.target.value })}
                      />
                    </div>
                  ) : (
                    <>
                      <div className="form-field">
                        <label className="form-label" htmlFor="conn-key">
                          私钥内容
                        </label>
                        <textarea
                          id="conn-key"
                          className="input"
                          style={{ height: 110, padding: '8px 9px', resize: 'vertical' }}
                          value={ssh.privateKey}
                          onChange={(e) => setSsh({ ...ssh, privateKey: e.target.value })}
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
                          value={ssh.passphrase}
                          onChange={(e) => setSsh({ ...ssh, passphrase: e.target.value })}
                          placeholder="留空表示私钥未加密"
                        />
                      </div>
                    </>
                  )}

                  <div className="form-field">
                    <label className="form-label" htmlFor="conn-dbpath">
                      数据库路径
                    </label>
                    <input
                      id="conn-dbpath"
                      className="input mono"
                      value={dbPath}
                      onChange={(e) => setDbPath(e.target.value)}
                      placeholder="/var/lib/app.db"
                    />
                    <p className="form-field__hint">留空也可保存，首次双击记录时再选择远端 .db 文件。</p>
                  </div>
                </>
              )}

              {error && <div className="form-field__error">{error}</div>}
              {notice && <div className="form-field__hint" style={{ color: 'var(--accent)' }}>{notice}</div>}
            </form>
          </div>
        </div>

        <div className="modal__foot form-actions">
          {kind === 'ssh' && (
            <button type="button" className="btn" onClick={handleTest} disabled={disabled}>
              {busy === 'test' && <Loader2 size={13} className="spin" />}
              测试连接
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose} disabled={disabled}>
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={submit}
            disabled={disabled}
            data-testid={kind === 'local' ? 'save-local-record' : 'save-ssh-record'}
          >
            {busy === 'save' && <Loader2 size={13} className="spin" />}
            {isEdit ? '保存修改' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}

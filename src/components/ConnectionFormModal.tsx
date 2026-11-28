import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import type { ConnectionRecord, SSHConfig } from '../types'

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

const AUTH_OPTIONS: Array<{ value: SSHConfig['authType']; label: string }> = [
  { value: 'password', label: '密码' },
  { value: 'privateKey', label: '私钥' },
]

interface ConnectionFormModalProps {
  open: boolean
  /** 传入表示编辑已有记录 */
  initial?: ConnectionRecord | null
  onClose: () => void
  /** 保存成功后回调 */
  onSaved?: (record: ConnectionRecord) => void
}

/**
 * SSH 连接记录表单：一条记录 = 一台服务器上的一个 .db 文件。
 * 远端库路径可以留空，首次双击记录时再选。
 */
export default function ConnectionFormModal({
  open,
  initial,
  onClose,
  onSaved,
}: ConnectionFormModalProps) {
  const [formData, setFormData] = useState<SSHConfig>(EMPTY_FORM)
  const [dbPath, setDbPath] = useState('')
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const editingId = initial?.id ?? null
  const disabled = busy !== null

  useEffect(() => {
    if (!open) return
    const ssh = initial?.ssh
    setFormData(ssh ? { ...EMPTY_FORM, ...ssh, name: initial?.name || ssh.name } : EMPTY_FORM)
    setDbPath(initial?.dbPath ?? '')
    setBusy(null)
    setError('')
    setNotice('')
  }, [open, initial])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, busy, onClose])

  if (!open) return null

  const validate = (): string => {
    if (!formData.name.trim()) return '请填写连接名称'
    if (!formData.host.trim()) return '请填写主机地址'
    if (!formData.username.trim()) return '请填写用户名'
    if (formData.authType === 'password' && !formData.password) return '请填写密码'
    if (formData.authType === 'privateKey' && !formData.privateKey?.trim()) return '请填写私钥内容'
    return ''
  }

  const handleTest = async () => {
    const message = validate()
    if (message) {
      setError(message)
      return
    }
    setError('')
    setNotice('')
    setBusy('test')
    try {
      const result = await window.electronAPI.ssh.testConnection(formData)
      if (result.success) setNotice(result.message || '连接成功')
      else setError(result.message || '连接失败')
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试失败')
    } finally {
      setBusy(null)
    }
  }

  const handleSave = () => {
    const message = validate()
    if (message) {
      setError(message)
      return
    }
    setBusy('save')
    const id = editingId || `conn_${Date.now()}`
    const name = formData.name.trim()
    const ssh: SSHConfig = { ...formData, id, name }
    const record: ConnectionRecord = {
      id,
      kind: 'ssh',
      name,
      ssh,
      dbPath: dbPath.trim() || undefined,
      createdAt: initial?.createdAt ?? Date.now(),
    }
    useAppStore.getState().addConnectionRecord(record)
    setBusy(null)
    onSaved?.(record)
    onClose()
  }

  return (
    <div
      className="modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !disabled) onClose()
      }}
    >
      <div className="modal__panel" role="dialog" aria-modal="true" style={{ width: 480 }} data-testid="ssh-form">
        <div className="modal__head">
          <h2 className="modal__title">{editingId ? '编辑连接' : '添加远程连接'}</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} title="关闭" disabled={disabled}>
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            handleSave()
          }}
        >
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
                placeholder="生产服务器 · main.db"
                autoFocus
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

            {error && <div className="form-field__error">{error}</div>}
            {notice && <div className="form-field__hint" style={{ color: 'var(--accent)' }}>{notice}</div>}
          </div>

          <div className="modal__foot form-actions">
            <button type="button" className="btn" onClick={handleTest} disabled={disabled}>
              {busy === 'test' && <Loader2 size={13} className="spin" />}
              测试连接
            </button>
            <div style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={onClose} disabled={disabled}>
              取消
            </button>
            <button type="submit" className="btn btn--primary" disabled={disabled} data-testid="save-ssh-record">
              {busy === 'save' && <Loader2 size={13} className="spin" />}
              保存
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

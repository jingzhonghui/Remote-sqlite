import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import { connectSsh } from '../lib/connectSsh'
import type { SSHConfig } from '../types'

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
  /** 传入表示编辑已有配置 */
  initial?: SSHConfig | null
  onClose: () => void
  /** 保存成功后回调（不连接） */
  onSaved?: (config: SSHConfig) => void
  /** 「保存并连接」成功后回调 */
  onConnected?: (config: SSHConfig, connectionId: string) => void
}

/**
 * SSH 连接配置表单。与连接管理页共用同一套字段与校验，
 * 数据浏览页通过它完成「新建连接 → 保存并连接」的闭环。
 */
export default function ConnectionFormModal({
  open,
  initial,
  onClose,
  onSaved,
  onConnected,
}: ConnectionFormModalProps) {
  const [formData, setFormData] = useState<SSHConfig>(EMPTY_FORM)
  const [busy, setBusy] = useState<'test' | 'save' | 'connect' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const editingId = initial?.id ?? null
  const disabled = busy !== null

  useEffect(() => {
    if (!open) return
    setFormData(initial ? { ...EMPTY_FORM, ...initial } : EMPTY_FORM)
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

  /** 落库（新建或更新），返回带 id 的完整配置 */
  const persist = (): SSHConfig => {
    const id = editingId || formData.id || `conn_${Date.now()}`
    const config: SSHConfig = { ...formData, id }
    const store = useAppStore.getState()
    if (editingId) store.updateConnection(editingId, config)
    else store.addConnection(config)
    return config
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
    const config = persist()
    setBusy(null)
    onSaved?.(config)
    onClose()
  }

  const handleSaveAndConnect = async () => {
    const message = validate()
    if (message) {
      setError(message)
      return
    }
    setError('')
    setNotice('')
    setBusy('connect')
    const config = persist()
    const outcome = await connectSsh(config)
    setBusy(null)
    if (!outcome.success) {
      setError(outcome.message)
      return
    }
    onConnected?.(config, outcome.connectionId || config.id || '')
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
          <h2 className="modal__title">{editingId ? '编辑连接' : '新建 SSH 连接'}</h2>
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
                placeholder="生产服务器"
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
            <button type="submit" className="btn" disabled={disabled}>
              {busy === 'save' && <Loader2 size={13} className="spin" />}
              {editingId ? '保存' : '仅保存'}
            </button>
            <button type="button" className="btn btn--primary" onClick={handleSaveAndConnect} disabled={disabled}>
              {busy === 'connect' && <Loader2 size={13} className="spin" />}
              保存并连接
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

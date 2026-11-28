import { useEffect, useState } from 'react'
import { FileSpreadsheet, FolderOpen, X } from 'lucide-react'
import { basename } from '../utils/path'

interface LocalRecordDialogProps {
  open: boolean
  path: string
  onClose: () => void
  /** 重新选择文件 */
  onPickFile: () => void
  onSave: (name: string) => void
}

/**
 * 本地库记录命名弹窗：一个文件 = 一条连接记录。
 * 名字默认取文件名，允许修改。
 */
export default function LocalRecordDialog({
  open,
  path,
  onClose,
  onPickFile,
  onSave,
}: LocalRecordDialogProps) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setName(path ? basename(path) : '')
    setError('')
  }, [open, path])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const submit = () => {
    if (!path) {
      setError('请选择 SQLite 文件')
      return
    }
    if (!name.trim()) {
      setError('请填写连接名称')
      return
    }
    onSave(name.trim())
  }

  return (
    <div className="modal" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal__panel" role="dialog" aria-modal="true" style={{ width: 460 }} data-testid="local-record-dialog">
        <div className="modal__head">
          <h2 className="modal__title">添加本地连接</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} title="关闭">
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="modal__body conn-form">
            <div className="form-field">
              <label className="form-label" htmlFor="local-name">
                名称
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
              <span className="form-label">文件</span>
              <div className="form-row">
                <input className="input mono" value={path} readOnly placeholder="C:\data\app.db" />
                <button type="button" className="btn btn--sm" onClick={onPickFile}>
                  <FolderOpen size={13} />
                  选择
                </button>
              </div>
              {path && (
                <p className="form-field__hint">
                  <FileSpreadsheet size={11} /> 支持 .db / .sqlite / .sqlite3 文件
                </p>
              )}
              {error && <div className="form-field__error">{error}</div>}
            </div>
          </div>

          <div className="modal__foot form-actions">
            <div style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn--primary" data-testid="save-local-record">
              保存
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

import { ChevronRight, HardDrive, Loader2, Server, X } from 'lucide-react'

interface AddConnectionDialogProps {
  open: boolean
  onClose: () => void
  onPickSsh: () => void
  onPickLocal: () => void
  localBusy?: boolean
}

/**
 * 「添加连接」的第一步：先选连接方式，再进入具体表单。
 * 与 Navicat / DBeaver 的「新建连接 → 选类型」流程一致。
 */
export default function AddConnectionDialog({
  open,
  onClose,
  onPickSsh,
  onPickLocal,
  localBusy = false,
}: AddConnectionDialogProps) {
  if (!open) return null

  return (
    <div
      className="modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal__panel" role="dialog" aria-modal="true" style={{ width: 460 }} data-testid="add-connection">
        <div className="modal__head">
          <h2 className="modal__title">添加连接</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} title="关闭">
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <div className="modal__body">
          <p className="form-field__hint" style={{ marginBottom: 12 }}>
            选择连接方式
          </p>

          <div className="conn-pick-list">
            <button
              type="button"
              className="conn-pick"
              data-testid="pick-ssh"
              onClick={onPickSsh}
            >
              <span className="conn-pick__icon">
                <Server size={20} strokeWidth={1.6} />
              </span>
              <span className="conn-pick__text">
                <span className="conn-pick__title">SSH 远程服务器</span>
                <span className="conn-pick__desc">通过 SSH 直接读写服务器上的 SQLite 文件，无需下载</span>
              </span>
              <ChevronRight size={16} className="conn-pick__chev" />
            </button>

            <button
              type="button"
              className="conn-pick"
              data-testid="pick-local"
              onClick={onPickLocal}
              disabled={localBusy}
            >
              <span className="conn-pick__icon">
                {localBusy ? <Loader2 size={20} className="spin" /> : <HardDrive size={20} strokeWidth={1.6} />}
              </span>
              <span className="conn-pick__text">
                <span className="conn-pick__title">本地 SQLite 文件</span>
                <span className="conn-pick__desc">直接打开本机的 .db / .sqlite / .sqlite3 文件</span>
              </span>
              <ChevronRight size={16} className="conn-pick__chev" />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

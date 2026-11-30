import { useState } from 'react'
import { AlertCircle, Check, Copy, Loader2, Terminal, X } from 'lucide-react'
import type { SqliteSetupState } from '../types/sqliteEnv'
import '../styles/sqlite-env.css'

interface SqliteSetupDialogProps {
  state: SqliteSetupState | null
  onClose: () => void
}

/**
 * 远程 SQLite 环境弹窗。
 * - installing：自动安装进行中，不可关闭（安装完成后会自动继续）
 * - failed / manual：展示原因、当前版本与手动安装命令（可复制）
 */
export default function SqliteSetupDialog({ state, onClose }: SqliteSetupDialogProps) {
  const [copied, setCopied] = useState(false)
  if (!state) return null

  const { phase, recordName, status, message, log } = state
  const installing = phase === 'installing'
  const command = status.installCommand

  const copy = async () => {
    if (!command) return
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // WebView 拒绝剪贴板时静默失败，用户仍可手动选中
    }
  }

  return (
    <div
      className="modal sqlite-env"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !installing) onClose()
      }}
    >
      <div className="modal__panel sqlite-env__panel" role="dialog" aria-modal="true">
        <div className="modal__head">
          <div className="modal__headtext">
            <h2 className="modal__title">服务器 SQLite 环境</h2>
            <p className="modal__sub">{recordName}</p>
          </div>
          {!installing && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} title="关闭">
              <X size={15} strokeWidth={1.6} />
            </button>
          )}
        </div>

        <div className="modal__body">
          {installing ? (
            <div className="sqlite-env__status sqlite-env__status--busy">
              <Loader2 size={18} className="spin" />
              <div>
                <div className="sqlite-env__status-title">正在自动安装 sqlite3…</div>
                <div className="sqlite-env__status-desc">
                  正在通过 {status.packageManager ?? '系统包管理器'} 安装，完成后会自动继续打开数据库。
                </div>
              </div>
            </div>
          ) : (
            <div className="sqlite-env__status sqlite-env__status--error">
              <AlertCircle size={18} />
              <div>
                <div className="sqlite-env__status-title">
                  {phase === 'manual' ? '无法自动安装' : 'SQLite 环境仍不可用'}
                </div>
                <div className="sqlite-env__status-desc">
                  {message ||
                    (status.installed
                      ? '版本低于最低要求，远程查询无法使用。'
                      : '未检测到 sqlite3，远程查询无法使用。')}
                </div>
              </div>
            </div>
          )}

          <dl className="sqlite-env__facts">
            <div className="sqlite-env__fact">
              <dt>当前版本</dt>
              <dd className="mono">
                {status.installed ? status.version ?? '未知' : '未安装'}
              </dd>
            </div>
            <div className="sqlite-env__fact">
              <dt>最低要求</dt>
              <dd className="mono">≥ {status.versionRequired}</dd>
            </div>
            <div className="sqlite-env__fact">
              <dt>包管理器</dt>
              <dd className="mono">{status.packageManager ?? '未识别'}</dd>
            </div>
            <div className="sqlite-env__fact">
              <dt>安装权限</dt>
              <dd>{status.isRoot ? 'root' : status.sudoNopasswd ? '免密 sudo' : '无'}</dd>
            </div>
          </dl>

          {!installing && command && (
            <div className="sqlite-env__command">
              <div className="sqlite-env__command-head">
                <span>
                  <Terminal size={13} />
                  手动安装命令
                </span>
                <button type="button" className="btn btn--ghost btn--sm" onClick={copy}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
              <pre className="sqlite-env__code mono">{command}</pre>
            </div>
          )}

          {!installing && !command && (
            <p className="sqlite-env__hint">
              未识别到系统包管理器，请参考 sqlite.org/download.html 手动安装 {status.versionRequired} 或更高版本，
              并确保 <span className="mono">sqlite3</span> 在登录用户的 PATH 中。
            </p>
          )}

          {!installing && status.installed && !status.versionOk && (
            <p className="sqlite-env__hint">
              系统软件源中的版本可能无法满足要求（常见于 CentOS 7、Ubuntu 20.04）。
              如升级系统不可行，可从 sqlite.org 下载新版 CLI 手动安装。
            </p>
          )}

          {!installing && log && (
            <details className="sqlite-env__log">
              <summary>安装日志</summary>
              <pre className="sqlite-env__code mono">{log}</pre>
            </details>
          )}
        </div>

        {!installing && (
          <div className="modal__foot">
            <button type="button" className="btn btn--primary btn--sm" onClick={onClose}>
              关闭
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

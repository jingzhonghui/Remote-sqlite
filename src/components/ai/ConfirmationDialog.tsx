/**
 * 危险操作确认对话框
 *
 * 用于确认高风险 SQL 操作。视觉走通用 `.modal` + `.cfm*`（styles/ai.css）。
 * `onConfirm` 会由 AIAssistantPanel 转发到 `ai_confirm`（Rust 侧 oneshot），
 * 让 Agent 循环继续执行。
 */

import { useState } from 'react'
import { AlertTriangle, X, Eye, EyeOff, Database, Trash2, AlertCircle, Check } from 'lucide-react'
import type { DangerousOperation } from '../../types/ai'
import { SAFETY_CONFIG } from '../../types/ai'

interface ConfirmationDialogProps {
  operation: DangerousOperation
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmationDialog({ operation, onConfirm, onCancel }: ConfirmationDialogProps) {
  const [showPreview, setShowPreview] = useState(false)
  const [isConfirmed, setIsConfirmed] = useState(false)

  const safety = SAFETY_CONFIG[operation.level]
  const destructive = !!operation.impact?.isDestructive
  const affectedRows = operation.impact?.affectedRows ?? 0
  const affectedTables = operation.impact?.affectedTables?.length || 1
  const preview = operation.preview

  return (
    <div className="modal" role="dialog" aria-modal="true">
      <div className="modal__backdrop" onClick={onCancel} />

      <div className="modal__panel cfm">
        {/* 头部 */}
        <div className="modal__head">
          <span className={`cfm__glyph ${destructive ? 'is-danger' : 'is-warn'}`}>
            <AlertTriangle size={14} />
          </span>
          <div className="modal__headtext">
            <h2 className="modal__title">{operation.title}</h2>
            <p className="modal__sub">此操作可能会对数据库造成不可逆的影响，请仔细确认</p>
          </div>
          <button type="button" onClick={onCancel} className="icon-btn" title="关闭">
            <X size={13} />
          </button>
        </div>

        {/* 内容 */}
        <div className="modal__body cfm__body">
          <div className="cfm__tags">
            <span className={`tag ${destructive ? 'tag--danger' : 'tag--warn'}`}>{safety.label}级别操作</span>
            {destructive && (
              <span className="tag tag--danger">
                <Trash2 size={10} />
                破坏性操作
              </span>
            )}
          </div>

          {/* SQL 预览 */}
          <div className="msg__code">
            <div className="msg__code-head">
              <span className="mono">将要执行的 SQL</span>
              <span className="mono">{operation.operation.length} 字符</span>
            </div>
            <pre>
              <code className="whitespace-pre">{operation.operation}</code>
            </pre>
          </div>

          {/* 影响信息 */}
          <div className="cfm__metrics">
            <div className="cfm__metric">
              <span className="cfm__metric-k">
                <Database size={11} />
                影响行数
              </span>
              <p className="cfm__metric-v mono">{affectedRows.toLocaleString()}</p>
            </div>
            <div className="cfm__metric">
              <span className="cfm__metric-k">
                <AlertCircle size={11} />
                受影响表
              </span>
              <p className="cfm__metric-v mono">{affectedTables}</p>
            </div>
          </div>

          {/* 数据预览 */}
          {preview && preview.rows.length > 0 && (
            <div className="cfm__preview">
              <button type="button" className="cfm__toggle" onClick={() => setShowPreview(v => !v)}>
                {showPreview ? <EyeOff size={12} /> : <Eye size={12} />}
                {showPreview ? '隐藏' : '显示'}受影响的数据预览
                <span className="mono">（前 {preview.rows.length} 行）</span>
              </button>

              {showPreview && (
                <div className="msg__code" style={{ maxHeight: 200, overflow: 'auto' }}>
                  <table className="msg__result">
                    <thead>
                      <tr>
                        {preview.columns.map(col => (
                          <th key={col} className="mono">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row, idx) => (
                        <tr key={idx}>
                          {preview.columns.map(col => (
                            <td key={col} className="mono">
                              {row[col] === null || row[col] === undefined ? (
                                <span className="db-null">NULL</span>
                              ) : (
                                String(row[col])
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* 警告 */}
          <div className="cfm__warn">
            <AlertTriangle size={12} />
            <ul>
              <li>此操作将永久修改数据库中的数据</li>
              <li>执行后无法通过撤销恢复</li>
              <li>建议在执行前备份重要数据</li>
            </ul>
          </div>

          {/* 二次确认 */}
          <label className="cfm__ack">
            <input
              type="checkbox"
              checked={isConfirmed}
              onChange={e => setIsConfirmed(e.target.checked)}
            />
            <span>
              我已了解此操作的风险，确认要执行这个<strong>{safety.label}</strong>级别的操作
            </span>
          </label>
        </div>

        {/* 底部 */}
        <div className="modal__foot">
          <button type="button" className="btn btn--ghost" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className={`btn ${destructive ? 'btn--danger' : 'btn--primary'}`}
            onClick={onConfirm}
            disabled={!isConfirmed}
          >
            <Check size={12} />
            确认执行
          </button>
        </div>
      </div>
    </div>
  )
}
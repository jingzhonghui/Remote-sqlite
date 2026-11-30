import { useEffect, useMemo, useState } from 'react'
import { Check, X } from 'lucide-react'

interface AiModelCatalogDialogProps {
  open: boolean
  /** 本次拉取到的候选（已与已选模型合并） */
  candidates: string[]
  /** 初始勾选的模型 */
  selected: string[]
  onClose: () => void
  onConfirm: (models: string[]) => void
}

/**
 * 模型清单勾选弹窗。
 *
 * 获取模型的结果不直接落进配置：服务商可能返回上百个模型，点一下就全塞进去
 * 会让对话窗口的下拉不可用。确认后才写回。
 */
export default function AiModelCatalogDialog({
  open,
  candidates,
  selected,
  onClose,
  onConfirm,
}: AiModelCatalogDialogProps) {
  const [checked, setChecked] = useState<string[]>([])
  const [keyword, setKeyword] = useState('')

  useEffect(() => {
    if (open) {
      setChecked([...selected])
      setKeyword('')
    }
    // 只在打开时同步一次；selected 每次渲染都是新数组，不能作为依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase()
    return k ? candidates.filter((m) => m.toLowerCase().includes(k)) : candidates
  }, [candidates, keyword])

  if (!open) return null

  const toggle = (model: string) => {
    setChecked((prev) =>
      prev.includes(model) ? prev.filter((m) => m !== model) : [...prev, model],
    )
  }

  const allFilteredChecked =
    filtered.length > 0 && filtered.every((m) => checked.includes(m))

  const toggleAllFiltered = () => {
    if (allFilteredChecked) {
      setChecked((prev) => prev.filter((m) => !filtered.includes(m)))
    } else {
      setChecked((prev) => {
        const next = [...prev]
        for (const m of filtered) if (!next.includes(m)) next.push(m)
        return next
      })
    }
  }

  return (
    <div
      className="modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal__panel ai-catalog" role="dialog" aria-modal="true">
        <div className="modal__head">
          <h2 className="modal__title">选择模型</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} title="关闭">
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <div className="ai-catalog__body">
          <div className="ai-catalog__toolbar">
            <input
              className="input"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="筛选模型"
            />
            <button type="button" className="btn btn--sm" onClick={toggleAllFiltered}>
              {allFilteredChecked ? '取消全选' : '全选'}
            </button>
            <span className="ai-catalog__count mono">
              已选 {checked.length} / {candidates.length}
            </span>
          </div>

          <div className="ai-catalog__list">
            {filtered.length === 0 ? (
              <p className="ai-catalog__empty">没有匹配的模型</p>
            ) : (
              filtered.map((model) => {
                const active = checked.includes(model)
                return (
                  <button
                    key={model}
                    type="button"
                    className="ai-catalog__item"
                    data-active={active}
                    onClick={() => toggle(model)}
                  >
                    <span className="ai-catalog__check">{active && <Check size={12} />}</span>
                    <span className="ai-catalog__name mono">{model}</span>
                  </button>
                )
              })
            )}
          </div>
        </div>

        <div className="modal__foot form-actions">
          <div style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => onConfirm(checked)}
            disabled={checked.length === 0}
          >
            确认
          </button>
        </div>
      </div>
    </div>
  )
}

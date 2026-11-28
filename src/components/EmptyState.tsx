import type { LucideIcon } from 'lucide-react'

interface EmptyStateProps {
  icon: LucideIcon
  title: string
  hint?: string
  /** 图标下方的操作按钮 */
  action?: React.ReactNode
  /** 是否撑满父容器高度（默认 true） */
  fill?: boolean
  iconSize?: number
}

/**
 * 全应用统一的空状态：图标 + 标题 + 说明 + 可选操作。
 * 数据页、SQL 编辑器、可视化建表共用同一套尺寸与间距。
 */
export default function EmptyState({
  icon: Icon,
  title,
  hint,
  action,
  fill = true,
  iconSize = 36,
}: EmptyStateProps) {
  return (
    <div className={`empty-state${fill ? ' empty-state--fill' : ''}`}>
      <Icon size={iconSize} strokeWidth={1.5} className="empty-state__icon" />
      <p className="empty-state__title">{title}</p>
      {hint && <p className="empty-state__hint">{hint}</p>}
      {action && <div className="empty-state__action">{action}</div>}
    </div>
  )
}

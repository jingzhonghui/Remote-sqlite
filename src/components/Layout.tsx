import { useState, useRef, useCallback, useEffect } from 'react'
import {
  Database, Link2, FileCode, Table2, Settings, Bot,
  Sun, Moon,
} from 'lucide-react'
import SettingsPanel from './SettingsPanel'
import AIAssistantPanel from './AIAssistantPanel'
import { useAIStore } from '../stores/useAIStore'
import { useAppStore } from '../stores/useAppStore'
import '../styles/sidebar.css'

interface LayoutProps {
  children: React.ReactNode
  currentTab: string
  onTabChange: (tab: any) => void
}

const navItems = [
  { key: 'connection', icon: Link2, label: '连接管理', short: '连接' },
  { key: 'database', icon: Database, label: '数据浏览', short: '数据' },
  { key: 'sql', icon: FileCode, label: 'SQL 编辑器', short: 'SQL' },
  { key: 'designer', icon: Table2, label: '可视化建表', short: '建表' },
]

// 默认宽度和限制
const DEFAULT_AI_WIDTH = 420
const MIN_AI_WIDTH = 320
const MIN_MAIN_WIDTH = 760 // 主内容区域最小宽度

export default function Layout({ children, currentTab, onTabChange }: LayoutProps) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const { isPanelOpen, setPanelOpen } = useAIStore()
  const aiEnabled = useAppStore((state) => state.aiConfig.enabled)
  const theme = useAppStore((state) => state.theme)
  const setTheme = useAppStore((state) => state.setTheme)
  const connections = useAppStore((state) => state.connectionPool.connections)
  const [aiWidth, setAiWidth] = useState(DEFAULT_AI_WIDTH)
  const [isResizing, setIsResizing] = useState(false)
  const resizeRef = useRef<HTMLDivElement>(null)

  const connectedCount = connections.filter((c) => c.status === 'connected').length

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizing(true)
  }, [])

  useEffect(() => {
    if (!isResizing) return

    const handleMouseMove = (e: MouseEvent) => {
      const newWidth = window.innerWidth - e.clientX
      const maxAiWidth = Math.max(
        MIN_AI_WIDTH,
        window.innerWidth - 68 - MIN_MAIN_WIDTH,
      )
      const clampedWidth = Math.min(newWidth, maxAiWidth)
      if (clampedWidth >= MIN_AI_WIDTH) {
        setAiWidth(clampedWidth)
      }
    }

    const handleMouseUp = () => setIsResizing(false)

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isResizing])

  return (
    <>
      <div className="flex h-screen bg-bg text-text overflow-hidden">
        {/* 左侧图标导轨 */}
        <aside className="app-rail" aria-label="主导航">
          <div className="rail-logo" title="RemoteSQLite">
            <Database size={19} strokeWidth={1.6} />
          </div>

          <nav className="rail-nav">
            {navItems.map((item) => {
              const active = currentTab === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onTabChange(item.key)}
                  className="rail-item"
                  data-nav={item.key}
                  data-active={active}
                  aria-current={active ? 'page' : undefined}
                  title={item.label}
                >
                  <item.icon size={18} strokeWidth={1.6} />
                  <span className="rail-label">{item.short}</span>
                </button>
              )
            })}
          </nav>

          <div className="rail-spacer" />

          {/* 连接状态 */}
          <div
            className="rail-status"
            title={connectedCount > 0 ? `${connectedCount} 个连接已建立` : '未连接'}
          >
            <span className={`dot ${connectedCount > 0 ? 'dot--live' : ''}`} />
            <span className="rail-status-text">
              {connectedCount > 0 ? `${connectedCount} SSH` : 'IDLE'}
            </span>
          </div>

          <div className="rail-nav">
            <button
              type="button"
              onClick={() => aiEnabled && setPanelOpen(!isPanelOpen)}
              disabled={!aiEnabled}
              className="rail-item"
              data-active={isPanelOpen}
              title={!aiEnabled ? '请先在设置中启用 AI 助手' : isPanelOpen ? '收起 AI 助手' : '展开 AI 助手'}
            >
              <Bot size={18} strokeWidth={1.6} />
              <span className="rail-label">AI</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="rail-item"
              title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            >
              {theme === 'dark' ? <Sun size={18} strokeWidth={1.6} /> : <Moon size={18} strokeWidth={1.6} />}
              <span className="rail-label">主题</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="rail-item"
              data-active={settingsOpen}
              title="设置"
            >
              <Settings size={18} strokeWidth={1.6} />
              <span className="rail-label">设置</span>
            </button>
          </div>
        </aside>

        {/* 主舞台 */}
        <div className="stage">
          <main className="canvas" style={{ minWidth: MIN_MAIN_WIDTH }}>
            <div className="screen">{children}</div>
          </main>

          {/* AI 助手侧栏 */}
          <div
            className="ai-dock"
            style={{ width: isPanelOpen ? aiWidth : 0, opacity: isPanelOpen ? 1 : 0 }}
          >
            {isPanelOpen && (
              <div
                ref={resizeRef}
                onMouseDown={handleResizeStart}
                className="ai-dock__handle"
                data-resizing={isResizing}
                title="拖动调整宽度"
              />
            )}
            <AIAssistantPanel isOpen={isPanelOpen} onClose={() => setPanelOpen(false)} />
          </div>
        </div>
      </div>

      <SettingsPanel isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  )
}
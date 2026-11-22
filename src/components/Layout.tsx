import { useState, useRef, useCallback, useEffect } from 'react'
import { Database, Link2, FileCode, Table2, Settings, Bot } from 'lucide-react'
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
  { key: 'connection', path: '/', icon: Link2, label: '连接管理', short: '连接' },
  { key: 'database', path: '/database', icon: Database, label: '数据浏览', short: '数据' },
  { key: 'sql', path: '/sql', icon: FileCode, label: 'SQL 编辑器', short: 'SQL' },
  { key: 'designer', path: '/designer', icon: Table2, label: '可视化建表', short: '建表' },
]

// 默认宽度和限制
const DEFAULT_AI_WIDTH = 480
const MIN_AI_WIDTH = 320
const MIN_MAIN_WIDTH = 800 // 主内容区域最小宽度

export default function Layout({ children, currentTab, onTabChange }: LayoutProps) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const { isPanelOpen, setPanelOpen } = useAIStore()
  const aiEnabled = useAppStore((state) => state.aiConfig.enabled)
  const [aiWidth, setAiWidth] = useState(DEFAULT_AI_WIDTH)
  const [isResizing, setIsResizing] = useState(false)
  const resizeRef = useRef<HTMLDivElement>(null)

  // 处理拖动开始
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizing(true)
  }, [])

  // 处理拖动
  useEffect(() => {
    if (!isResizing) return

    const handleMouseMove = (e: MouseEvent) => {
      const newWidth = window.innerWidth - e.clientX
      const leftSidebarWidth = 64
      const maxAiWidth = Math.max(MIN_AI_WIDTH, window.innerWidth - leftSidebarWidth - MIN_MAIN_WIDTH)
      const clampedWidth = Math.min(newWidth, maxAiWidth)
      if (clampedWidth >= MIN_AI_WIDTH && clampedWidth <= maxAiWidth) {
        setAiWidth(clampedWidth)
      }
    }

    const handleMouseUp = () => {
      setIsResizing(false)
    }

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
        {/* Left Sidebar */}
        <aside className="app-rail">
          {/* Logo */}
          <div className="rail-logo" title="RemoteSQLite">
            <Database size={17} strokeWidth={1.5} />
          </div>

          {/* Nav Items */}
          <nav className="rail-nav">
            {navItems.map((item) => {
              const active = currentTab === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onTabChange(item.key)}
                  className="rail-item"
                  data-active={active}
                  aria-current={active ? 'page' : undefined}
                  title={item.label}
                >
                  <item.icon size={18} strokeWidth={1.5} />
                  <span className="rail-label">{item.short}</span>
                </button>
              )
            })}
          </nav>

          <div className="rail-spacer" />

          {/* Bottom Actions */}
          <div className="rail-divider" />
          <div className="rail-nav" style={{ marginTop: 0 }}>
            <button
              type="button"
              onClick={() => aiEnabled && setPanelOpen(!isPanelOpen)}
              disabled={!aiEnabled}
              className="rail-item"
              data-active={isPanelOpen}
              title={!aiEnabled ? '请先在设置中启用 AI 助手' : isPanelOpen ? '收起 AI 助手' : '展开 AI 助手'}
            >
              <Bot size={18} strokeWidth={1.5} />
              <span className="rail-label">AI</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="rail-item"
              title="设置"
            >
              <Settings size={18} strokeWidth={1.5} />
              <span className="rail-label">设置</span>
            </button>
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="flex-1 flex overflow-hidden">
          {/* Main Content */}
          <main className="flex-1 overflow-hidden p-2" style={{ minWidth: MIN_MAIN_WIDTH }}>
            <div className="h-full bg-panel border border-border rounded-xl overflow-hidden">
              {children}
            </div>
          </main>

          {/* AI Assistant Sidebar - 右侧可折叠 */}
          <div 
            className={`flex-shrink-0 transition-all duration-300 ease-in-out overflow-hidden relative ${
              isPanelOpen ? 'opacity-100' : 'w-0 opacity-0'
            }`}
            style={{ width: isPanelOpen ? aiWidth : 0 }}
          >
            <AIAssistantPanel isOpen={isPanelOpen} onClose={() => setPanelOpen(false)} />
            
            {/* 拖动调整宽度的手柄 */}
            {isPanelOpen && (
              <div
                ref={resizeRef}
                onMouseDown={handleResizeStart}
                className={`absolute left-0 top-0 bottom-0 w-1 cursor-col-resize z-10 transition-colors ${
                  isResizing ? 'bg-accent' : 'hover:bg-accent/50'
                }`}
                style={{
                  backgroundColor: isResizing ? 'var(--accent)' : 'transparent',
                }}
                title="拖动调整宽度"
              />
            )}
          </div>
        </div>
      </div>

      {/* Settings Panel */}
      <SettingsPanel isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  )
}

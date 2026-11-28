import { useState, useEffect } from 'react'
import Layout from './components/Layout'
import ConnectionPage from './pages/ConnectionPage'
import DatabasePage from './pages/DatabasePage'
import SqlEditorPage from './pages/SqlEditorPage'
import TableDesignerPage from './pages/TableDesignerPage'
import AIAssistantPanel from './components/AIAssistantPanel'
import { useAppStore } from './stores/useAppStore'
import { DEFAULT_AI_CONFIG } from './types/ai'

type Tab = 'connection' | 'database' | 'sql' | 'designer'

function App() {
  const [currentTab, setCurrentTab] = useState<Tab>('connection')
  const [popoutMode, setPopoutMode] = useState(false)
  const theme = useAppStore((state) => state.theme)
  const fontSize = useAppStore((state) => state.fontSize)
  const initAIConfig = useAppStore((state) => state.initAIConfig)
  const navigateTarget = useAppStore((state) => state.navigateTarget)
  const consumeNavigate = useAppStore((state) => state.consumeNavigate)

  // 检测弹出窗口模式
  useEffect(() => {
    if (window.location.hash.includes('popout/ai')) {
      setPopoutMode(true)
      document.title = 'AI 助手'
    }
  }, [])

  // 应用主题到 HTML 元素
  useEffect(() => {
    const root = document.documentElement
    root.classList.remove('dark', 'light')
    root.classList.add(theme)
    root.setAttribute('data-theme', theme)
  }, [theme])

  // 应用字体大小到 html 元素（rem 单位的基准）
  useEffect(() => {
    document.documentElement.style.fontSize = `${fontSize}px`
  }, [fontSize])

  // 加载 AI 配置
  useEffect(() => {
    const loadAIConfig = async () => {
      try {
        const result = await (window as any).electronAPI?.ai?.getConfig()
        if (result && result.apiKey !== undefined) {
          // 合并默认配置和加载的配置（保持初始化不触发保存）
          initAIConfig({
            ...DEFAULT_AI_CONFIG,
            ...result,
          })
        }
      } catch (err) {
        console.log('加载 AI 配置失败:', err)
      }
    }
    loadAIConfig()
  }, [initAIConfig])

  // 跨页导航：连接页「打开数据浏览」等
  useEffect(() => {
    if (!navigateTarget) return
    setCurrentTab(navigateTarget.tab)
    if (navigateTarget.tab === 'sql' || navigateTarget.tab === 'connection') {
      consumeNavigate()
    }
  }, [navigateTarget, consumeNavigate])

  const handleTabChange = (tab: Tab) => {
    setCurrentTab(tab)
  }

  return popoutMode ? (
    <div className="h-screen bg-bg text-text" style={{ fontSize: `${fontSize}px` }}>
      <div className="h-full">
        <AIAssistantPanel isOpen={true} onClose={() => {}} />
      </div>
    </div>
  ) : (
    <Layout currentTab={currentTab} onTabChange={handleTabChange}>
      <div className="h-full w-full" style={{ display: currentTab === 'connection' ? 'block' : 'none' }}>
        <div data-page="connection" className="h-full">
          <ConnectionPage />
        </div>
      </div>
      <div className="h-full w-full" style={{ display: currentTab === 'database' ? 'block' : 'none' }}>
        <div data-page="database" className="h-full">
          <DatabasePage onNavigateToDesigner={() => setCurrentTab('designer')} />
        </div>
      </div>
      <div className="h-full w-full" style={{ display: currentTab === 'sql' ? 'block' : 'none' }}>
        <div data-page="sql" className="h-full">
          <SqlEditorPage />
        </div>
      </div>
      <div className="h-full w-full" style={{ display: currentTab === 'designer' ? 'block' : 'none' }}>
        <div data-page="designer" className="h-full">
          <TableDesignerPage />
        </div>
      </div>
    </Layout>
  )
}

export default App
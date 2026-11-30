import { useState, useEffect } from 'react'
import Layout from './components/Layout'
import DatabasePage from './pages/DatabasePage'
import SqlEditorPage from './pages/SqlEditorPage'
import TableDesignerPage from './pages/TableDesignerPage'
import AIAssistantPanel from './components/AIAssistantPanel'
import { useAppStore } from './stores/useAppStore'
import { DEFAULT_AI_CONFIG } from './types/ai'

type Tab = 'database' | 'sql' | 'designer'

function App() {
  const [currentTab, setCurrentTab] = useState<Tab>('database')
  const [popoutMode, setPopoutMode] = useState(false)
  const theme = useAppStore((state) => state.theme)
  const fontSize = useAppStore((state) => state.fontSize)
  const setFontSize = useAppStore((state) => state.setFontSize)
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

  // 应用界面字号：根字号用于继承文本，--fs-scale 用于缩放所有 --fs-* 令牌
  useEffect(() => {
    const size = Math.min(20, Math.max(12, Math.round(fontSize)))
    const root = document.documentElement
    root.style.fontSize = `${size}px`
    root.style.setProperty('--fs-scale', String(size / 14))
    // 归一化历史值（旧版本允许 10–24），避免界面与设置项显示不一致
    if (size !== fontSize) setFontSize(size)
  }, [fontSize, setFontSize])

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
    consumeNavigate()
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
      <div className="h-full w-full" style={{ display: currentTab === 'database' ? 'block' : 'none' }}>
        <div data-page="database" className="h-full">
          <DatabasePage onNavigateToDesigner={() => setCurrentTab('designer')} />
        </div>
      </div>
      <div className="h-full w-full" style={{ display: currentTab === 'sql' ? 'block' : 'none' }}>
        <div data-page="sql" className="h-full">
          <SqlEditorPage active={currentTab === 'sql'} />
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
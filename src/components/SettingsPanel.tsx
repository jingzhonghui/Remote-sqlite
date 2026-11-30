import {
  X, Sun, Moon, Minus, Plus, Bot, Check, AlertCircle, Eye, EyeOff,
  SlidersHorizontal, FileCode2, Command, CircleDot, RefreshCw, Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { useAppStore, type Theme } from '../stores/useAppStore'
import type { AIApiFormat } from '../types/ai'
import AiModelCatalogDialog from './ai/AiModelCatalogDialog'
import '../styles/settings.css'

interface SettingsPanelProps {
  isOpen: boolean
  onClose: () => void
}

/** 左侧分类键：与右侧面板一一对应 */
type SettingsTab = 'general' | 'editor' | 'keys' | 'ai' | 'about'

interface SettingsTabItem {
  key: SettingsTab
  label: string
  icon: React.ReactNode
  group: '基础' | '智能' | '系统'
}

export default function SettingsPanel({ isOpen, onClose }: SettingsPanelProps) {
  const { theme, setTheme, fontSize, setFontSize, aiConfig, setAIConfig } = useAppStore()
  const apiFormatOptions: {
    value: AIApiFormat
    label: string
    hint: string
    baseUrlPlaceholder: string
  }[] = [
    {
      value: 'openai-compatible',
      label: 'OpenAI Compatible',
      hint: '标准 /chat/completions，中转站与自建服务的通用选择',
      baseUrlPlaceholder: 'https://api.example.com/v1',
    },
    {
      value: 'openai-responses',
      label: 'OpenAI Responses',
      hint: '官方新版 /responses 接口，支持内置工具与更长上下文',
      baseUrlPlaceholder: 'https://api.openai.com/v1',
    },
  ]
  const currentFormat =
    apiFormatOptions.find((option) => option.value === aiConfig.apiFormat) ?? apiFormatOptions[0]
  /** 旧持久化数据可能没有 models 字段，这里兜底 */
  const modelList = Array.isArray(aiConfig.models) ? aiConfig.models : []
  /** 模型清单：为空时用当前模型兜底，避免首次配置看到空白 */
  const modelRows = modelList.length > 0 ? modelList : [aiConfig.model]

  const [showApiKey, setShowApiKey] = useState(false)
  const [activeTab, setActiveTab] = useState<SettingsTab>('general')
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [catalogCandidates, setCatalogCandidates] = useState<string[]>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [modelError, setModelError] = useState('')

  const themeOptions: { value: Theme; label: string; icon: React.ReactNode; desc: string }[] = [
    { value: 'dark', label: '深色模式', icon: <Moon size={20} />, desc: '经典暗色，护眼舒适' },
    { value: 'light', label: '浅色模式', icon: <Sun size={20} />, desc: '明亮清晰，投影更易读' },
  ]

  const fontSizeOptions = [
    { value: 12, label: '小' },
    { value: 14, label: '中' },
    { value: 16, label: '默认' },
    { value: 18, label: '大' },
  ]

  const shortcutGroups: { title: string; items: { name: string; keys: string[] }[] }[] = [
    {
      title: '编辑器',
      items: [
        { name: '执行当前 SQL', keys: ['Ctrl', 'Enter'] },
        { name: '放大编辑器字号', keys: ['Ctrl', '='] },
        { name: '缩小编辑器字号', keys: ['Ctrl', '−'] },
      ],
    },
    {
      title: '通用',
      items: [
        { name: '关闭弹窗 / 抽屉', keys: ['Esc'] },
        { name: '设置分类切换', keys: ['Tab'] },
      ],
    },
  ]

  const tabs: SettingsTabItem[] = [
    { key: 'general', label: '通用', icon: <SlidersHorizontal size={14} />, group: '基础' },
    { key: 'editor', label: '编辑器', icon: <FileCode2 size={14} />, group: '基础' },
    { key: 'keys', label: '快捷键', icon: <Command size={14} />, group: '基础' },
    { key: 'ai', label: 'AI 助手', icon: <Bot size={14} />, group: '智能' },
    { key: 'about', label: '关于', icon: <CircleDot size={14} />, group: '系统' },
  ]

  const isAIValid = aiConfig.enabled && aiConfig.apiKey.length > 0 && aiConfig.model.length > 0

  if (!isOpen) return null

  /** 复制 AI 配置时无需重复书写 execution 结构 */
  const patchExecution = (patch: {
    safe?: { autoExecute?: boolean }
    warning?: { autoExecute?: boolean; maxRows?: number }
    dangerous?: { requireDoubleConfirm?: boolean }
  }) =>
    setAIConfig({
      execution: {
        safe: { ...aiConfig.execution.safe, ...patch.safe },
        warning: { ...aiConfig.execution.warning, ...patch.warning },
        dangerous: { ...aiConfig.execution.dangerous, ...patch.dangerous },
      },
    })

  // 模型清单操作：编辑、增删、设为当前
  const commitModelRows = (rows: string[], nextModel?: string) =>
    setAIConfig({
      models: rows,
      ...(nextModel !== undefined ? { model: nextModel } : {}),
    })

  const setModelRow = (index: number, value: string) => {
    const rows = [...modelRows]
    const previous = rows[index]
    rows[index] = value
    commitModelRows(rows, previous && previous === aiConfig.model ? value : undefined)
  }

  const addModelRow = () => commitModelRows([...modelRows, ''])

  const removeModelRow = (index: number) => {
    const rows = [...modelRows]
    const [removed] = rows.splice(index, 1)
    const nextModel =
      removed && removed === aiConfig.model
        ? rows.find((id) => id.trim()) ?? ''
        : undefined
    commitModelRows(rows, nextModel)
  }

  const handleFetchModels = async () => {
    if (fetchingModels) return
    setModelError('')
    setFetchingModels(true)
    try {
      const result = await (window as any).electronAPI?.ai?.fetchModels({
        baseUrl: (aiConfig.baseUrl || '').trim(),
        apiKey: aiConfig.apiKey.trim() || undefined,
      })
      if (!result?.success) {
        setModelError(result?.message || '获取模型列表失败')
        return
      }
      const models: string[] = result.models ?? []
      // 候选 = 已选清单 ∪ 当前模型 ∪ 本次拉到
      const merged: string[] = []
      for (const id of [...modelRows, aiConfig.model, ...models]) {
        const value = id.trim()
        if (value && !merged.includes(value)) merged.push(value)
      }
      setCatalogCandidates(merged)
      setCatalogOpen(true)
    } catch (error) {
      setModelError(error instanceof Error ? error.message : '获取模型列表失败')
    } finally {
      setFetchingModels(false)
    }
  }

  const handleCatalogConfirm = (models: string[]) => {
    const nextModel = models.includes(aiConfig.model) ? aiConfig.model : models[0] ?? ''
    setAIConfig({ models, model: nextModel })
    setModelError('')
    setCatalogOpen(false)
  }

  return (
    <>
      <div className="modal" onClick={onClose}>
        <div
          className="settings"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          onClick={(e) => e.stopPropagation()}
        >
        {/* 头部 */}
        <header className="settings__head">
          <div className="settings__titles">
            <h2 id="settings-title" className="settings__title">设置</h2>
            <p className="settings__sub">个性化配置 · 修改即时生效</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭" aria-label="关闭设置">
            <X size={16} />
          </button>
        </header>

        {/* 主体：左分类 + 右内容 */}
        <div className="settings__body">
          <nav className="set-nav" aria-label="设置分类">
            {(['基础', '智能', '系统'] as const).map((group) => (
              <div key={group} className="set-nav__group">
                <p className="set-nav__group-label">{group}</p>
                {tabs
                  .filter((tab) => tab.group === group)
                  .map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      className="set-nav__item"
                      data-active={activeTab === tab.key}
                      aria-current={activeTab === tab.key ? 'page' : undefined}
                      onClick={() => setActiveTab(tab.key)}
                    >
                      <span className="set-nav__icon">{tab.icon}</span>
                      <span className="set-nav__label">{tab.label}</span>
                      {tab.key === 'ai' && isAIValid && (
                        <span className="set-nav__dot" title="配置完整" />
                      )}
                    </button>
                  ))}
              </div>
            ))}
          </nav>

          <div className="settings__content">
            {/* ------------------------------ 通用 ------------------------------ */}
            {activeTab === 'general' && (
              <section className="set-section">
                <h3 className="set-section__title">外观</h3>
                <p className="set-section__desc">深色适合夜间长时间排查，浅色适合投屏演示。</p>
                <div className="theme-pick">
                  {themeOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className="theme-pick__card"
                      data-active={theme === option.value}
                      onClick={() => setTheme(option.value)}
                    >
                      <span className="theme-pick__glyph">{option.icon}</span>
                      <span className="theme-pick__text">
                        <span className="theme-pick__name">{option.label}</span>
                        <span className="theme-pick__desc">{option.desc}</span>
                      </span>
                      {theme === option.value && (
                        <span className="theme-pick__check">
                          <Check size={11} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>

                <h3 className="set-section__title">界面字号</h3>
                <p className="set-section__desc">
                  影响侧栏、表格、菜单等界面文字；代码编辑器可在编辑器工具栏单独调整。
                </p>
                <div className="set-row">
                  <div className="set-row__text">
                    <span className="set-row__name">字号大小</span>
                    <span className="set-row__desc">
                      当前 <span className="mono">{fontSize}px</span>（12–20px）
                    </span>
                  </div>
                  <div className="set-stepper">
                    <button
                      type="button"
                      className="set-stepper__btn"
                      onClick={() => setFontSize(Math.max(12, fontSize - 1))}
                      disabled={fontSize <= 12}
                      title="减小"
                      aria-label="减小字号"
                    >
                      <Minus size={13} />
                    </button>
                    <span className="set-stepper__val mono">{fontSize}px</span>
                    <button
                      type="button"
                      className="set-stepper__btn"
                      onClick={() => setFontSize(Math.min(20, fontSize + 1))}
                      disabled={fontSize >= 20}
                      title="增大"
                      aria-label="增大字号"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                </div>

                <div className="set-row set-row--stack">
                  <div className="set-row__text">
                    <span className="set-row__name">快捷档位</span>
                    <span className="set-row__desc">一键切换到常用字号</span>
                  </div>
                  <div className="seg set-seg">
                    {fontSizeOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="seg__item"
                        data-active={fontSize === option.value}
                        onClick={() => setFontSize(option.value)}
                      >
                        {option.label}
                        <span className="mono set-seg__num">{option.value}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <h3 className="set-section__title">语言</h3>
                <p className="set-section__desc">界面语言固定为简体中文。</p>
                <div className="set-row">
                  <div className="set-row__text">
                    <span className="set-row__name">界面语言</span>
                    <span className="set-row__desc">当前版本仅提供简体中文</span>
                  </div>
                  <select className="select set-row__control" value="zh-CN" disabled aria-label="界面语言">
                    <option value="zh-CN">简体中文</option>
                  </select>
                </div>
              </section>
            )}

            {/* ------------------------------ 编辑器 ---------------------------- */}
            {activeTab === 'editor' && (
              <section className="set-section">
                <h3 className="set-section__title">编辑器</h3>
                <p className="set-section__desc">SQL 代码编辑器的缩进等偏好；字号可在编辑器工具栏单独调整。</p>
                <div className="set-row set-row--stack">
                  <div className="set-row__text">
                    <span className="set-row__name">SQL 缩进</span>
                    <span className="set-row__desc">格式化语句时使用的缩进宽度，随查询设置保存</span>
                  </div>
                  <div className="seg set-seg">
                    {[2, 4].map((size) => (
                      <button
                        key={size}
                        type="button"
                        className="seg__item"
                        data-active={size === 2}
                        disabled
                      >
                        <span className="mono">{size}</span> 空格
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {/* ------------------------------ 快捷键 ---------------------------- */}
            {activeTab === 'keys' && (
              <section className="set-section">
                <h3 className="set-section__title">快捷键</h3>
                <p className="set-section__desc">当前版本为固定键位，后续将支持自定义。</p>
                {shortcutGroups.map((group) => (
                  <div key={group.title} className="set-kbd-group">
                    <p className="set-kbd-group__title">{group.title}</p>
                    <ul className="set-kbdlist">
                      {group.items.map((item) => (
                        <li key={item.name} className="set-kbdlist__row">
                          <span className="set-kbdlist__name">{item.name}</span>
                          <span className="set-kbdlist__keys">
                            {item.keys.map((key) => (
                              <kbd key={key} className="set-kbd">{key}</kbd>
                            ))}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            )}

            {/* ------------------------------- AI ------------------------------- */}
            {activeTab === 'ai' && (
              <section className="set-section">
                <h3 className="set-section__title">AI 助手</h3>
                <p className="set-section__desc">在右侧侧栏用自然语言生成并执行 SQL。</p>
                <div className="set-row">
                  <div className="set-row__text">
                    <span className="set-row__name">启用 AI 助手</span>
                    <span className="set-row__desc">智能 SQL 生成与数据分析</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={aiConfig.enabled}
                      onChange={() => setAIConfig({ enabled: !aiConfig.enabled })}
                      aria-label="启用 AI 助手"
                    />
                    <span className="switch__track" />
                  </label>
                </div>

                {aiConfig.enabled && (
                  <>
                    <h3 className="set-section__title">接口格式</h3>
                    <p className="set-section__desc">决定请求走哪套 HTTP 协议；两种格式都支持自定义 Base URL。</p>
                    <div className="form-field set-field">
                      <select
                        className="select"
                        value={aiConfig.apiFormat || 'openai-compatible'}
                        onChange={(e) => setAIConfig({ apiFormat: e.target.value as AIApiFormat })}
                        aria-label="接口格式"
                      >
                        {apiFormatOptions.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <p className="form-field__hint">{currentFormat.hint}</p>
                    </div>

                    <div className="form-field set-field">
                      <label className="form-field__label" htmlFor="settings-base-url">Base URL</label>
                      <input
                        id="settings-base-url"
                        type="text"
                        value={aiConfig.baseUrl || ''}
                        onChange={(e) => setAIConfig({ baseUrl: e.target.value })}
                        placeholder={currentFormat.baseUrlPlaceholder}
                        className="input mono"
                      />
                      <p className="form-field__hint">通常以 <span className="mono">/v1</span> 结尾，可填完整端点。</p>
                    </div>

                    <div className="form-field set-field">
                      <label className="form-field__label" htmlFor="settings-api-key">API Key</label>
                      <div className="set-input-group">
                        <input
                          id="settings-api-key"
                          type={showApiKey ? 'text' : 'password'}
                          value={aiConfig.apiKey}
                          onChange={(e) => setAIConfig({ apiKey: e.target.value })}
                          placeholder="sk-..."
                          className="input mono"
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className="set-input-group__btn"
                          onClick={() => setShowApiKey(!showApiKey)}
                          title={showApiKey ? '隐藏' : '显示'}
                          aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                        >
                          {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                      <p className="form-field__hint">API Key 将加密存储在本地。</p>
                    </div>

                    <div className="form-field set-field">
                      <div className="ai-model-head">
                        <span className="form-field__label">模型</span>
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={() => void handleFetchModels()}
                          disabled={fetchingModels}
                          title="从服务端拉取模型列表"
                        >
                          <RefreshCw size={12} className={fetchingModels ? 'spin' : ''} />
                          {fetchingModels ? '获取中…' : '获取模型'}
                        </button>
                      </div>

                      <div className="ai-model-list">
                        {modelRows.map((model, index) => (
                          <div className="ai-model-row" key={index}>
                            <button
                              type="button"
                              className="ai-model-row__current"
                              data-active={!!model && aiConfig.model === model}
                              onClick={() => model && setAIConfig({ model })}
                              title="设为当前模型"
                              aria-label="设为当前模型"
                            >
                              <Check size={12} />
                            </button>
                            <input
                              className="input mono"
                              value={model}
                              onChange={(e) => setModelRow(index, e.target.value)}
                              placeholder="模型名称，如 deepseek-chat"
                            />
                            <button
                              type="button"
                              className="icon-btn icon-btn--xs icon-btn--danger"
                              onClick={() => removeModelRow(index)}
                              title="移除这个模型"
                              aria-label="移除这个模型"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        ))}
                        <button type="button" className="btn btn--sm ai-model-add" onClick={addModelRow}>
                          <Plus size={12} />
                          添加模型
                        </button>
                      </div>

                      {modelError && <p className="form-field__error">{modelError}</p>}
                      <p className="form-field__hint">
                        打勾的是当前模型；可在对话窗口随时切换。生成温度 <span className="mono">{aiConfig.temperature}</span>，最大输出 <span className="mono">{aiConfig.maxTokens}</span> tokens。
                      </p>
                    </div>

                    <div className="form-field set-field">
                      <label className="form-field__label" htmlFor="settings-max-tool-rounds">
                        工具调用轮数上限
                      </label>
                      <input
                        id="settings-max-tool-rounds"
                        type="number"
                        min={0}
                        step={1}
                        value={aiConfig.maxToolRounds ?? 24}
                        onChange={(e) =>
                          setAIConfig({ maxToolRounds: Math.max(0, Math.floor(Number(e.target.value) || 0)) })
                        }
                        className="input"
                      />
                      <p className="form-field__hint">
                        达到上限后会强制模型给出阶段性总结，不会停在半句话；填 <span className="mono">0</span> 表示不限制。建议 16–32。
                      </p>
                    </div>

                    <h3 className="set-section__title">执行安全</h3>
                    <p className="set-section__desc">按 SQL 危险等级决定是否需要人工确认。</p>
                    <div className="set-row">
                      <div className="set-row__text">
                        <span className="set-row__name">自动执行 SAFE 查询</span>
                        <span className="set-row__desc">SELECT 等只读语句免确认</span>
                      </div>
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={aiConfig.execution.safe.autoExecute}
                          onChange={(e) => patchExecution({ safe: { autoExecute: e.target.checked } })}
                          aria-label="自动执行 SAFE 级别查询"
                        />
                        <span className="switch__track" />
                      </label>
                    </div>

                    <div className="set-row">
                      <div className="set-row__text">
                        <span className="set-row__name">自动执行 WARNING 查询</span>
                        <span className="set-row__desc">INSERT / UPDATE / DELETE 免确认</span>
                      </div>
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={aiConfig.execution.warning.autoExecute}
                          onChange={(e) => patchExecution({ warning: { autoExecute: e.target.checked } })}
                          aria-label="自动执行 WARNING 级别查询"
                        />
                        <span className="switch__track" />
                      </label>
                    </div>

                    <div className="set-row set-row--indent">
                      <div className="set-row__text">
                        <span className="set-row__name">影响行数超过阈值时确认</span>
                        <span className="set-row__desc">对 WARNING 级别语句生效</span>
                      </div>
                      <span className="set-num-row">
                        <input
                          type="number"
                          className="input mono set-num-row__input"
                          value={aiConfig.execution.warning.maxRows}
                          onChange={(e) => patchExecution({ warning: { maxRows: parseInt(e.target.value) || 1000 } })}
                          aria-label="行数阈值"
                        />
                        <span className="set-num-row__unit">行</span>
                      </span>
                    </div>

                    <div className="set-row">
                      <div className="set-row__text">
                        <span className="set-row__name">危险操作需要二次确认</span>
                        <span className="set-row__desc">DROP / ALTER / 无 WHERE 删除</span>
                      </div>
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={aiConfig.execution.dangerous.requireDoubleConfirm}
                          onChange={(e) => patchExecution({ dangerous: { requireDoubleConfirm: e.target.checked } })}
                          aria-label="危险操作需要二次确认"
                        />
                        <span className="switch__track" />
                      </label>
                    </div>

                    <div className="set-banner" data-tone={isAIValid ? 'ok' : 'warn'}>
                      <span className="set-banner__icon">
                        {isAIValid ? <Check size={15} /> : <AlertCircle size={15} />}
                      </span>
                      <div className="set-banner__text">
                        <span className="set-banner__title">{isAIValid ? 'AI 助手已就绪' : '配置不完整'}</span>
                        <span className="set-banner__desc">
                          {isAIValid ? '可以开始使用 AI 功能。' : '请填写 API Key 和选择模型。'}
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </section>
            )}

            {/* ------------------------------ 关于 ------------------------------ */}
            {activeTab === 'about' && (
              <section className="set-section">
                <div className="set-about">
                  <div className="set-about__logo">R</div>
                  <div className="set-about__meta">
                    <span className="set-about__name">RemoteSQLite</span>
                    <span className="set-about__ver mono">v0.8.1</span>
                  </div>
                  <p className="set-about__desc">
                    远程 SQLite 数据库管理工具，通过 SSH 连接直接操作远程数据库，无需下载文件。
                  </p>
                  <p className="set-about__desc">
                    项目链接：
                    <a
                      className="set-about__link mono"
                      href="https://github.com/"
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      github.com
                    </a>
                  </p>
                  <div className="set-about__chips">
                    <span className="tag mono">Electron 28</span>
                    <span className="tag mono">React 18</span>
                    <span className="tag mono">Vite 5</span>
                    <span className="tag mono">ssh2</span>
                    <span className="tag mono">Monaco</span>
                  </div>
                </div>

                <h3 className="set-section__title">运行信息</h3>
                <div className="set-row">
                  <div className="set-row__text">
                    <span className="set-row__name">配置存储</span>
                    <span className="set-row__desc mono">remote-sqlite-storage</span>
                  </div>
                </div>
                <div className="set-row">
                  <div className="set-row__text">
                    <span className="set-row__name">当前主题 / 字号</span>
                    <span className="set-row__desc mono">
                      {theme} · {fontSize}px
                    </span>
                  </div>
                </div>
              </section>
            )}
          </div>
        </div>

        {/* 底部 */}
        <footer className="settings__foot">
          <span className="settings__spacer" />
          <button type="button" className="btn btn--primary" onClick={onClose}>
            完成
          </button>
        </footer>
      </div>
      </div>

      <AiModelCatalogDialog
        open={catalogOpen}
        candidates={catalogCandidates}
        selected={[...modelRows.filter(Boolean)]}
        onClose={() => setCatalogOpen(false)}
        onConfirm={handleCatalogConfirm}
      />
    </>
  )
}
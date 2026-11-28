import {
  X, Sun, Moon, Minus, Plus, Bot, Check, AlertCircle, Eye, EyeOff,
  SlidersHorizontal, FileCode2, Command, CircleDot,
} from 'lucide-react'
import { useState } from 'react'
import { useAppStore, type Theme } from '../stores/useAppStore'
import type { AIProvider } from '../types/ai'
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
  const [showApiKey, setShowApiKey] = useState(false)
  const [activeTab, setActiveTab] = useState<SettingsTab>('general')

  const themeOptions: { value: Theme; label: string; icon: React.ReactNode; desc: string }[] = [
    { value: 'dark', label: '深色模式', icon: <Moon size={20} />, desc: '经典暗色，护眼舒适' },
    { value: 'light', label: '浅色模式', icon: <Sun size={20} />, desc: '明亮清晰，投影更易读' },
  ]

  const fontSizeOptions = [
    { value: 12, label: '小' },
    { value: 14, label: '默认' },
    { value: 16, label: '中' },
    { value: 18, label: '大' },
  ]

  const providerOptions: { value: AIProvider; label: string }[] = [
    { value: 'openai', label: 'OpenAI' },
    { value: 'openai-compatible', label: 'OpenAI 兼容 API' },
  ]

  const modelOptions: Record<AIProvider, string[]> = {
    openai: ['gpt-4', 'gpt-4-turbo', 'gpt-3.5-turbo'],
    'openai-compatible': ['自定义'],
  }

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

  return (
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
                <p className="set-section__desc">作为界面基准字号，整体界面与表格密度同步缩放（10–24px）。</p>
                <div className="set-row">
                  <div className="set-row__text">
                    <span className="set-row__name">基准字号</span>
                    <span className="set-row__desc">当前 <span className="mono">{fontSize}px</span></span>
                  </div>
                  <div className="set-stepper">
                    <button
                      type="button"
                      className="set-stepper__btn"
                      onClick={() => setFontSize(Math.max(10, fontSize - 1))}
                      disabled={fontSize <= 10}
                      title="减小"
                      aria-label="减小字号"
                    >
                      <Minus size={13} />
                    </button>
                    <span className="set-stepper__val mono">{fontSize}px</span>
                    <button
                      type="button"
                      className="set-stepper__btn"
                      onClick={() => setFontSize(Math.min(24, fontSize + 1))}
                      disabled={fontSize >= 24}
                      title="增大"
                      aria-label="增大字号"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                </div>

                <div className="set-row set-row--stack">
                  <div className="set-row__text">
                    <span className="set-row__name">预设档位</span>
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
                    <h3 className="set-section__title">服务商</h3>
                    <p className="set-section__desc">凭据加密保存在本机，不会随查询发送到远端服务器。</p>
                    <div className="seg set-seg set-seg--block">
                      {providerOptions.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          className="seg__item"
                          data-active={aiConfig.provider === option.value}
                          onClick={() => setAIConfig({ provider: option.value })}
                        >
                          {option.label}
                        </button>
                      ))}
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

                    {aiConfig.provider === 'openai-compatible' && (
                      <div className="form-field set-field">
                        <label className="form-field__label" htmlFor="settings-base-url">Base URL</label>
                        <input
                          id="settings-base-url"
                          type="text"
                          value={aiConfig.baseUrl || ''}
                          onChange={(e) => setAIConfig({ baseUrl: e.target.value })}
                          placeholder="https://api.example.com/v1"
                          className="input mono"
                        />
                        <p className="form-field__hint">需兼容 OpenAI Chat Completions 协议。</p>
                      </div>
                    )}

                    <div className="form-field set-field">
                      <label className="form-field__label" htmlFor="settings-model">模型</label>
                      {aiConfig.provider === 'openai' ? (
                        <div className="set-pills" role="group" aria-label="模型">
                          {modelOptions['openai'].map((model) => (
                            <button
                              key={model}
                              type="button"
                              className="set-pill mono"
                              data-active={aiConfig.model === model}
                              onClick={() => setAIConfig({ model })}
                            >
                              {model}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <input
                          id="settings-model"
                          type="text"
                          value={aiConfig.model}
                          onChange={(e) => setAIConfig({ model: e.target.value })}
                          placeholder="输入模型名称"
                          className="input mono"
                        />
                      )}
                      <p className="form-field__hint">生成温度 <span className="mono">{aiConfig.temperature}</span>，最大输出 <span className="mono">{aiConfig.maxTokens}</span> tokens。</p>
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
  )
}
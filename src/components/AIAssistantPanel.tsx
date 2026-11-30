/**
 * AI 助手面板
 *
 * 视觉：与 `.ai-dock`（Layout 右侧停靠区）配套的 1px 线式分层。
 * 逻辑：会话管理、快捷提问、流式接收、危险操作确认全部走 `window.electronAPI.ai`，
 * 在 Tauri 下由 `src/lib/bridge` 转发到 Rust 侧。
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import {
  Bot,
  Send,
  Loader2,
  Sparkles,
  Database,
  MessageSquare,
  Trash2,
  Plus,
  AlertCircle,
  PanelRightClose,
  PanelTopClose,
  PanelRightOpen,
  ListTree,
  Table2,
  BarChart3,
  Zap,
  Cpu,
} from 'lucide-react'
import { useAIStore } from '../stores/useAIStore'
import { useAppStore } from '../stores/useAppStore'
import type { DatabaseContext } from '../types/ai'
import { ChatMessage } from './ai/ChatMessage'
import { ConfirmationDialog } from './ai/ConfirmationDialog'
import '../styles/ai.css'

interface AIAssistantPanelProps {
  isOpen: boolean
  onClose: () => void
}

const QUICK_ACTIONS = [
  { key: 'schema', label: '分析结构', icon: ListTree, desc: '列出所有表及其关系' },
  { key: 'sample', label: '查看样本', icon: Table2, desc: '查询每个表的前 5 条数据' },
  { key: 'stats', label: '统计数据', icon: BarChart3, desc: '统计每个表的行数' },
  { key: 'optimize', label: '优化建议', icon: Zap, desc: '分析性能与索引' },
] as const

export default function AIAssistantPanel({ isOpen: _isOpen, onClose }: AIAssistantPanelProps) {
  const [input, setInput] = useState('')
  const [showSessions, setShowSessions] = useState(false)
  const [isPopout, setIsPopout] = useState(
    typeof window !== 'undefined' && window.location.hash.includes('popout/ai'),
  )
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // 挂载时从主进程加载持久化的会话列表
  useEffect(() => {
    if (!isPopout) {
      useAIStore.getState().loadSessionsFromMain()
    }
  }, [isPopout])

  // 监听弹出窗口关闭事件（主窗口模式）
  useEffect(() => {
    const cleanup = (window as any).electronAPI?.ai?.onPopoutClosed?.(() => {
      setIsPopout(false)
      useAIStore.getState().setPanelOpen(true)
    })
    return () => cleanup?.()
  }, [])

  // 弹出窗口模式：从 URL 参数获取会话 ID，从主进程加载会话数据
  useEffect(() => {
    if (!isPopout) return

    const loadSessionFromMain = async () => {
      try {
        const hash = window.location.hash
        const queryString = hash.includes('?') ? hash.split('?')[1] : ''
        const params = new URLSearchParams(queryString)
        const sessionId = params.get('sessionId')
        if (!sessionId) return

        const result = await (window as any).electronAPI?.ai?.getSession(sessionId)
        if (result?.success && result.session) {
          useAIStore.setState({
            sessions: [result.session],
            currentSessionId: result.session.id,
            messages: result.session.messages || [],
          })
        }
      } catch (error) {
        console.error('[AI Popout] 加载会话失败:', error)
      }
    }

    void loadSessionFromMain()
  }, [isPopout])

  const { messages, streamState, isGenerating, stoppedReason, pendingConfirmation, currentSessionId } = useAIStore()

  // 弹出到独立窗口 / 还原
  const handlePopout = useCallback(async () => {
    const aiAPI = (window as any).electronAPI?.ai
    if (!aiAPI) return
    if (isPopout) {
      await aiAPI.closePopoutWindow?.()
      setIsPopout(false)
      useAIStore.getState().setPanelOpen(true)
    } else {
      const res = await aiAPI.openPopoutWindow?.(currentSessionId ?? undefined)
      if (res?.success) setIsPopout(true)
    }
  }, [isPopout, currentSessionId])

  const {
    sessions,
    createSession,
    switchSession,
    deleteSession,
    addUserMessage,
    addAIMessage,
    handleStreamEvent,
    setPendingConfirmation,
  } = useAIStore()

  const { activeConnectionId, currentDatabase, getActiveConnection } = useAppStore()
  const aiConfig = useAppStore((state) => state.aiConfig)
  const setAIConfig = useAppStore((state) => state.setAIConfig)

  // 对话窗口的模型候选 = 清单 ∪ 当前模型（清单为空时当前模型就是唯一选项）
  const modelOptions = (() => {
    const list = (Array.isArray(aiConfig.models) ? aiConfig.models : []).filter(Boolean)
    return aiConfig.model && !list.includes(aiConfig.model)
      ? [aiConfig.model, ...list]
      : list
  })()

  // 自动滚动到底部
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streamState.text])

  // 获取当前数据库上下文
  const getDatabaseContext = useCallback((): DatabaseContext | null => {
    const connection = getActiveConnection()
    if (!connection || !currentDatabase) return null

    return {
      connectionId: activeConnectionId || '',
      host: connection.host,
      port: connection.port,
      username: connection.username,
      dbPath: currentDatabase.path,
      dbName: currentDatabase.name,
      currentTable: undefined,
    }
  }, [activeConnectionId, currentDatabase, getActiveConnection])

  // 发送消息
  const handleSend = async (override?: string) => {
    const raw = (override ?? input).trim()
    if (!raw || isGenerating) return

    const context = getDatabaseContext()
    if (!context) {
      useAIStore.getState().setStreamError('请先连接数据库并打开一个数据库文件')
      return
    }

    const userContent = raw
    setInput('')

    // 确保有会话（必须在添加消息之前创建，否则 createSession 会重置消息列表）
    let sessionId = currentSessionId
    if (!sessionId) {
      sessionId = createSession(context)
    }

    addUserMessage(userContent)
    const aiMessageId = addAIMessage('')

    try {
      // 清理上一次流的监听器，避免重复注册导致每个 chunk 被多次处理
      useAIStore.getState().abortStream?.()

      const aiAPI = (window as any).electronAPI?.ai
      if (!aiAPI) throw new Error('AI API 未初始化')

      const abortFn = aiAPI.chatStream(
        { input: userContent, context, sessionId },
        {
          onStart: () => useAIStore.getState().startStreaming(),
          onChunk: (_streamId: string, chunk: any) => handleStreamEvent(chunk),
          onError: (_streamId: string, error: string) => {
            console.error('AI 流式错误:', error)
            useAIStore.getState().setStreamError(error)
          },
        },
      )

      useAIStore.setState({ abortStream: abortFn })
    } catch (error) {
      console.error('发送消息失败:', error)
      useAIStore.getState().updateMessage(aiMessageId, {
        content: `发送失败：${error instanceof Error ? error.message : '请重试'}`,
        type: 'error',
        isStreaming: false,
      })
    }
  }

  // 处理输入框回车
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
    }
  }

  // 处理快捷操作
  const handleQuickAction = (action: string) => {
    const context = getDatabaseContext()
    if (!context) {
      useAIStore.getState().setStreamError('请先连接数据库并打开一个数据库文件')
      return
    }

    const prompts: Record<string, string> = {
      schema: '请分析当前数据库的结构，列出所有表及其关系',
      sample: '请查询每个表的前5条样本数据',
      stats: '请统计每个表的行数',
      optimize: '请分析数据库性能，提供优化建议',
    }

    setInput(prompts[action] || '')
    inputRef.current?.focus()
  }

  // 创建新会话
  const handleNewSession = () => {
    const context = getDatabaseContext()
    if (context) createSession(context)
  }

  /** 危险 SQL 确认回执：把结果送回 Rust 侧待确认的 oneshot */
  const handleConfirm = async () => {
    if (!pendingConfirmation) return
    const op = pendingConfirmation as any
    const aiAPI = (window as any).electronAPI?.ai
    try {
      await aiAPI?.confirmExecution?.(op.id ?? op.executionId ?? '', true, op.operation)
    } catch (err) {
      console.error('确认执行失败:', err)
    } finally {
      setPendingConfirmation(null)
    }
  }

  const handleCancelConfirm = async () => {
    if (!pendingConfirmation) return
    const op = pendingConfirmation as any
    const aiAPI = (window as any).electronAPI?.ai
    try {
      await aiAPI?.confirmExecution?.(op.id ?? op.executionId ?? '', false, op.operation)
    } catch (err) {
      console.error('取消执行失败:', err)
    } finally {
      setPendingConfirmation(null)
    }
  }

  const hasDatabase = !!currentDatabase
  const toolLabel =
    streamState.currentTool === 'get_database_schema'
      ? '获取数据库结构'
      : streamState.currentTool === 'execute_query'
        ? '执行查询'
        : streamState.currentTool === 'analyze_data'
          ? '分析数据'
          : '处理中'

  return (
    <div className="ai-panel">
      {/* 头部 */}
      <div className="ai-panel__head">
        <div className="ai-panel__brand">
          <span className="ai-panel__glyph">
            <Bot size={14} />
          </span>
          <div className="ai-panel__titlewrap">
            <h2 className="ai-panel__title">AI 助手</h2>
            <p className="ai-panel__sub">
              {hasDatabase ? (
                <>
                  <Database size={11} />
                  <span className="mono">{currentDatabase?.name}</span>
                </>
              ) : (
                '未连接数据库'
              )}
            </p>
          </div>
        </div>

        <div className="ai-panel__ops">
          <button
            type="button"
            onClick={() => setShowSessions(v => !v)}
            className={`icon-btn ${showSessions ? 'is-on' : ''}`}
            title="会话历史"
          >
            <MessageSquare size={13} />
          </button>
          <button
            type="button"
            onClick={() => void handlePopout()}
            disabled={isGenerating}
            className={`icon-btn ${isPopout ? 'is-on' : ''}`}
            title={isPopout ? '还原到侧边栏' : isGenerating ? 'AI 生成中，请稍候' : '弹出独立窗口'}
          >
            {isPopout ? <PanelRightOpen size={13} /> : <PanelTopClose size={13} />}
          </button>
          {!isPopout && (
            <button type="button" onClick={onClose} className="icon-btn" title="折叠侧边栏">
              <PanelRightClose size={13} />
            </button>
          )}
        </div>
      </div>

      {/* 会话列表 */}
      {showSessions && (
        <div className="ai-sessions">
          <div className="ai-sessions__head">
            <span>会话历史</span>
            <button type="button" className="ai-sessions__new" onClick={handleNewSession}>
              <Plus size={11} />
              新会话
            </button>
          </div>
          <div className="ai-sessions__list">
            {sessions.length === 0 ? (
              <p className="ai-sessions__empty">暂无会话</p>
            ) : (
              sessions.map(session => (
                <div
                  key={session.id}
                  onClick={() => {
                    switchSession(session.id)
                    setShowSessions(false)
                  }}
                  className={`ai-session ${session.id === currentSessionId ? 'is-on' : ''}`}
                >
                  <div className="ai-session__body">
                    <p className="ai-session__title">{session.title}</p>
                    <p className="ai-session__time mono">{new Date(session.updatedAt).toLocaleString()}</p>
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn--xs icon-btn--danger"
                    onClick={e => {
                      e.stopPropagation()
                      deleteSession(session.id)
                    }}
                    title="删除会话"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 快捷操作 */}
      <div className="ai-quick">
        {QUICK_ACTIONS.map(action => {
          const Icon = action.icon
          return (
            <button
              key={action.key}
              type="button"
              onClick={() => handleQuickAction(action.key)}
              disabled={!hasDatabase || isGenerating}
              className="ai-quick__item"
              title={action.desc}
            >
              <Icon size={11} />
              {action.label}
            </button>
          )
        })}
      </div>

      {/* 消息列表 */}
      <div className="ai-thread">
        {messages.length === 0 ? (
          <div className="ai-empty">
            <span className="ai-empty__glyph">
              <Sparkles size={18} />
            </span>
            <h3 className="ai-empty__title">AI 数据库助手</h3>
            <ul className="ai-empty__list">
              <li>生成并执行 SQL 查询</li>
              <li>分析数据库结构与关系</li>
              <li>统计数据、给优化建议</li>
              <li>诊断 SQL 报错</li>
            </ul>
            {!hasDatabase && (
              <div className="ai-empty__warn">
                <AlertCircle size={12} />
                请先连接数据库并打开一个数据库文件
              </div>
            )}
          </div>
        ) : (
          <>
            {messages.map((message, index) => (
              <ChatMessage
                key={message.id}
                message={message}
                isLast={index === messages.length - 1}
                streamState={index === messages.length - 1 ? streamState : undefined}
              />
            ))}
            {streamState.status === 'tool_calling' && (
              <div className="ai-tooling">
                <Loader2 size={12} className="spin" />
                正在{toolLabel}…
              </div>
            )}
            <div ref={messagesEndRef} />
          </>
        )}
      </div>

      {/* 熔断后的一键续跑 */}
      {stoppedReason && !isGenerating && (
        <div className="ai-continue">
          <span className="ai-continue__text">
            {stoppedReason === 'loop_detected'
              ? '检测到重复的工具调用，已先给出阶段性结论。'
              : '已达到工具调用轮数上限，已先给出阶段性结论。'}
          </span>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void handleSend('继续分析，接着上面的结果继续。')}
            disabled={!hasDatabase}
          >
            继续分析
          </button>
        </div>
      )}

      {/* 输入区 */}
      <div className="ai-compose">
        <div className="ai-compose__box">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={hasDatabase ? '描述你的需求，例如「列出最近 7 天的订单」…' : '请先连接数据库'}
            disabled={!hasDatabase || isGenerating}
            rows={input.split('\n').length > 3 ? 4 : 2}
            className="ai-compose__input"
          />
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!input.trim() || !hasDatabase || isGenerating}
            className="ai-compose__send"
            title="发送（Enter）"
          >
            {isGenerating ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
          </button>
        </div>
        <div className="ai-compose__bar">
          <label className="ai-model-pick" title="切换 AI 模型">
            <Cpu size={11} />
            <select
              value={aiConfig.model}
              onChange={(e) => setAIConfig({ model: e.target.value })}
              disabled={isGenerating || modelOptions.length === 0}
              aria-label="切换 AI 模型"
            >
              {modelOptions.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
          </label>
          <p className="ai-compose__hint mono">Enter 发送 · Shift+Enter 换行</p>
        </div>
      </div>

      {pendingConfirmation && (
        <ConfirmationDialog
          operation={pendingConfirmation}
          onConfirm={() => void handleConfirm()}
          onCancel={() => void handleCancelConfirm()}
        />
      )}
    </div>
  )
}
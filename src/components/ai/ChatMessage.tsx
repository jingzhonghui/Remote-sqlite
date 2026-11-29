/**
 * 聊天消息组件
 *
 * 渲染不同类型的消息：文本（Markdown）、SQL、查询结果、数据分析、错误。
 * 视觉走 `.msg*` 系列类名（见 styles/ai.css），SQL 代码块支持「执行 / 在编辑器中打开」，
 * 通过 `useAppStore.navigate` 跳到 SQL 编辑器。
 */

import { useState } from 'react'
import {
  User,
  Bot,
  Copy,
  Check,
  Play,
  FileEdit,
  AlertCircle,
  Terminal,
  BarChart3,
  Table2,
} from 'lucide-react'
import type { ChatMessage as ChatMessageModel } from '../../types/ai'
import { SAFETY_CONFIG } from '../../types/ai'
import { useAppStore } from '../../stores/useAppStore'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import 'highlight.js/styles/atom-one-dark.css'

interface StreamState {
  status: 'idle' | 'streaming' | 'tool_calling' | 'error'
  text: string
  currentTool?: string
  isTyping: boolean
}

interface ChatMessageProps {
  message: ChatMessageModel
  isLast?: boolean
  streamState?: StreamState
}

export function ChatMessage({ message, isLast, streamState }: ChatMessageProps) {
  const isUser = message.role === 'user'
  const isStreaming = !!isLast && !!message.isStreaming

  return (
    <div className={`msg ${isUser ? 'msg--user' : 'msg--ai'}`}>
      {/* 头像 */}
      <div className={`msg__avatar ${isUser ? 'msg__avatar--user' : 'msg__avatar--ai'}`}>
        {isUser ? <User size={12} /> : <Bot size={12} />}
      </div>

      {/* 消息内容 */}
      <div className="msg__body">
        {isUser ? (
          <div className="msg__bubble msg__bubble--user">{message.content}</div>
        ) : (
          <div className="msg__stack">
            {message.type === 'text' && (
              <TextMessage
                content={message.content}
                isStreaming={isStreaming}
                streamText={streamState?.text}
              />
            )}

            {message.type === 'sql' && message.sql && (
              <SQLMessage sql={message.sql} content={message.content} />
            )}

            {message.type === 'result' && message.result && (
              <ResultMessage result={message.result} />
            )}

            {message.type === 'analysis' && message.analysis && (
              <AnalysisMessage analysis={message.analysis} />
            )}

            {message.type === 'error' && (
              <ErrorMessage content={message.content} />
            )}
          </div>
        )}

        <p className="msg__time mono">{new Date(message.timestamp).toLocaleTimeString()}</p>
      </div>
    </div>
  )
}

/**
 * 文本消息（Markdown 渲染）
 */
function TextMessage({
  content,
  isStreaming,
  streamText,
}: {
  content: string
  isStreaming?: boolean
  streamText?: string
}) {
  const displayText = isStreaming ? streamText || content : content

  return (
    <div className="msg__text md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || '')
            const isInline = !match
            const codeStr = String(children).replace(/\n$/, '')

            if (isInline) {
              return (
                <code className="inline-code" {...props}>
                  {children}
                </code>
              )
            }

            return <CodeBlock code={codeStr} language={match ? match[1] : ''} />
          },
          pre({ children }) {
            return <>{children}</>
          },
          table({ children }) {
            return (
              <div className="msg__code">
                <table>{children}</table>
              </div>
            )
          },
        }}
      >
        {displayText}
      </ReactMarkdown>
      {isStreaming && <span className="msg__caret" />}
    </div>
  )
}

/**
 * Markdown 里的代码块
 */
function CodeBlock({ code, language }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  const isSQL = language === 'sql' || language === ''

  return (
    <div className="msg__code">
      <div className="msg__code-head">
        <span className="mono">{language || 'code'}</span>
        <div className="msg__code-ops">
          {isSQL && <span className="tag tag--accent">SQL</span>}
          <button type="button" onClick={handleCopy} className="icon-btn icon-btn--xs" title="复制">
            {copied ? <Check size={11} /> : <Copy size={11} />}
          </button>
        </div>
      </div>
      <pre>
        <code className="whitespace-pre">{code}</code>
      </pre>
    </div>
  )
}

/**
 * SQL 消息（带代码块和操作按钮）
 */
function SQLMessage({ sql, content }: { sql: string; content: string }) {
  const [copied, setCopied] = useState(false)
  const navigate = useAppStore(s => s.navigate)

  const handleCopy = () => {
    void navigator.clipboard.writeText(sql)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  const handleExecute = () => {
    navigate('sql', { sql })
  }

  const handleEdit = () => {
    navigate('sql', { sql })
  }

  return (
    <div className="msg__stack">
      {content && <p className="msg__text">{content}</p>}

      <div className="msg__code">
        <div className="msg__code-head">
          <span className="msg__code-ops">
            <Terminal size={11} />
            <span className="mono">SQL</span>
            <span className="tag tag--accent">{SAFETY_CONFIG.safe.label}</span>
          </span>
          <button type="button" onClick={handleCopy} className="icon-btn icon-btn--xs" title="复制">
            {copied ? <Check size={11} /> : <Copy size={11} />}
          </button>
        </div>

        <pre>
          <code className="whitespace-pre">{sql}</code>
        </pre>

        <div className="msg__code-head msg__code-head--foot">
          <button type="button" className="btn btn--primary btn--xs" onClick={handleExecute}>
            <Play size={11} />
            执行
          </button>
          <button type="button" className="btn btn--ghost btn--xs" onClick={handleEdit}>
            <FileEdit size={11} />
            在编辑器中打开
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * 查询结果消息
 */
function ResultMessage({ result }: { result: any }) {
  if (!result.success) {
    return (
      <div className="msg__bubble msg__bubble--error">
        <span className="msg__code-ops">
          <AlertCircle size={12} />
          执行失败
        </span>
        {result.message && <p className="mono" style={{ margin: '4px 0 0', fontSize: 'var(--fs-12)' }}>{result.message}</p>}
      </div>
    )
  }

  const columns: string[] = result.columns || []
  const rows: any[] = result.rows || []

  return (
    <div className="msg__stack">
      <div className="msg__code-ops" style={{ color: 'var(--fg-dim)', fontSize: 'var(--fs-12)' }}>
        <Table2 size={12} />
        <span>查询成功</span>
        <span className="tag tag--accent mono">{result.rowCount} 行</span>
      </div>

      {columns.length > 0 && rows.length > 0 && (
        <div className="msg__code" style={{ maxHeight: 240, overflow: 'auto' }}>
          <table className="msg__result">
            <thead>
              <tr>
                {columns.map((col: string) => (
                  <th key={col} className="mono">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 10).map((row: any, idx: number) => (
                <tr key={idx}>
                  {columns.map((col: string) => (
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
          {rows.length > 10 && (
            <div className="msg__code-head" style={{ justifyContent: 'center' }}>
              还有 {rows.length - 10} 行…
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 数据分析消息
 */
function AnalysisMessage({ analysis }: { analysis: any }) {
  return (
    <div className="msg__stack">
      <div className="msg__code-ops" style={{ color: 'var(--fg)', fontSize: 'var(--fs-13)' }}>
        <BarChart3 size={13} style={{ color: 'var(--accent)' }} />
        <span style={{ fontWeight: 600 }}>数据分析结果</span>
        <span className="tag tag--accent">{analysis.type}</span>
      </div>

      {analysis.summary && <p className="msg__text">{analysis.summary}</p>}

      {analysis.statistics && (
        <div className="msg__stats">
          {Object.entries(analysis.statistics)
            .slice(0, 4)
            .map(([key, value]) => (
              <div key={key} className="msg__stat">
                <p className="msg__stat-k">{key}</p>
                <p className="msg__stat-v mono">{String(value)}</p>
              </div>
            ))}
        </div>
      )}

      {analysis.insights && analysis.insights.length > 0 && (
        <div>
          <p className="msg__stat-k">关键洞察</p>
          <ul className="msg__insights">
            {analysis.insights.slice(0, 3).map((insight: string, idx: number) => (
              <li key={idx}>
                <span style={{ color: 'var(--accent)' }}>·</span>
                {insight}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * 错误消息
 */
function ErrorMessage({ content }: { content: string }) {
  return (
    <div className="msg__bubble msg__bubble--error">
      <span className="msg__code-ops" style={{ fontWeight: 600 }}>
        <AlertCircle size={12} />
        出错了
      </span>
      <p style={{ margin: '4px 0 0', fontSize: 'var(--fs-12)' }}>{content}</p>
    </div>
  )
}
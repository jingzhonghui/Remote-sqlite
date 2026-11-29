import { useState, useEffect, useCallback } from 'react'
import {
  Folder,
  File,
  ChevronLeft,
  Home,
  RefreshCw,
  X,
  Check,
  FileSpreadsheet,
  FolderOpen,
  AlertCircle,
  Loader2,
} from 'lucide-react'
import '../styles/filebrowser.css'

interface FileBrowserProps {
  isOpen: boolean
  connectionId: string
  initialPath?: string
  /** 叠在其他弹窗之上时传入更高的层级，避免遮罩挡住鼠标 */
  zIndex?: number
  onSelect: (path: string) => void
  onClose: () => void
}

interface FileItem {
  name: string
  type: 'file' | 'directory' | 'link'
  size: number
  modified: string
  isDbFile: boolean
}

interface DirectoryResult {
  success: boolean
  path: string
  parent: string | null
  items: FileItem[]
  message?: string
}

export default function FileBrowser({
  isOpen,
  connectionId,
  initialPath = '~',
  zIndex,
  onSelect,
  onClose,
}: FileBrowserProps) {
  const [currentPath, setCurrentPath] = useState(initialPath)
  const [items, setItems] = useState<FileItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedItem, setSelectedItem] = useState<FileItem | null>(null)
  const [pathHistory, setPathHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)

  const loadDirectory = useCallback(
    async (path: string) => {
      if (!connectionId) return

      setLoading(true)
      setError('')
      setSelectedItem(null)

      try {
        const result: DirectoryResult = await window.electronAPI.ssh.listDirectory(connectionId, path)

        if (result.success) {
          setCurrentPath(result.path)
          setItems(result.items)
        } else {
          setError(result.message || '无法加载目录')
          setItems([])
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载目录失败')
        setItems([])
      } finally {
        setLoading(false)
      }
    },
    [connectionId],
  )

  // 初始加载
  useEffect(() => {
    if (isOpen && connectionId) {
      void loadDirectory(initialPath)
      setPathHistory([initialPath])
      setHistoryIndex(0)
    }
  }, [isOpen, connectionId, initialPath, loadDirectory])

  const navigateTo = (path: string) => {
    const newHistory = pathHistory.slice(0, historyIndex + 1)
    newHistory.push(path)
    setPathHistory(newHistory)
    setHistoryIndex(newHistory.length - 1)
    void loadDirectory(path)
  }

  const navigateBack = () => {
    if (historyIndex > 0) {
      const newIndex = historyIndex - 1
      setHistoryIndex(newIndex)
      void loadDirectory(pathHistory[newIndex])
    }
  }

  const navigateUp = () => {
    if (currentPath === '~' || currentPath === '/') return
    const parent = currentPath.split('/').slice(0, -1).join('/') || '/'
    navigateTo(parent)
  }

  const fullPathOf = (item: FileItem) =>
    currentPath === '~' ? `~/${item.name}` : `${currentPath}/${item.name}`

  const handleItemClick = (item: FileItem) => {
    if (item.type === 'directory') {
      navigateTo(fullPathOf(item))
    } else {
      setSelectedItem(item)
    }
  }

  const handleItemDoubleClick = (item: FileItem) => {
    if (item.type === 'directory') {
      navigateTo(fullPathOf(item))
    } else if (item.isDbFile) {
      onSelect(fullPathOf(item))
    }
  }

  const handleSelect = () => {
    if (selectedItem?.isDbFile) onSelect(fullPathOf(selectedItem))
  }

  const formatSize = (bytes: number) => {
    if (!bytes) return '-'
    const units = ['B', 'KB', 'MB', 'GB']
    let size = bytes
    let unitIndex = 0
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024
      unitIndex++
    }
    return `${size.toFixed(1)} ${units[unitIndex]}`
  }

  if (!isOpen) return null

  return (
    <div className="modal" role="dialog" aria-modal="true" style={zIndex ? { zIndex } : undefined}>
      <div className="modal__backdrop" onClick={onClose} />

      <div className="modal__panel fb">
        {/* 头部 */}
        <div className="modal__head">
          <div className="modal__headtext">
            <h2 className="modal__title">选择数据库文件</h2>
            <p className="modal__sub">浏览远程服务器上的 SQLite 数据库文件</p>
          </div>
          <button type="button" onClick={onClose} className="icon-btn" title="关闭">
            <X size={13} />
          </button>
        </div>

        {/* 工具条 */}
        <div className="fb__bar">
          <button
            type="button"
            onClick={navigateBack}
            disabled={historyIndex <= 0}
            className="icon-btn"
            title="后退"
          >
            <ChevronLeft size={13} />
          </button>
          <button type="button" onClick={() => loadDirectory(currentPath)} disabled={loading} className="icon-btn" title="刷新">
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
          <button
            type="button"
            onClick={navigateUp}
            disabled={currentPath === '~' || currentPath === '/'}
            className="icon-btn"
            title="上级目录"
          >
            <FolderOpen size={13} />
          </button>
          <button type="button" onClick={() => navigateTo('~')} className="icon-btn" title="主目录">
            <Home size={13} />
          </button>

          <div className="fb__path mono" title={currentPath}>
            {currentPath}
          </div>
        </div>

        {/* 文件列表 */}
        <div className="fb__list">
          {loading ? (
            <div className="fb__state">
              <Loader2 size={18} className="spin" />
              <p>加载中…</p>
            </div>
          ) : error ? (
            <div className="fb__state fb__state--error">
              <AlertCircle size={18} />
              <p className="mono">{error}</p>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => loadDirectory(currentPath)}>
                重试
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="fb__state">
              <Folder size={18} />
              <p>空目录</p>
            </div>
          ) : (
            <div className="fb__rows">
              {items.map(item => (
                <div
                  key={item.name}
                  onClick={() => handleItemClick(item)}
                  onDoubleClick={() => handleItemDoubleClick(item)}
                  className="fb__row"
                  data-selected={selectedItem?.name === item.name || undefined}
                  data-db={item.isDbFile || undefined}
                >
                  <span className="fb__icon">
                    {item.type === 'directory' ? (
                      <Folder size={13} />
                    ) : item.isDbFile ? (
                      <FileSpreadsheet size={13} />
                    ) : (
                      <File size={13} />
                    )}
                  </span>
                  <span className="fb__name">{item.name}</span>
                  <span className="fb__meta mono">{item.type === 'directory' ? '目录' : formatSize(item.size)}</span>
                  <span className="fb__meta mono fb__meta--date">{item.modified}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 底部 */}
        <div className="modal__foot fb__foot">
          <div className="fb__hint">
            {selectedItem ? (
              selectedItem.isDbFile ? (
                <span className="fb__hint--ok">已选择：{selectedItem.name}</span>
              ) : (
                <span className="fb__hint--warn">请选择 .db / .sqlite / .sqlite3 文件</span>
              )
            ) : (
              '单击选择文件，双击打开文件夹'
            )}
          </div>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn--primary" onClick={handleSelect} disabled={!selectedItem?.isDbFile}>
            <Check size={12} />
            选择此文件
          </button>
        </div>
      </div>
    </div>
  )
}
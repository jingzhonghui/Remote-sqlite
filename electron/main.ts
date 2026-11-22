import { app, BrowserWindow, ipcMain, Menu, dialog } from 'electron'
import path from 'path'
import { fileURLToPath } from 'url'
import crypto from 'crypto'
import { SSHService } from './services/sshService'
import { SQLiteService } from './services/sqliteService'
import { LocalSQLiteService } from './services/localSqliteService'
import { initializeAI, registerAIIPC } from './ai'

// 为 LangChain 提供全局 crypto 对象
if (typeof globalThis.crypto === 'undefined') {
  (globalThis as any).crypto = crypto
}

// ESM 中 __dirname 不可用，需要手动创建
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

let mainWindow: BrowserWindow | null = null
let popoutWindow: BrowserWindow | null = null
const sshService = new SSHService()
const localSqliteService = new LocalSQLiteService()
const sqliteService = new SQLiteService(sshService, localSqliteService)

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 600,
    icon: path.join(__dirname, '../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    titleBarStyle: 'hiddenInset',
    show: false,
  })

  // 加载应用
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// IPC 处理器
function setupIPC() {
  // SSH 连接管理
  ipcMain.handle('ssh:test-connection', async (_, config) => {
    return sshService.testConnection(config)
  })

  ipcMain.handle('ssh:connect', async (_, config) => {
    return sshService.connect(config)
  })

  ipcMain.handle('ssh:disconnect', async (_, connectionId) => {
    return sshService.disconnect(connectionId)
  })

  ipcMain.handle('ssh:list-connections', async () => {
    return sshService.listConnections()
  })

  // SQLite 操作
  ipcMain.handle('sqlite:execute', async (_, connectionId, dbPath, sql) => {
    return sqliteService.execute(connectionId, dbPath, sql)
  })

  ipcMain.handle('sqlite:query', async (_, connectionId, dbPath, sql) => {
    return sqliteService.query(connectionId, dbPath, sql)
  })

  ipcMain.handle('sqlite:get-tables', async (_, connectionId, dbPath) => {
    return sqliteService.getTables(connectionId, dbPath)
  })

  ipcMain.handle('sqlite:get-table-info', async (_, connectionId, dbPath, tableName) => {
    return sqliteService.getTableInfo(connectionId, dbPath, tableName)
  })

  ipcMain.handle('sqlite:get-indexes', async (_, connectionId, dbPath, tableName) => {
    return sqliteService.getIndexes(connectionId, dbPath, tableName)
  })

  // 本地文件选择
  ipcMain.handle('dialog:open-sqlite-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined as any, {
      title: '打开 SQLite 数据库',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'SQLite 数据库', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, paths: [] as string[] }
    }
    return { success: true, paths: result.filePaths }
  })

  // 关闭本地数据库句柄
  ipcMain.handle('sqlite:close-local', async (_, dbPath: string) => {
    localSqliteService.close(dbPath)
    return { success: true }
  })

  // 远程文件浏览
  ipcMain.handle('ssh:list-directory', async (_, connectionId, dirPath) => {
    return sshService.listDirectory(connectionId, dirPath)
  })

  // AI 助手 IPC
  registerAIIPC()

  // AI 弹出窗口
  ipcMain.handle('ai:open-popout', async (_, sessionId?: string) => {
    if (popoutWindow && !popoutWindow.isDestroyed()) {
      popoutWindow.focus()
      return { success: true }
    }

    // 构建 URL，携带会话 ID 参数
    // 注意：hash 路由的参数应该放在 hash 后面
    const baseUrl = process.env.VITE_DEV_SERVER_URL
      ? process.env.VITE_DEV_SERVER_URL
      : `file://${path.join(__dirname, '../dist/index.html').replace(/\\/g, '/')}`
    const hashRoute = '#/popout/ai'
    const sessionParam = sessionId ? `?sessionId=${sessionId}` : ''
    const url = `${baseUrl}${hashRoute}${sessionParam}`

    popoutWindow = new BrowserWindow({
      width: 520,
      height: 700,
      minWidth: 380,
      minHeight: 500,
      title: 'AI 助手',
      webPreferences: {
        preload: path.join(__dirname, 'preload.mjs'),
        contextIsolation: true,
        nodeIntegration: false,
      },
      show: false,
    })

    popoutWindow.loadURL(url)

    popoutWindow.once('ready-to-show', () => {
      popoutWindow?.show()
    })

    popoutWindow.on('closed', () => {
      popoutWindow = null
      // 通知主窗口 AI 面板已还原
      mainWindow?.webContents.send('ai:popout-closed')
    })

    return { success: true }
  })

  ipcMain.handle('ai:close-popout', async () => {
    if (popoutWindow && !popoutWindow.isDestroyed()) {
      popoutWindow.close()
    }
    return { success: true }
  })
}

// 移除默认菜单栏
Menu.setApplicationMenu(null)

app.whenReady().then(() => {
  createWindow()
  setupIPC()

  // 初始化 AI 模块
  initializeAI(sqliteService, sshService)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// 清理资源
app.on('before-quit', async () => {
  await sshService.disconnectAll()
  localSqliteService.closeAll()
})

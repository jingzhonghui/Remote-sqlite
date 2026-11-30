# AGENTS.md - RemoteSQLite

## 项目概述

跨平台桌面应用，通过 SSH 直接操作远程服务器上的 SQLite 数据库，无需下载数据库文件。同时支持直接打开本地 SQLite 文件。

**技术栈**: Tauri 2.12 + Rust（后端）+ React 18 + TypeScript + Vite 5 + Tailwind CSS + Zustand + Monaco Editor

> 版本 0.9.0 起由 Electron + ssh2 + better-sqlite3 迁移到 Tauri 2 + russh + rusqlite。
> Electron 实现保留在 git 历史中（0.9.0 之前的提交），当前 `electron/` 目录已删除。

## 目录结构

```
remote-sqlite/
├── src-tauri/                # Tauri 主进程（Rust）
│   ├── Cargo.toml
│   ├── tauri.conf.json       # 窗口/打包/CSP 配置
│   ├── capabilities/         # Tauri 权限声明
│   └── src/
│       ├── main.rs           # 二进制入口
│       ├── lib.rs            # Builder、插件注册、command 注册
│       ├── commands.rs       # 全部 #[tauri::command]
│       ├── state.rs          # AppState（连接池、AI 会话、popout 句柄）
│       ├── error.rs          # AppError / AppResult
│       └── services/
│           ├── ssh.rs            # russh：连接池、命令执行、目录浏览
│           ├── sqlite.rs         # 本地 rusqlite + 远程 sqlite3 -json
│           ├── split_statements.rs
│           ├── paging.rs         # 结果集分页
│           ├── store.rs          # 配置与连接持久化
│           └── ai/               # AI 助手（llm / agent / tools / safety / analytics ...）
├── src/                      # 渲染进程 (React)
│   ├── lib/bridge/index.ts   # ⭐ 注入 window.electronAPI 的兼容层
│   ├── components/
│   ├── pages/                # DatabasePage / SqlEditorPage / TableDesignerPage
│   ├── stores/               # Zustand 状态管理
│   ├── styles/               # 按页面拆分的 CSS
│   └── types/
├── package.json
├── vite.config.ts
└── docs/                     # 文档目录
```

## 开发命令

```bash
# 前端 dev server（端口 5280）
pnpm run dev

# 仅构建前端（产出 dist/）
pnpm run build

# 类型检查（不产出文件）
pnpm run typecheck

# 启动 Tauri 开发模式（自动拉起 dev server）
pnpm run tauri:dev

# 打包当前平台
pnpm run tauri:build

# 平台特定打包
pnpm run tauri:build:win      # NSIS 安装包
pnpm run tauri:build:linux    # AppImage + deb + rpm
```

## 关键配置

### Vite 配置 (`vite.config.ts`)

- 纯前端构建，不包含任何 Electron 插件
- 开发端口 **5280**（5173 落在 Windows Hyper-V/WinNAT 保留段 5161–5260 内，会报 `EACCES`）
- 产物 `dist/` 被 `tauri.conf.json` 的 `frontendDist` 引用

### Tauri 配置 (`src-tauri/tauri.conf.json`)

- `devUrl: http://localhost:5280`、`frontendDist: ../dist`
- `beforeDevCommand: pnpm run dev`、`beforeBuildCommand: pnpm run build`
- 窗口标签固定为 `main`；AI 悬浮窗由 `commands.rs::ai_open_popout` 动态创建（label `ai-popout`）
- CSP 显式声明，`connect-src` 需放行 `ipc:` 与 `http://ipc.localhost`

### 前端兼容层 (`src/lib/bridge/index.ts`)

- 在 `src/main.tsx` 渲染前调用，把 `window.electronAPI` 挂到全局
- 暴露四个命名空间：`ssh` / `sqlite` / `file` / `ai`，与原 Electron preload 的 API 形状保持一致
- 后端 command 名与前端调用名**不需要相同**，映射集中在 bridge 内

### 连接入口（0.9.x 第三轮调整：一条记录 = 一个库）

- 主导航只有三个页面：**数据浏览 / SQL 编辑器 / 可视化建表**；连接管理页已删除
- 数据页左侧**只有一个「连接」分组**，每条记录对应一个具体的数据库：
  - 本地记录：指向一个本机 `.db`（`kind:'local'` + `path`）
  - 远程记录：一台 SSH 服务器上的一个远端 `.db`（`kind:'ssh'` + `ssh` 配置 + `dbPath`；`dbPath` 可留空，首次双击时再选）
- 组头只有唯一的 `+`（`data-testid="add-connection-btn"`）→ `NewConnectionDialog`：**左侧选连接类型、右侧填对应信息**（不再是「先选类型再弹第二个窗」）
  - 本地：连接名称 + `.db` 文件路径（「选择」调系统文件选择器，名称默认文件名）
  - 远程：连接名称 / 主机地址 / 端口 / 用户名 / 认证（密码或私钥）/ 数据库路径；**只保存记录，不连接**
- 交互：**单击选中、双击打开**；已打开的记录双击只聚焦不重连
  - 右键菜单：打开 / 关闭连接 / 更换数据库（仅远程）/ 重命名 / 删除
  - 悬停行尾 `×` 删除；若该记录已打开，确认框会提示「正在使用，删除将先关闭连接」，确认后先 `closeStop` 再删记录
- 本地记录的后端 `connectionId` 仍是固定的 `'local'`（Rust `sqlite.rs::is_local` 只认它）；记录名只是前端一层命名，不要给本地记录分配独立后端 id
- 已打开库通过 `DatabaseInfo.recordId` 挂到记录下（`DbStop.id === recordId`），表查询一律用 `stop.db.connectionId`，不要用全局 `activeConnectionId`
- 复用逻辑在 `src/lib/connectSsh.ts`（连接 + 加入连接池 + 恢复上次打开的库），连接池 `configId` 与记录 id 一致
- 持久化：`connectionRecords`（`version: 1`），旧 `savedConnections` + `databases` 由 `useAppStore.ts::migrateLegacyState` 一次性迁移并回填 `recordId`
- 空状态统一用 `src/components/EmptyState.tsx` + `.empty-state` 样式，不要在各页重复写 `.ed-blank` / `.ds-empty` / `.db-empty-state`
- **`src/styles/connection.css` 由 `DatabasePage.tsx` 引入**：它提供 `.src-group` / `.src` 等对象浏览器样式；删页面时注意共享样式表会一起失效

## 架构要点

### IPC 通信

```
React → window.electronAPI.sqlite.query() → bridge → invoke('sqlite_query') → commands.rs → SQLiteService → SSHService → 远程 sqlite3 -json
```

- Rust 命令通过 `#[tauri::command]` 注册，带 `tauri::State` 的 async 命令统一返回 `AppResult<T>`
- **业务失败不抛 `Err`**，而是返回 `{ success: false, message }`，与前端既有判断逻辑对齐

### 状态管理

- Zustand + persist，存储键 `remote-sqlite-storage`，持久化 `connectionRecords`、`savedQueries`、`databases`、`currentDatabase`
- persist `version: 1` + `migrate`：把旧的 `savedConnections`（SSH 列表）+ `databases` 合并成「一条记录 = 一个库」的 `connectionRecords`，并回填 `databases[].recordId`
- 配置（主题/字号/AI 设置）落盘在 Tauri 的 app config 目录

### 远程命令执行流程

- `exec("sqlite3 -batch -json <path>")` → 写入 stdin → **必须 `eof()`** 才会开始执行
- `affectedRows` 通过在同一个 stdin 里追加 `SELECT changes() AS __affected;` 实现；每次 exec 都是新进程，跨进程比较无效
- 路径统一走 `ssh.rs::shell_quote_path`（先展开 `~` / `~user`，再单引号转义）

### 分页

- 仅对单条 `SELECT`/`WITH` 包裹：`SELECT * FROM (user_sql) LIMIT n OFFSET m`
- total 用 `SELECT COUNT(*) AS __cnt FROM (user_sql)`
- `PRAGMA` / `EXPLAIN` / 写操作原样执行，返回 `paged=false`
- `page_size` 合法范围 1–1000

### 远程 SQLite3 环境检测与自动安装

- 远程查询依赖 `sqlite3 -batch -json`，`-json` 输出模式自 **SQLite 3.33.0** 起提供，因此「已安装」不够，必须 `version >= 3.33.0`
- 检测在 SSH 连接成功后由前端调用 `ssh_check_sqlite` 完成（`src-tauri/src/services/sqlite_env.rs`），不阻断连接
- 缺失或版本过低时，前端自动调用 `ssh_install_sqlite`：仅支持 root 或**免密 sudo**（`sudo -n`），否则弹窗给出手动安装命令
- 包管理器按 `apt-get / dnf / yum / microdnf / apk / zypper / pacman / brew / pkg` 顺序识别；apt 遇到包索引缺失时会自动 `apt-get update` 后重试一次
- 旧发行版（CentOS 7、Ubuntu 20.04）系统源里的版本仍可能低于 3.33.0，此时只能提示用户升级系统或手动安装新版

### AI 助手

- Rust 侧直连 OpenAI 兼容 API（`reqwest` + rustls），自建 ReAct 循环
- 事件流顺序（前端 `useAIStore` 依赖）：`token → tool_start/tool_end → sql_result → analysis → confirmation_required → complete/error`
- API Key 用 `keyring 3` 存系统凭据库，不可用时降级为明文 `api-key.json`
- 危险 SQL 走 `ai_confirm`（唤醒 Rust 侧 `oneshot`）

## 发布流程

GitHub Actions (`.github/workflows/release.yml`)：
- 触发条件：推送 `v*.*.*` 标签
- 使用 `tauri-apps/tauri-action@v0`
- Windows：`windows-latest` + `--bundles nsis`
- Linux：`ubuntu-22.04` + `--bundles appimage,deb,rpm`
- 版本号从 tag 自动提取

## 常见陷阱

1. **裸 `cargo build` 产出的 exe 不能用**：没有注入前端产物，运行时会回退到 `devUrl`（localhost:5280）。验证必须用 `pnpm exec tauri build`。
2. **cargo 必须能在 PATH 里找到**：`%USERPROFILE%\.cargo\bin` 由 rustup 写入用户 PATH，但 Windows 的 `explorer.exe` 会一直持有登录时的旧 PATH 快照，**重启 VS Code 也未必生效**。报「无法将 cargo 项识别为 cmdlet」或 `failed to run 'cargo metadata' ... program not found` 时，临时解法：
   ```powershell
   $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
   ```
   彻底解法：注销重登（或重启资源管理器后再开终端）。
3. **vcvars 不是必需的**：普通终端里 `cl.exe` / `link.exe` 都不在 PATH 时，rustc / cc-rs 也能通过注册表找到 MSVC 工具链并编译 C 依赖。只有真的报 `link.exe` / `cl.exe` not found 时才需要：
   ```bat
   call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
   ```
4. **dev 构建必须关掉依赖的 debug 信息，否则 ring 编译失败**：本机 MSVC 14.44.35207 下，cc-rs 以 `/Z7` 编译 `ring` 的 C 源码会抛
   `cl: 命令行 error D8050 :无法执行 c1.dll: 未能将命令行放入调试记录中`。
   已实测排除：缺 vcvars（带 vcvars 仍失败）、路径/磁盘、`CFLAGS` 写法。唯一变量是 `/Z7`。
   `src-tauri/Cargo.toml` 因此固定配置：
   ```toml
   [profile.dev.package."*"]
   debug = false
   ```
   依赖不带 `/Z7`，本项目自身代码仍有 debug 信息。若把这段删掉，`pnpm run tauri:dev` 会重新踩 D8050。诊断手法：`CARGO_PROFILE_DEV_DEBUG=0 cargo build`。
5. **`russh` 不能用默认特性**（默认 `aws-lc-rs` 需要 NASM）：
   ```toml
   russh = { version = "0.60", default-features = false, features = ["ring", "flate2", "rsa"] }
   ```
6. **全局 `.input` / `.select` 是 `width: 100%`**：需要固定宽度时用双类选择器（`.input.pill-add__val`）并加 `!important`，否则样式会被覆盖。
7. **工具提示包装层不要写 `w-full`**：`Tooltip` 触发层若占满宽度，会把 flex 行内的标题挤压成竖排。
8. **远端 sqlite3 3.45.1 的 `-json` 把 BLOB 输出为 `u0000uffffffff`**：非 `0x` 形式，与旧 Electron 版一致；需精确取值时改写 SQL 用 `quote(col)`。
9. **统计内存不要按进程名**：`msedgewebview2.exe` 里有 Windows 系统自己的实例，必须按 `remote-sqlite.exe` 的进程树递归统计；清理时只 `taskkill /IM remote-sqlite.exe /T`。
10. **`loadTableData` 不能用旧闭包里的 `tabs` 查表**：新建标签页是在 `setTabs` 之后用 `setTimeout` 加载数据，此时组件还没重新渲染，`tabs.find` 找不到新记录，数据会永远不加载。创建时把 tab 对象显式传给 `loadTableData(tabId, override, tab)`。
11. **Monaco 的 15s 超时不能从应用启动计时**：SQL 页在后台以 `display:none` 挂载，若从启动就开始计时，用户晚点打开就会被误判为「加载失败」并永久降级成 textarea。`SqlEditorPage` 通过 `active` prop 只在页面可见后开始计时。
12. **Monaco worker 必须本地打包**：`main.tsx` 里设置 `MonacoEnvironment.getWorker`（`?worker` 导入 `editor.worker`），否则回退主线程会告警并在长 SQL 时卡 UI。
13. **dev 模式要给 WebView2 独立数据目录**：`cargo run` 出来的 debug 版和已安装正式版默认共用 `%LOCALAPPDATA%\com.jzh.remotesqlite\EBWebView`，正式版运行过之后再起 dev 会 panic：
    `Failed to create webview: WebView2 error: WindowsError(HRESULT(0x800700AA)「请求的资源在使用中」)`。
    `src-tauri/.cargo/config.toml` 已用 `WEBVIEW2_USER_DATA_FOLDER = { value = "target/dev-webview", relative = true }` 让 dev 走 `src-tauri/target/dev-webview`；该 `[env]` 只在 cargo 运行时生效，不影响打包产物。
    副作用：dev 窗口的 `localStorage` 独立，看不到正式版已保存的连接列表。
14. **从 E: 盘直接运行 release exe 会报 0x800700AA**：exe 在 E: 而 WebView2 数据目录在默认的 C:（`%LOCALAPPDATA%\com.jzh.remotesqlite`）时，创建 webview 抛 `ERROR_BUSY`。已实测：旧构建同样失败，与本轮代码无关；把 exe 复制到 C: 或把 `WEBVIEW2_USER_DATA_FOLDER` 指到 E: 同盘目录即可启动（dev 走 `target/dev-webview` 正因如此才一直正常）。NSIS 安装版默认装到 C:，不受影响。
    ```powershell
    $env:WEBVIEW2_USER_DATA_FOLDER = "E:\code\Remote-sqlite\.tmpwork\relrun\webview-data"
    .\src-tauri\target\release\remote-sqlite.exe
    ```

## 文档参考

- `docs/技术文档.md` - 技术架构说明
- `docs/产品需求文档.md` - 功能需求清单
- `.tmpwork/tauri-migration-plan.md` - Tauri 迁移方案（方案 A）
- `README.md` - 用户级使用说明
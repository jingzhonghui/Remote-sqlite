//! Tauri commands
//!
//! 与 Electron 版 `ipcMain.handle` 一一对应，返回结构与 `electron/preload.ts`
//! 中的 `window.electronAPI` 声明严格一致，前端只需换掉传输层。
//!
//! 约定：凡是带 `tauri::State` 的 async 命令一律返回 `AppResult<T>`。
//! 业务层面的「失败」不抛错，而是包在 `{ success: false, message }` 里返回，
//! 与 Electron 版的语义保持一致；只有真正不可表达的状态（如类型转换失败）才走 `Err`。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppResult;
use crate::services::ai::agent::{ConfirmAnswer, PendingConfirm};
use crate::services::ai::types::{ChatSession, DatabaseContext, StreamEvent};
use crate::services::ssh::{DirListing, SshConfig};
use crate::services::sqlite_env::{self, SqliteEnvStatus, SqliteInstallResult};
use crate::state::{ActiveStream, AppState};

// ---------------------------------------------------------------------------
// SSH
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct TestConnResult {
    pub success: bool,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub success: bool,
    pub connection_id: String,
    pub message: String,
}

#[tauri::command]
pub async fn ssh_test_connection(
    state: tauri::State<'_, AppState>,
    config: SshConfig,
) -> AppResult<TestConnResult> {
    Ok(match state.ssh.test_connection(&config).await {
        Ok(msg) => TestConnResult {
            success: true,
            message: msg,
        },
        Err(e) => TestConnResult {
            success: false,
            message: e.to_string(),
        },
    })
}

#[tauri::command]
pub async fn ssh_connect(
    state: tauri::State<'_, AppState>,
    config: SshConfig,
) -> AppResult<ConnectResult> {
    let requested_id = config.id.clone().unwrap_or_default();
    Ok(match state.ssh.connect(&config).await {
        Ok(id) => ConnectResult {
            success: true,
            connection_id: id,
            message: "连接成功".into(),
        },
        Err(e) => ConnectResult {
            success: false,
            connection_id: requested_id,
            message: e.to_string(),
        },
    })
}

#[tauri::command]
pub async fn ssh_disconnect(
    state: tauri::State<'_, AppState>,
    connection_id: String,
) -> AppResult<Value> {
    let ok = state.ssh.disconnect(&connection_id).await;
    // 顺带清掉该连接上的确认挂起点
    state.confirms.lock().await.clear();
    Ok(json!({ "success": ok }))
}

#[tauri::command]
pub async fn ssh_list_connections(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    let list = state.ssh.list_connections().await;
    Ok(serde_json::to_value(list).unwrap_or_else(|_| json!([])))
}

#[tauri::command]
pub async fn ssh_list_directory(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    dir_path: String,
) -> AppResult<DirListing> {
    state.ssh.list_directory(&connection_id, &dir_path).await
}

/// 检测远程 sqlite3 是否存在、版本是否满足 `-json`（≥ 3.33.0）以及能否自动安装
#[tauri::command]
pub async fn ssh_check_sqlite(
    state: tauri::State<'_, AppState>,
    connection_id: String,
) -> AppResult<SqliteEnvStatus> {
    sqlite_env::detect(&state.ssh, &connection_id).await
}

/// 在远程自动安装 sqlite3（仅 root 或免密 sudo）
#[tauri::command]
pub async fn ssh_install_sqlite(
    state: tauri::State<'_, AppState>,
    connection_id: String,
) -> AppResult<SqliteInstallResult> {
    sqlite_env::install(&state.ssh, &connection_id).await
}

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn sqlite_execute(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    db_path: String,
    sql: String,
) -> AppResult<Value> {
    let r = state.db.execute(&connection_id, &db_path, &sql).await;
    Ok(serde_json::to_value(r).unwrap_or_else(|_| json!({ "success": false })))
}

#[tauri::command]
pub async fn sqlite_query(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    db_path: String,
    sql: String,
) -> AppResult<Value> {
    let r = state.db.query(&connection_id, &db_path, &sql).await;
    Ok(serde_json::to_value(r)
        .unwrap_or_else(|_| json!({ "success": false, "columns": [], "rows": [] })))
}

/// 分页查询（新增能力）：只有单条 SELECT 才会真正分页
#[tauri::command]
pub async fn sqlite_query_page(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    db_path: String,
    sql: String,
    page: i64,
    page_size: i64,
) -> AppResult<Value> {
    let r = state
        .db
        .query_page(&connection_id, &db_path, &sql, page, page_size)
        .await;
    Ok(serde_json::to_value(r)
        .unwrap_or_else(|_| json!({ "success": false, "columns": [], "rows": [], "paged": false })))
}

#[tauri::command]
pub async fn sqlite_get_tables(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    db_path: String,
) -> AppResult<Value> {
    let r = state.db.get_tables(&connection_id, &db_path).await;
    Ok(serde_json::to_value(r).unwrap_or_else(|_| json!({ "success": false, "tables": [], "views": [] })))
}

#[tauri::command]
pub async fn sqlite_get_table_info(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    db_path: String,
    table_name: String,
) -> AppResult<Value> {
    let r = state
        .db
        .get_table_info(&connection_id, &db_path, &table_name)
        .await;
    Ok(serde_json::to_value(r).unwrap_or_else(|_| json!({ "success": false, "columns": [] })))
}

#[tauri::command]
pub async fn sqlite_get_indexes(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    db_path: String,
    table_name: String,
) -> AppResult<Value> {
    let r = state
        .db
        .get_indexes(&connection_id, &db_path, &table_name)
        .await;
    Ok(serde_json::to_value(r).unwrap_or_else(|_| json!({ "success": false, "indexes": [] })))
}

#[tauri::command]
pub async fn sqlite_close_local(state: tauri::State<'_, AppState>, db_path: String) -> AppResult<Value> {
    state.db.close_local(&db_path).await;
    Ok(json!({ "success": true }))
}

// ---------------------------------------------------------------------------
// 文件对话框
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn dialog_open_sqlite_file(app: AppHandle) -> AppResult<Value> {
    use tauri_plugin_dialog::DialogExt;

    let picked = app
        .dialog()
        .file()
        .set_title("打开 SQLite 数据库")
        .add_filter("SQLite 数据库", &["db", "sqlite", "sqlite3", "db3"])
        .add_filter("所有文件", &["*"])
        .blocking_pick_files();

    let paths: Vec<String> = match picked {
        Some(files) => files
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        None => Vec::new(),
    };
    let success = !paths.is_empty();
    Ok(json!({ "success": success, "paths": paths }))
}

// ---------------------------------------------------------------------------
// AI：配置
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn ai_get_config(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    Ok(serde_json::to_value(state.config_store.get()).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn ai_set_config(state: tauri::State<'_, AppState>, config: Value) -> AppResult<Value> {
    Ok(match state.config_store.update(&config) {
        Ok(_) => {
            state.refresh_agent_config().await;
            json!({ "success": true })
        }
        Err(e) => json!({ "success": false, "message": e.to_string() }),
    })
}

/// 拉取模型列表（`GET {baseUrl}/models`）。
///
/// `apiKey` 为空时回退到已保存的 Key，方便「先保存 Key 再点获取模型」。
#[tauri::command]
pub async fn ai_fetch_models(
    state: tauri::State<'_, AppState>,
    params: Value,
) -> AppResult<Value> {
    let base_url = params
        .get("baseUrl")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let provided_key = params
        .get("apiKey")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let api_key = if provided_key.trim().is_empty() {
        state.config_store.get().api_key
    } else {
        provided_key
    };

    Ok(
        match crate::services::ai::model_catalog::fetch_models(&base_url, &api_key).await {
            Ok(models) => json!({ "success": true, "models": models }),
            Err(message) => json!({ "success": false, "message": message }),
        },
    )
}

// ---------------------------------------------------------------------------
// AI：流式对话
// ---------------------------------------------------------------------------

/// 前端 `onStart` / `onChunk` / `onError` 回调的事件负载
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamStartPayload {
    stream_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamChunkPayload {
    stream_id: String,
    chunk: StreamEvent,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamErrorPayload {
    stream_id: String,
    error: String,
}

/// 发起一次流式对话
///
/// 立即返回 `{ success: true, streamId }`，内容通过 `ai:stream-start` /
/// `ai:stream-chunk` / `ai:stream-error` 事件推送（与 Electron 版一致）。
#[tauri::command]
pub async fn ai_chat_stream(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    params: Value,
) -> AppResult<Value> {
    // 每次对话前从磁盘重读配置：避免 UI 刚保存、Agent 快照还是旧值时误报「未配置」。
    state.refresh_agent_config().await;

    let input = params
        .get("input")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let context: DatabaseContext = params
        .get("context")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_default();
    let session_id = params
        .get("sessionId")
        .and_then(|v| v.as_str())
        .map(String::from);

    let stream_id = format!("stream_{}_{}", now_ms(), uuid::Uuid::new_v4().simple());
    let cancel = Arc::new(AtomicBool::new(false));

    state.streams.lock().await.insert(
        stream_id.clone(),
        ActiveStream {
            session_id: session_id.clone().unwrap_or_default(),
            cancel: cancel.clone(),
        },
    );

    let _ = app.emit(
        "ai:stream-start",
        StreamStartPayload {
            stream_id: stream_id.clone(),
        },
    );

    // 后台跑 ReAct 循环，命令立即返回
    let app_cb = app.clone();
    let sid_evt = stream_id.clone();
    let sid_final = stream_id.clone();
    let agent = state.agent.clone();
    let streams = state.streams.clone();
    tauri::async_runtime::spawn(async move {
        let app_evt = app_cb.clone();
        let emit = move |ev: StreamEvent| {
            let _ = app_evt.emit(
                "ai:stream-chunk",
                StreamChunkPayload {
                    stream_id: sid_evt.clone(),
                    chunk: ev,
                },
            );
        };
        let res = agent
            .chat_stream(&input, context, session_id, cancel, emit)
            .await;
        if let Err(e) = res {
            let msg = e.to_string();
            if !matches!(e, crate::error::AppError::Abort) {
                let _ = app_cb.emit(
                    "ai:stream-error",
                    StreamErrorPayload {
                        stream_id: sid_final.clone(),
                        error: msg,
                    },
                );
            }
        }
        streams.lock().await.remove(&sid_final);
    });

    Ok(json!({ "success": true, "streamId": stream_id }))
}

#[tauri::command]
pub async fn ai_abort_stream(state: tauri::State<'_, AppState>, stream_id: String) -> AppResult<Value> {
    if let Some(s) = state.streams.lock().await.get(&stream_id) {
        s.cancel.store(true, Ordering::SeqCst);
    }
    Ok(json!({ "success": true }))
}

/// 危险操作确认
///
/// `approved=false` 表示用户拒绝；`sql` 可选，表示用户改写了 SQL。
#[tauri::command]
pub async fn ai_confirm(
    state: tauri::State<'_, AppState>,
    execution_id: String,
    approved: bool,
    sql: Option<String>,
) -> AppResult<Value> {
    let mut map = state.confirms.lock().await;
    Ok(match map.remove(&execution_id) {
        Some(PendingConfirm { tx, .. }) => {
            let _ = tx.send(ConfirmAnswer {
                approved,
                execute_sql: sql,
            });
            json!({ "success": true })
        }
        None => json!({ "success": false, "message": "确认已失效" }),
    })
}

// ---------------------------------------------------------------------------
// AI：单轮能力与会话
// ---------------------------------------------------------------------------

fn ctx_of(params: &Value) -> AppResult<DatabaseContext> {
    Ok(params
        .get("context")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_default())
}

#[tauri::command]
pub async fn ai_generate_sql(state: tauri::State<'_, AppState>, params: Value) -> AppResult<Value> {
    let description = params
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    let context = ctx_of(&params)?;
    Ok(match state.agent.generate_sql(description, &context).await {
        Ok(mut v) => {
            v["success"] = json!(true);
            v
        }
        Err(e) => json!({ "success": false, "message": e.to_string() }),
    })
}

#[tauri::command]
pub async fn ai_diagnose_error(state: tauri::State<'_, AppState>, params: Value) -> AppResult<Value> {
    let sql = params.get("sql").and_then(|v| v.as_str()).unwrap_or_default();
    let error = params
        .get("error")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    let context = ctx_of(&params)?;
    Ok(match state.agent.diagnose_error(sql, error, &context).await {
        Ok(mut v) => {
            v["success"] = json!(true);
            v
        }
        Err(e) => json!({ "success": false, "message": e.to_string() }),
    })
}

#[tauri::command]
pub async fn ai_get_sessions(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    let sessions = state.agent.list_sessions();
    Ok(json!({ "success": true, "sessions": sessions }))
}

#[tauri::command]
pub async fn ai_get_session(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> AppResult<Value> {
    let session = state.agent.get_session(&session_id);
    Ok(json!({ "success": session.is_some(), "session": session }))
}

#[tauri::command]
pub async fn ai_delete_session(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> AppResult<Value> {
    Ok(json!({ "success": state.agent.delete_session(&session_id) }))
}

#[tauri::command]
pub async fn ai_sync_session(
    state: tauri::State<'_, AppState>,
    session: ChatSession,
) -> AppResult<Value> {
    Ok(match state.agent.upsert_session(session) {
        Ok(()) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "message": e.to_string() }),
    })
}

#[tauri::command]
pub async fn ai_clear_sessions(state: tauri::State<'_, AppState>) -> AppResult<Value> {
    Ok(match state.agent.clear_sessions() {
        Ok(()) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "message": e.to_string() }),
    })
}

// ---------------------------------------------------------------------------
// AI：弹出窗口
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn ai_open_popout(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    session_id: Option<String>,
) -> AppResult<Value> {
    let mut guard = state.popout.lock().await;
    if let Some(p) = guard.as_ref() {
        let _ = p.window.set_focus();
        return Ok(json!({ "success": true }));
    }

    let url = match session_id {
        Some(id) if !id.is_empty() => {
            format!("index.html#/popout/ai?sessionId={}", urlencode(&id))
        }
        _ => "index.html#/popout/ai".to_string(),
    };

    let win =
        tauri::WebviewWindowBuilder::new(&app, "ai-popout", tauri::WebviewUrl::App(url.into()))
            .title("AI 助手")
            .inner_size(520.0, 700.0)
            .min_inner_size(380.0, 500.0)
            .build()?;

    let app2 = app.clone();
    win.on_window_event(move |ev| {
        if matches!(ev, tauri::WindowEvent::Destroyed) {
            let _ = app2.emit("ai:popout-closed", ());
            if let Some(st) = app2.try_state::<AppState>() {
                let popout = st.popout.clone();
                tauri::async_runtime::spawn(async move {
                    *popout.lock().await = None;
                });
            }
        }
    });

    *guard = Some(crate::state::PopoutHandle { window: win });
    Ok(json!({ "success": true }))
}

#[tauri::command]
pub async fn ai_close_popout(app: AppHandle, state: tauri::State<'_, AppState>) -> AppResult<Value> {
    let mut guard = state.popout.lock().await;
    if let Some(p) = guard.take() {
        let _ = p.window.close();
    } else if let Some(w) = app.get_webview_window("ai-popout") {
        let _ = w.close();
    }
    Ok(json!({ "success": true }))
}

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 极简百分号编码（只需覆盖 query 参数里的 ASCII 与 UTF-8）
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 应用退出时的清理
pub async fn shutdown(state: &AppState) {
    state.ssh.disconnect_all().await;
    state.db.close_all().await;
}

/// 供窗口关闭时复用
pub fn db_of(state: &AppState) -> Arc<crate::services::sqlite::DbService> {
    state.db.clone()
}
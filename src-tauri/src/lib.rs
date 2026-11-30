//! RemoteSQLite — Tauri 2 版
//!
//! 模块划分：
//! - `error`：统一错误类型
//! - `services`：SSH / SQLite / 分页 / 语句切分 / 设置存储 / AI
//! - `commands`：暴露给前端的 Tauri commands（与 Electron IPC 一一对应）
//! - `state`：全局应用状态

pub mod commands;
pub mod error;
pub mod services;
pub mod state;

use tauri::Manager;

pub fn run() {
    let mut builder = tauri::Builder::default();

    // 单实例：第二次启动时聚焦已有窗口
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |app, _argv, _cwd| {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            },
        ));
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            // 让日志与配置文件落在可预测的位置
            if std::env::var_os("RUST_LOG").is_none() {
                std::env::set_var("RUST_LOG", "info");
            }
            app.manage(state::AppState::new(data_dir));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // SSH
            commands::ssh_test_connection,
            commands::ssh_connect,
            commands::ssh_disconnect,
            commands::ssh_list_connections,
            commands::ssh_list_directory,
            commands::ssh_check_sqlite,
            commands::ssh_install_sqlite,
            // SQLite
            commands::sqlite_execute,
            commands::sqlite_query,
            commands::sqlite_query_page,
            commands::sqlite_get_tables,
            commands::sqlite_get_table_info,
            commands::sqlite_get_indexes,
            commands::sqlite_close_local,
            // 文件
            commands::dialog_open_sqlite_file,
            // AI
            commands::ai_get_config,
            commands::ai_set_config,
            commands::ai_fetch_models,
            commands::ai_chat_stream,
            commands::ai_abort_stream,
            commands::ai_confirm,
            commands::ai_generate_sql,
            commands::ai_diagnose_error,
            commands::ai_get_sessions,
            commands::ai_get_session,
            commands::ai_delete_session,
            commands::ai_sync_session,
            commands::ai_clear_sessions,
            commands::ai_open_popout,
            commands::ai_close_popout,
        ])
        .build(tauri::generate_context!())
        .expect("启动 RemoteSQLite 失败")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<state::AppState>().inner().clone();
                tauri::async_runtime::block_on(async move {
                    commands::shutdown(&state).await;
                });
            }
        });
}
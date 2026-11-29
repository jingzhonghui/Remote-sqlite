//! 全局应用状态
//!
//! 用 `tauri::State<AppState>` 注入到每个 command。
//! 内部全部是 `Arc`，克隆成本极低。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use tokio::sync::Mutex;

use crate::services::ai::agent::ConfirmMap;
use crate::services::ai::{Agent, AiConfigStore};
use crate::services::sqlite::DbService;
use crate::services::ssh::SshService;
use crate::services::store::Store;

/// 一次活跃的流式对话
pub struct ActiveStream {
    pub session_id: String,
    pub cancel: Arc<AtomicBool>,
}

/// 弹出窗口句柄（Electron 版的 ai:open-popout）
pub struct PopoutHandle {
    pub window: tauri::WebviewWindow,
}

#[derive(Clone)]
pub struct AppState {
    pub ssh: Arc<SshService>,
    pub db: Arc<DbService>,
    pub store: Store,
    pub config_store: AiConfigStore,
    pub agent: Arc<Agent>,
    pub confirms: ConfirmMap,
    /// streamId → 活跃流（用于 abort）
    pub streams: Arc<Mutex<HashMap<String, ActiveStream>>>,
    /// 弹出窗口
    pub popout: Arc<Mutex<Option<PopoutHandle>>>,
    /// 数据目录（ai-sessions.json 等）
    pub data_dir: PathBuf,
}

impl AppState {
    pub fn new(data_dir: PathBuf) -> Self {
        let store = Store::new(data_dir.clone());
        let ssh = Arc::new(SshService::new());
        let db = Arc::new(DbService::new(ssh.clone()));
        let config_store = AiConfigStore::new(store.clone());
        let confirms: ConfirmMap = Arc::new(Mutex::new(HashMap::new()));
        let agent = Arc::new(Agent::new(
            db.clone(),
            config_store.get(),
            confirms.clone(),
            store.clone(),
        ));

        Self {
            ssh,
            db,
            store,
            config_store,
            agent,
            confirms,
            streams: Arc::new(Mutex::new(HashMap::new())),
            popout: Arc::new(Mutex::new(None)),
            data_dir,
        }
    }

    /// 配置变更后刷新 Agent 里持有的快照
    pub async fn refresh_agent_config(&self) {
        let cfg = self.config_store.get();
        self.agent.set_config(cfg).await;
    }
}
//! 统一错误类型
//!
//! 所有 command 的 `Result<T, AppError>` 会自动序列化为字符串返回给前端，
//! 与 Electron 版 `{ success: false, message }` 的语义保持一致。

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Msg(String),

    #[error("SSH 错误: {0}")]
    Ssh(String),

    #[error("SQLite 错误: {0}")]
    Sqlite(String),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON 错误: {0}")]
    Json(String),

    #[error("连接未建立")]
    NotConnected,

    #[error("AI 未配置或未启用")]
    AiNotReady,

    /// 用户主动中止（流式对话取消），上层不应作为错误上报
    #[error("已中止")]
    Abort,
}

impl AppError {
    pub fn msg(m: impl Into<String>) -> Self {
        AppError::Msg(m.into())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError::Sqlite(e.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::Json(e.to_string())
    }
}

impl From<russh::Error> for AppError {
    fn from(e: russh::Error) -> Self {
        AppError::Ssh(e.to_string())
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        AppError::msg(e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
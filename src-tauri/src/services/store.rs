//! 应用设置持久化
//!
//! 代替 Electron 版的 `app.getPath('userData')/ai-config.json` 与
//! `ai-sessions.json`。统一放在 Tauri 的 app_config_dir 下。

use std::path::PathBuf;

use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

#[derive(Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Self { dir }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    pub fn read_json(&self, name: &str) -> Option<Value> {
        let p = self.path(name);
        let text = std::fs::read_to_string(p).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn read_typed<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let v = self.read_json(name)?;
        serde_json::from_value(v).ok()
    }

    pub fn write_json(&self, name: &str, value: &Value) -> AppResult<()> {
        let p = self.path(name);
        let text = serde_json::to_string_pretty(value)?;
        // 先写临时文件再重命名，避免写一半断电导致配置损坏
        let tmp = p.with_extension("tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(tmp, p)?;
        Ok(())
    }

    pub fn write_typed<T: Serialize>(&self, name: &str, value: &T) -> AppResult<()> {
        let v = serde_json::to_value(value).map_err(|e| AppError::Json(e.to_string()))?;
        self.write_json(name, &v)
    }

    pub fn delete(&self, name: &str) -> AppResult<()> {
        let p = self.path(name);
        if p.exists() {
            std::fs::remove_file(p)?;
        }
        Ok(())
    }
}
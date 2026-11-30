//! AI 配置持久化
//!
//! 对应 `electron/ai/config/provider-config.ts`。
//!
//! 差异说明：
//! - Electron 用 `safeStorage` 加密后塞进 electron-store；这里改为 **系统级凭据库**
//!   （Windows Credential Manager / macOS Keychain / Linux Secret Service），
//!   密钥不落明文磁盘。
//! - 凭据库不可用（例如无桌面会话的 Linux）时降级为 `api-key.json` 明文文件 +
//!   0600 权限，并在日志中提示。

use serde_json::{json, Value};

use super::types::AiConfig;
use crate::error::AppResult;
use crate::services::store::Store;

const CONFIG_FILE: &str = "ai-config.json";
const KEYRING_SERVICE: &str = "com.jzh.remotesqlite";
const KEYRING_USER: &str = "ai-api-key";

#[derive(Clone)]
pub struct AiConfigStore {
    store: Store,
}

impl AiConfigStore {
    pub fn new(store: Store) -> Self {
        Self { store }
    }

    fn read_key(&self) -> String {
        // 优先凭据库
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
            if let Ok(v) = entry.get_password() {
                return v;
            }
        }
        // 降级：本地文件
        self.store
            .read_json("api-key.json")
            .and_then(|v| v.get("apiKey").and_then(|k| k.as_str()).map(String::from))
            .unwrap_or_default()
    }

    fn write_key(&self, key: &str) -> AppResult<()> {
        if key.is_empty() {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
                let _ = entry.delete_credential();
            }
            let _ = self.store.write_json("api-key.json", &json!({ "apiKey": "" }));
            return Ok(());
        }
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
            if entry.set_password(key).is_ok() {
                return Ok(());
            }
        }
        log::warn!("系统凭据库不可用，AI API Key 降级为本地文件存储");
        self.store.write_json("api-key.json", &json!({ "apiKey": key }))
    }

    /// 读取完整配置（apiKey 解密后填充）
    pub fn get(&self) -> AiConfig {
        // 解析失败时落回默认值，但留下日志——否则「配置明明填了却说没配置」
        // 会是一个非常难查的现场。
        let mut cfg = match self.store.read_json(CONFIG_FILE) {
            Some(value) => match serde_json::from_value::<AiConfig>(value) {
                Ok(cfg) => cfg,
                Err(e) => {
                    log::warn!("AI 配置解析失败，回落到默认配置: {e}");
                    AiConfig::default()
                }
            },
            None => AiConfig::default(),
        };
        cfg.api_key = self.read_key();
        cfg
    }

    /// 部分更新（与前端 `Partial<AIConfig>` 语义一致：缺省字段保持原值）
    pub fn update(&self, patch: &Value) -> AppResult<AiConfig> {
        let mut current = serde_json::to_value(self.get())?;
        merge_json(&mut current, patch);
        let mut parsed: AiConfig = serde_json::from_value(current)?;
        let key = std::mem::take(&mut parsed.api_key);
        self.write_key(&key)?;
        // 落盘时不含 apiKey
        let mut disk = serde_json::to_value(&parsed)?;
        if let Some(obj) = disk.as_object_mut() {
            obj.remove("apiKey");
        }
        self.store.write_json(CONFIG_FILE, &disk)?;
        let mut out = parsed;
        out.api_key = key;
        Ok(out)
    }

    /// 重置：清空 Key 与配置
    pub fn reset(&self) -> AppResult<()> {
        let _ = self.write_key("");
        self.store
            .write_json(CONFIG_FILE, &serde_json::to_value(AiConfig::default())?)?;
        Ok(())
    }
}

/// 递归合并 JSON 对象（patch 覆盖 base）
fn merge_json(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                match b.get_mut(k) {
                    Some(existing) => merge_json(existing, v),
                    None => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, p) => *b = p.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_patch_keeps_untouched_fields() {
        let mut base = serde_json::to_value(AiConfig::default()).unwrap();
        let patch = json!({ "execution": { "warning": { "maxRows": 50 } } });
        merge_json(&mut base, &patch);
        let cfg: AiConfig = serde_json::from_value(base).unwrap();
        assert_eq!(cfg.execution.warning.max_rows, 50);
        // 未提供的字段应保持不变
        assert_eq!(cfg.execution.warning.show_confirmation, true);
        assert_eq!(cfg.model, "gpt-4o");
    }

    #[test]
    fn default_config_roundtrip() {
        let v = serde_json::to_value(AiConfig::default()).unwrap();
        let back: AiConfig = serde_json::from_value(v).unwrap();
        assert!(!back.ready());
    }

    /// 诊断用：读取真实数据目录里的配置与凭据，确认「未配置」到底卡在哪一步。
    /// 只在手动执行 `cargo test debug_read_real_config -- --ignored --nocapture` 时跑。
    #[test]
    #[ignore]
    fn debug_read_real_config() {
        let appdata = std::env::var("APPDATA").expect("APPDATA");
        let dir = std::path::PathBuf::from(appdata).join("com.jzh.remotesqlite");
        let cfg_store = AiConfigStore::new(Store::new(dir));
        let cfg = cfg_store.get();
        eprintln!(
            "[debug] enabled={} model={:?} models={:?} base_url={:?} api_key_len={} ready={}",
            cfg.enabled,
            cfg.model,
            cfg.models,
            cfg.base_url,
            cfg.api_key.len(),
            cfg.ready()
        );
        eprintln!("[debug] raw config = {:?}", cfg_store.store.read_json(CONFIG_FILE));
        eprintln!(
            "[debug] raw key file = {:?}",
            cfg_store.store.read_json("api-key.json")
        );
    }
}
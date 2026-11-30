//! AI 相关数据结构
//!
//! 与前端 `src/types/ai.ts` 保持字段名一致（camelCase）。

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::safety::SafetyLevel;

// ---------------------------------------------------------------------------
// 数据库上下文
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DatabaseContext {
    pub connection_id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub db_path: String,
    pub db_name: String,
    pub current_table: Option<String>,
    pub current_sql: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<Value>,
}

// ---------------------------------------------------------------------------
// 流式事件
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    Token {
        content: String,
    },
    ToolStart {
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        params: Option<Value>,
    },
    ToolEnd {
        tool: String,
        result: Value,
    },
    SqlGenerated {
        sql: String,
        safety: SafetyLevel,
    },
    SqlExecuting {
        sql: String,
    },
    SqlResult {
        result: Value,
    },
    Analysis {
        data: Value,
    },
    ConfirmationRequired {
        operation: DangerousOperation,
    },
    /// 工具循环被熔断（轮数上限 / 重复调用），随后会强制模型总结。
    Stopped {
        /// `max_rounds` | `loop_detected`
        reason: String,
    },
    Complete {
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
    },
    Error {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DangerousOperation {
    pub title: String,
    pub operation: String,
    pub level: String, // warning | dangerous
    pub impact: OperationImpact,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationImpact {
    pub affected_rows: i64,
    pub affected_tables: Vec<String>,
    pub is_destructive: bool,
}

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub role: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sql: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analysis: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmation: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_streaming: Option<bool>,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSession {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub context: DatabaseContext,
    pub created_at: i64,
    pub updated_at: i64,
}

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafePolicy {
    pub auto_execute: bool,
    pub show_confirmation: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarningPolicy {
    pub auto_execute: bool,
    pub show_confirmation: bool,
    pub max_rows: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DangerousPolicy {
    pub auto_execute: bool,
    pub show_confirmation: bool,
    pub require_double_confirm: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionPolicy {
    pub safe: SafePolicy,
    pub warning: WarningPolicy,
    pub dangerous: DangerousPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisConfig {
    pub auto_analyze: bool,
    pub max_analysis_rows: i64,
    pub generate_visualization: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextConfig {
    pub max_history_messages: i64,
    pub cache_schema: bool,
    /// 前端字段名是 `schemaCacheTTL`（TTL 全大写），与自动 camelCase 的
    /// `schemaCacheTtl` 不一致；不显式指定会让整个 AI 配置反序列化失败。
    #[serde(rename = "schemaCacheTTL")]
    pub schema_cache_ttl: i64,
}

/// 接口格式缺省值。旧配置没有这个字段，必须回落到兼容协议，
/// 否则升级后所有人的连接都会变成未知格式。
fn default_api_format() -> String {
    "openai-compatible".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
// 配置是「部分可信」的数据：磁盘文件由本模块写出，会剔除 apiKey；
// 容器级 default 保证缺字段时回落到默认值而不是整份配置解析失败。
#[serde(rename_all = "camelCase", default)]
pub struct AiConfig {
    pub enabled: bool,
    /// 接口格式：`openai-compatible`（/chat/completions）或 `openai-responses`（/responses）
    #[serde(default = "default_api_format")]
    pub api_format: String,
    pub api_key: String,
    pub base_url: Option<String>,
    /// 当前使用的模型
    pub model: String,
    /// 可选模型清单（设置页维护，对话窗口据此切换）
    #[serde(default)]
    pub models: Vec<String>,
    pub temperature: f32,
    pub max_tokens: i64,
    /// 单次对话允许的工具调用轮数上限；`0` 表示不限制。
    ///
    /// 无论上限多少，达到后都会额外发一轮「不带工具」的总结请求，
    /// 因此用户不会看到「停在半句话」。
    pub max_tool_rounds: i64,
    pub execution: ExecutionPolicy,
    pub analysis: AnalysisConfig,
    pub context: ContextConfig,
}

impl Default for AiConfig {
    /// 与前端 `DEFAULT_AI_CONFIG` 保持一致
    fn default() -> Self {
        Self {
            enabled: false,
            api_format: default_api_format(),
            api_key: String::new(),
            base_url: Some("https://api.openai.com/v1".into()),
            model: "gpt-4o".into(),
            models: Vec::new(),
            temperature: 0.7,
            max_tokens: 4096,
            max_tool_rounds: 24,
            execution: ExecutionPolicy {
                safe: SafePolicy {
                    auto_execute: true,
                    show_confirmation: false,
                },
                warning: WarningPolicy {
                    auto_execute: true,
                    show_confirmation: true,
                    max_rows: 1000,
                },
                dangerous: DangerousPolicy {
                    auto_execute: false,
                    show_confirmation: true,
                    require_double_confirm: true,
                },
            },
            analysis: AnalysisConfig {
                auto_analyze: false,
                max_analysis_rows: 1000,
                generate_visualization: true,
            },
            context: ContextConfig {
                max_history_messages: 20,
                cache_schema: true,
                schema_cache_ttl: 300_000,
            },
        }
    }
}

impl AiConfig {
    /// 已启用且具备调用条件
    pub fn ready(&self) -> bool {
        self.enabled && !self.api_key.trim().is_empty() && !self.model.trim().is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 前端保存时发送的完整形状（含新字段），必须能反序列化并判定为可用。
    #[test]
    fn parses_frontend_payload_with_new_fields() {
        let v = json!({
            "enabled": true,
            "apiFormat": "openai-responses",
            "apiKey": "sk-test",
            "baseUrl": "https://api.example.com/v1",
            "model": "gpt-4o",
            "models": ["gpt-4o", "o3"],
            "temperature": 0.3,
            "maxTokens": 4096,
            "execution": {
                "safe": { "autoExecute": true, "showConfirmation": false },
                "warning": { "autoExecute": true, "showConfirmation": false, "maxRows": 1000 },
                "dangerous": { "autoExecute": false, "showConfirmation": true, "requireDoubleConfirm": true }
            },
            "analysis": { "autoAnalyze": true, "maxAnalysisRows": 10000, "generateVisualization": true },
            "context": { "maxHistoryMessages": 20, "cacheSchema": true, "schemaCacheTTL": 300 }
        });
        let cfg: AiConfig = serde_json::from_value(v).expect("前端配置应能解析");
        assert!(cfg.ready());
        assert_eq!(cfg.api_format, "openai-responses");
        assert_eq!(cfg.models, vec!["gpt-4o", "o3"]);
    }

    /// 磁盘上的配置是 `update()` 写出的：它会剔除 apiKey（密钥单独存凭据库）。
    /// 因此读盘时必须允许缺 apiKey，否则每次启动都回落默认值。
    #[test]
    fn parses_disk_payload_without_api_key() {
        let mut v = serde_json::to_value(AiConfig::default()).unwrap();
        v.as_object_mut().unwrap().remove("apiKey");
        v["enabled"] = json!(true);
        v["model"] = json!("deepseek-flash");
        let cfg: AiConfig = serde_json::from_value(v).expect("磁盘配置不含 apiKey，必须能解析");
        assert!(cfg.enabled);
        assert_eq!(cfg.model, "deepseek-flash");
    }

    /// 工具轮数上限缺失时（旧配置）回落默认 24；显式填 0 表示不限制。
    #[test]
    fn max_tool_rounds_defaults_and_zero() {
        let mut v = serde_json::to_value(AiConfig::default()).unwrap();
        v.as_object_mut().unwrap().remove("maxToolRounds");
        let cfg: AiConfig = serde_json::from_value(v).unwrap();
        assert_eq!(cfg.max_tool_rounds, 24);

        let v2 = json!({ "maxToolRounds": 0 });
        let cfg2: AiConfig = serde_json::from_value(v2).unwrap();
        assert_eq!(cfg2.max_tool_rounds, 0);
    }

    /// 旧版本配置没有 apiFormat / models，必须回落而不报错。
    #[test]
    fn parses_legacy_payload_without_new_fields() {
        let v = json!({
            "enabled": true,
            "provider": "openai",
            "apiKey": "sk-test",
            "baseUrl": "https://api.openai.com/v1",
            "model": "gpt-4",
            "temperature": 0.3,
            "maxTokens": 4096,
            "execution": {
                "safe": { "autoExecute": true, "showConfirmation": false },
                "warning": { "autoExecute": true, "showConfirmation": false, "maxRows": 1000 },
                "dangerous": { "autoExecute": false, "showConfirmation": true, "requireDoubleConfirm": true }
            },
            "analysis": { "autoAnalyze": true, "maxAnalysisRows": 10000, "generateVisualization": true },
            "context": { "maxHistoryMessages": 20, "cacheSchema": true, "schemaCacheTTL": 300 }
        });
        let cfg: AiConfig = serde_json::from_value(v).expect("旧配置应能解析");
        assert!(cfg.ready());
        assert_eq!(cfg.api_format, "openai-compatible");
        assert!(cfg.models.is_empty());
    }
}
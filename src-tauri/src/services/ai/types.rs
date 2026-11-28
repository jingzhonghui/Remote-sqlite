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
    pub schema_cache_ttl: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    pub enabled: bool,
    pub provider: String,
    pub api_key: String,
    pub base_url: Option<String>,
    pub model: String,
    pub temperature: f32,
    pub max_tokens: i64,
    pub execution: ExecutionPolicy,
    pub analysis: AnalysisConfig,
    pub context: ContextConfig,
}

impl Default for AiConfig {
    /// 与前端 `DEFAULT_AI_CONFIG` 保持一致
    fn default() -> Self {
        Self {
            enabled: false,
            provider: "openai-compatible".into(),
            api_key: String::new(),
            base_url: Some("https://api.openai.com/v1".into()),
            model: "gpt-4o".into(),
            temperature: 0.7,
            max_tokens: 4096,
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
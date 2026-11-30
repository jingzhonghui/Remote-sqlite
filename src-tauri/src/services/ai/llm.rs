//! OpenAI 兼容 Chat Completions 客户端（SSE 流式）
//!
//! 对应 Electron 版的 `@langchain/openai` + `ChatOpenAI`。
//!
//! 关键点（这两处最容易翻车）：
//! 1. `tool_calls[].function.arguments` 是**逐字符增量**，必须按 `index` 累积后再整体解析 JSON；
//! 2. SSE 行可能被任意切断，必须保留缓冲区按 `\n` 切分。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

use super::types::AiConfig;

// ---------------------------------------------------------------------------
// 消息
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub function: FunctionCall,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FunctionCall {
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "role", rename_all = "lowercase")]
pub enum ChatMsg {
    System {
        content: String,
    },
    User {
        content: String,
    },
    Assistant {
        #[serde(skip_serializing_if = "Option::is_none")]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tool_calls: Option<Vec<ToolCall>>,
    },
    Tool {
        content: String,
        tool_call_id: String,
    },
}

impl ChatMsg {
    pub fn user(s: impl Into<String>) -> Self {
        ChatMsg::User { content: s.into() }
    }
    pub fn system(s: impl Into<String>) -> Self {
        ChatMsg::System { content: s.into() }
    }
}

// ---------------------------------------------------------------------------
// 流式增量的取样
// ---------------------------------------------------------------------------

/// 从流式 chunk 里抽出的有效载荷
#[derive(Debug, Default)]
pub struct Delta {
    pub content: Option<String>,
    /// (index, id, name, arguments 增量)
    pub tool_calls: Vec<ToolCallDelta>,
    pub finish_reason: Option<String>,
}

/// 流式 tool_call 增量：`(index, id, name, arguments 片段)`
pub type ToolCallDelta = (usize, Option<String>, Option<String>, Option<String>);

pub struct ChatClient {
    pub(super) http: reqwest::Client,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub temperature: f32,
    pub max_tokens: i64,
    pub api_format: ApiFormat,
}

/// 接口格式（协议）：决定请求走 `/chat/completions` 还是 `/responses`
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApiFormat {
    ChatCompletions,
    Responses,
}

impl ApiFormat {
    pub fn normalize(value: &str) -> Self {
        if value.trim().eq_ignore_ascii_case("openai-responses") {
            Self::Responses
        } else {
            Self::ChatCompletions
        }
    }
}

impl ChatClient {
    pub fn from_config(cfg: &AiConfig) -> Self {
        let base = cfg
            .base_url
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://api.openai.com/v1".to_string());
        // 允许用户填 `https://host/v1/`、`/v1/chat/completions` 或 `/v1/responses`
        let mut base = base.trim_end_matches('/').to_string();
        if let Some(stripped) = base.strip_suffix("/chat/completions") {
            base = stripped.to_string();
        } else if let Some(stripped) = base.strip_suffix("/responses") {
            base = stripped.to_string();
        }
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(300))
            .user_agent("RemoteSQLite/0.9")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            http,
            base_url: base,
            api_key: cfg.api_key.clone(),
            model: cfg.model.clone(),
            temperature: cfg.temperature,
            max_tokens: cfg.max_tokens,
            api_format: ApiFormat::normalize(&cfg.api_format),
        }
    }

    fn endpoint(&self) -> String {
        match self.api_format {
            ApiFormat::ChatCompletions => format!("{}/chat/completions", self.base_url),
            ApiFormat::Responses => format!("{}/responses", self.base_url),
        }
    }

    fn chat_body(&self, messages: &[ChatMsg], tools: Option<&Value>, stream: bool) -> Value {
        let mut body = json!({
            "model": self.model,
            "messages": messages,
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
            "stream": stream,
        });
        if let Some(t) = tools {
            body["tools"] = t.clone();
            body["tool_choice"] = json!("auto");
        }
        if stream {
            // 部分服务端（如较老的代理）不认 stream_options，失败时上层会重试无此字段
            body["stream_options"] = json!({ "include_usage": false });
        }
        body
    }

    /// 一次性（非流式）调用，返回完整 assistant 文本
    pub async fn complete(&self, messages: &[ChatMsg]) -> AppResult<String> {
        match self.api_format {
            ApiFormat::ChatCompletions => self.complete_chat(messages).await,
            ApiFormat::Responses => self.complete_responses(messages).await,
        }
    }

    async fn complete_chat(&self, messages: &[ChatMsg]) -> AppResult<String> {
        let resp = self
            .http
            .post(self.endpoint())
            .bearer_auth(&self.api_key)
            .json(&self.chat_body(messages, None, false))
            .send()
            .await
            .map_err(|e| AppError::msg(format!("请求 AI 服务失败: {e}")))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::msg(format!(
                "AI 服务返回 {status}: {}",
                truncate(&text, 500)
            )));
        }
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| AppError::msg(format!("AI 响应解析失败: {e}")))?;
        Ok(v["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or_default()
            .to_string())
    }

    /// 流式调用。每收到一段增量就回调一次 `on_delta`。
    ///
    /// 返回 finish_reason（"tool_calls" / "stop" / ...）。
    pub async fn stream_chat<F>(
        &self,
        messages: &[ChatMsg],
        tools: Option<&Value>,
        cancel: Option<Arc<AtomicBool>>,
        on_delta: F,
    ) -> AppResult<Option<String>>
    where
        F: FnMut(Delta),
    {
        match self.api_format {
            ApiFormat::ChatCompletions => {
                self.stream_chat_completions(messages, tools, cancel, on_delta)
                    .await
            }
            ApiFormat::Responses => {
                self.stream_responses(messages, tools, cancel, on_delta)
                    .await
            }
        }
    }

    async fn stream_chat_completions<F>(
        &self,
        messages: &[ChatMsg],
        tools: Option<&Value>,
        cancel: Option<Arc<AtomicBool>>,
        mut on_delta: F,
    ) -> AppResult<Option<String>>
    where
        F: FnMut(Delta),
    {
        let resp = self
            .http
            .post(self.endpoint())
            .bearer_auth(&self.api_key)
            .json(&self.chat_body(messages, tools, true))
            .send()
            .await
            .map_err(|e| AppError::msg(format!("请求 AI 服务失败: {e}")))?;

        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            // 某些服务端不认 stream_options，去掉后重试一次（仅针对 400）
            if status.as_u16() == 400 && text.contains("stream_options") {
                let mut body = self.chat_body(messages, tools, true);
                if let Some(o) = body.as_object_mut() {
                    o.remove("stream_options");
                }
                let resp = self
                    .http
                    .post(self.endpoint())
                    .bearer_auth(&self.api_key)
                    .json(&body)
                    .send()
                    .await
                    .map_err(|e| AppError::msg(format!("请求 AI 服务失败: {e}")))?;
                let st = resp.status();
                if !st.is_success() {
                    let t = resp.text().await.unwrap_or_default();
                    return Err(AppError::msg(format!("AI 服务返回 {st}: {}", truncate(&t, 500))));
                }
                return self.consume(resp, cancel, &mut on_delta).await;
            }
            return Err(AppError::msg(format!(
                "AI 服务返回 {status}: {}",
                truncate(&text, 500)
            )));
        }
        self.consume(resp, cancel, &mut on_delta).await
    }

    async fn consume<F>(
        &self,
        resp: reqwest::Response,
        cancel: Option<Arc<AtomicBool>>,
        on_delta: &mut F,
    ) -> AppResult<Option<String>>
    where
        F: FnMut(Delta),
    {
        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut finish: Option<String> = None;
        // 服务端偶发返回 `data: {}` 心跳，需跳过
        let mut saw_data = false;

        // 个别网关不支持 SSE，直接给完整 JSON —— 流结束时若未见到任何 SSE 行，
        // 用缓冲内容按普通响应解析兜底。
        let mut is_sse = true;

        while let Some(chunk) = stream.next().await {
            if let Some(c) = &cancel {
                if c.load(Ordering::SeqCst) {
                    return Err(AppError::Abort);
                }
            }
            let bytes = chunk.map_err(|e| AppError::msg(format!("读取 AI 流失败: {e}")))?;
            buf.extend_from_slice(&bytes);

            if !saw_data {
                // 首包判断是 SSE 还是普通 JSON
                let head = String::from_utf8_lossy(&buf[..buf.len().min(64)]).to_string();
                let trimmed = head.trim_start();
                if !trimmed.is_empty() && !trimmed.starts_with("data:") && !trimmed.starts_with(':') {
                    is_sse = false;
                }
            }

            if !is_sse {
                continue;
            }

            // 按行切分，保留未完整的尾部
            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                let line = String::from_utf8_lossy(&line);
                let line = line.trim_end_matches(['\r', '\n']);
                if line.is_empty() || line.starts_with(':') {
                    continue;
                }
                let Some(payload) = line.strip_prefix("data:") else {
                    continue;
                };
                saw_data = true;
                let payload = payload.trim();
                if payload == "[DONE]" {
                    return Ok(finish);
                }
                let Ok(v) = serde_json::from_str::<Value>(payload) else {
                    continue;
                };
                if let Some(err) = v.get("error") {
                    let msg = err
                        .get("message")
                        .and_then(|m| m.as_str())
                        .unwrap_or("未知错误");
                    return Err(AppError::msg(format!("AI 服务错误: {msg}")));
                }
                let Some(choice) = v["choices"].get(0) else {
                    continue;
                };
                let delta = parse_delta(choice);
                if choice["finish_reason"].is_string() {
                    finish = choice["finish_reason"].as_str().map(String::from);
                }
                on_delta(delta);
            }
        }

        if !is_sse {
            let text = String::from_utf8_lossy(&buf).to_string();
            let v: Value = serde_json::from_str(&text)
                .map_err(|e| AppError::msg(format!("AI 响应解析失败: {e}")))?;
            if let Some(choice) = v["choices"].get(0) {
                on_delta(parse_delta(choice));
                return Ok(choice["finish_reason"].as_str().map(String::from));
            }
        }

        Ok(finish)
    }
}

fn parse_delta(choice: &Value) -> Delta {
    let mut d = Delta::default();
    let delta = &choice["delta"];
    if let Some(c) = delta.get("content").and_then(|c| c.as_str()) {
        if !c.is_empty() {
            d.content = Some(c.to_string());
        }
    }
    if let Some(calls) = delta.get("tool_calls").and_then(|t| t.as_array()) {
        for (i, call) in calls.iter().enumerate() {
            let idx = call
                .get("index")
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .unwrap_or(i);
            let id = call.get("id").and_then(|v| v.as_str()).map(String::from);
            let f = call.get("function");
            let name = f
                .and_then(|f| f.get("name"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let args = f
                .and_then(|f| f.get("arguments"))
                .and_then(|v| v.as_str())
                .map(String::from);
            d.tool_calls.push((idx, id, name, args));
        }
    }
    d
}

/// 把 `tool_calls` 增量按 index 累积成完整调用
#[derive(Default)]
pub struct ToolCallAccumulator {
    slots: std::collections::BTreeMap<usize, PartialToolCall>,
}

#[derive(Default)]
struct PartialToolCall {
    id: String,
    name: String,
    arguments: String,
}

impl ToolCallAccumulator {
    pub fn apply(&mut self, d: &Delta) {
        for (idx, id, name, args) in &d.tool_calls {
            let slot = self.slots.entry(*idx).or_default();
            if let Some(id) = id {
                if !id.is_empty() {
                    slot.id = id.clone();
                }
            }
            if let Some(n) = name {
                if !n.is_empty() {
                    slot.name.push_str(n);
                }
            }
            if let Some(a) = args {
                slot.arguments.push_str(a);
            }
        }
    }

    pub fn take(&mut self) -> Vec<ToolCall> {
        let mut out = Vec::new();
        for (i, slot) in std::mem::take(&mut self.slots) {
            if slot.name.is_empty() {
                continue;
            }
            out.push(ToolCall {
                id: if slot.id.is_empty() {
                    format!("call_{i}_{}", uuid::Uuid::new_v4().simple())
                } else {
                    slot.id
                },
                kind: "function".into(),
                function: FunctionCall {
                    name: slot.name,
                    arguments: if slot.arguments.is_empty() {
                        "{}".into()
                    } else {
                        slot.arguments
                    },
                },
            });
        }
        out
    }
}

pub(super) fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        let t: String = s.chars().take(n).collect();
        format!("{t}…")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn delta_parses_content() {
        let choice = json!({ "delta": { "content": "你好" }, "finish_reason": null });
        let d = parse_delta(&choice);
        assert_eq!(d.content.as_deref(), Some("你好"));
        assert!(d.tool_calls.is_empty());
    }

    #[test]
    fn tool_call_chunks_concat_by_index() {
        let mut acc = ToolCallAccumulator::default();
        // 第一段：id + name + 半个参数
        acc.apply(&parse_delta(&json!({
            "delta": { "tool_calls": [{
                "index": 0, "id": "call_a", "type": "function",
                "function": { "name": "execute_query", "arguments": "{\"sql\":\"SELECT" }
            }]}
        })));
        // 中间段：只给参数增量（无 id / name）
        acc.apply(&parse_delta(&json!({
            "delta": { "tool_calls": [{
                "index": 0, "function": { "arguments": " 1\"}" }
            }]}
        })));
        let calls = acc.take();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].id, "call_a");
        assert_eq!(calls[0].function.name, "execute_query");
        assert_eq!(calls[0].function.arguments, "{\"sql\":\"SELECT 1\"}");
    }

    #[test]
    fn parallel_tool_calls_keep_order() {
        let mut acc = ToolCallAccumulator::default();
        acc.apply(&parse_delta(&json!({
            "delta": { "tool_calls": [
                { "index": 0, "id": "a", "function": { "name": "f1", "arguments": "{}" } },
                { "index": 1, "id": "b", "function": { "name": "f2", "arguments": "{}" } }
            ]}
        })));
        let calls = acc.take();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].function.name, "f1");
        assert_eq!(calls[1].function.name, "f2");
    }

    #[test]
    fn empty_arguments_default_to_object() {
        let mut acc = ToolCallAccumulator::default();
        acc.apply(&parse_delta(&json!({
            "delta": { "tool_calls": [{ "index": 0, "id": "x", "function": { "name": "get_database_schema" } }]}
        })));
        let calls = acc.take();
        assert_eq!(calls[0].function.arguments, "{}");
    }
}
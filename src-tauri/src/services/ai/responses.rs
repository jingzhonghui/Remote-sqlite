//! OpenAI Responses API（`POST /responses`）客户端。
//!
//! 与 [`ChatClient`] 的 Chat Completions 分支共用上层 ReAct 循环：这里只负责
//! 「把 `ChatMsg` 翻译成 Responses 的 `input[]`」「解析 `output[]`」以及
//! 「把 Responses 的 SSE 事件压成同样的 [`Delta`]」，agent 侧无需知道协议差异。
//!
//! 关键差异（容易踩坑）：
//! - 工具调用是扁平结构：`{ type:"function", name, description, parameters }`，
//!   不再是 `{ type:"function", function:{...} }`；
//! - 工具结果用 `function_call_output`（按 `call_id` 配对）而不是 `role:"tool"`；
//! - 流式增量事件名是 `response.output_text.delta` /
//!   `response.function_call_arguments.delta`，且可能在 `output_item.added`
//!   之后才带 `item_id`。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use futures_util::StreamExt;
use serde_json::{json, Value};

use super::llm::{truncate, ApiFormat, ChatClient, ChatMsg, Delta};
use crate::error::{AppError, AppResult};

impl ChatClient {
    /// 构造 Responses 请求体
    fn responses_body(
        &self,
        messages: &[ChatMsg],
        tools: Option<&Value>,
        stream: bool,
    ) -> Value {
        let (instructions, input) = to_input(messages);
        let mut body = json!({
            "model": self.model,
            "input": input,
            "temperature": self.temperature,
            "max_output_tokens": self.max_tokens,
            "stream": stream,
        });
        if let Some(instructions) = instructions {
            body["instructions"] = json!(instructions);
        }
        if let Some(tools) = tools {
            body["tools"] = convert_tools(tools);
            body["tool_choice"] = json!("auto");
        }
        body
    }

    /// 非流式调用：解析 `output[]` 里的文本
    pub(super) async fn complete_responses(&self, messages: &[ChatMsg]) -> AppResult<String> {
        debug_assert_eq!(self.api_format, ApiFormat::Responses);
        let resp = self
            .http
            .post(format!("{}/responses", self.base_url))
            .bearer_auth(&self.api_key)
            .json(&self.responses_body(messages, None, false))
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
        Ok(extract_output_text(&v))
    }

    /// 流式调用：把 Responses 事件转换成统一的 `Delta`
    pub(super) async fn stream_responses<F>(
        &self,
        messages: &[ChatMsg],
        tools: Option<&Value>,
        cancel: Option<Arc<AtomicBool>>,
        mut on_delta: F,
    ) -> AppResult<Option<String>>
    where
        F: FnMut(Delta),
    {
        debug_assert_eq!(self.api_format, ApiFormat::Responses);
        let resp = self
            .http
            .post(format!("{}/responses", self.base_url))
            .bearer_auth(&self.api_key)
            .json(&self.responses_body(messages, tools, true))
            .send()
            .await
            .map_err(|e| AppError::msg(format!("请求 AI 服务失败: {e}")))?;

        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(AppError::msg(format!(
                "AI 服务返回 {status}: {}",
                truncate(&text, 500)
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut finish: Option<String> = None;
        let mut saw_tool = false;
        // 流式 function_call 的 item_id → 累加器槽位（index）
        let mut index_by_item: HashMap<String, usize> = HashMap::new();
        let mut next_index = 0usize;
        // 已经拿到过 name / arguments 的槽位，避免在 done 里重复追加
        let mut named_slots: HashSet<usize> = HashSet::new();
        let mut argued_slots: HashSet<usize> = HashSet::new();

        while let Some(chunk) = stream.next().await {
            if let Some(c) = &cancel {
                if c.load(Ordering::SeqCst) {
                    return Err(AppError::Abort);
                }
            }
            let bytes = chunk.map_err(|e| AppError::msg(format!("读取 AI 流失败: {e}")))?;
            buf.extend_from_slice(&bytes);

            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                let line = String::from_utf8_lossy(&line);
                let line = line.trim_end_matches(['\r', '\n']);
                if line.is_empty() || line.starts_with(':') || line.starts_with("event:") {
                    continue;
                }
                let Some(payload) = line.strip_prefix("data:") else {
                    continue;
                };
                let payload = payload.trim();
                if payload.is_empty() {
                    continue;
                }
                if payload == "[DONE]" {
                    return Ok(finish);
                }
                let Ok(v) = serde_json::from_str::<Value>(payload) else {
                    continue;
                };
                let ty = v["type"].as_str().unwrap_or("");

                if ty == "error" || ty == "response.failed" {
                    let msg = v["error"]["message"]
                        .as_str()
                        .or_else(|| v["response"]["error"]["message"].as_str())
                        .unwrap_or("未知错误");
                    return Err(AppError::msg(format!("AI 服务错误: {msg}")));
                }

                match ty {
                    "response.output_text.delta" => {
                        if let Some(d) = v["delta"].as_str() {
                            if !d.is_empty() {
                                on_delta(Delta {
                                    content: Some(d.to_string()),
                                    ..Default::default()
                                });
                            }
                        }
                    }
                    "response.output_item.added" => {
                        let item = &v["item"];
                        if item["type"].as_str() == Some("function_call") {
                            saw_tool = true;
                            let index = next_index;
                            next_index += 1;
                            if let Some(item_id) = item["id"].as_str() {
                                index_by_item.insert(item_id.to_string(), index);
                            }
                            if item["name"].as_str().is_some() {
                                named_slots.insert(index);
                            }
                            if item["arguments"].as_str().is_some() {
                                argued_slots.insert(index);
                            }
                            on_delta(Delta {
                                tool_calls: vec![(
                                    index,
                                    item["call_id"].as_str().map(String::from),
                                    item["name"].as_str().map(String::from),
                                    None,
                                )],
                                ..Default::default()
                            });
                        }
                    }
                    "response.function_call_arguments.delta" => {
                        let item_id = v["item_id"].as_str().unwrap_or("");
                        if let Some(&index) = index_by_item.get(item_id) {
                            if let Some(d) = v["delta"].as_str() {
                                if !d.is_empty() {
                                    argued_slots.insert(index);
                                    on_delta(Delta {
                                        tool_calls: vec![(
                                            index,
                                            None,
                                            None,
                                            Some(d.to_string()),
                                        )],
                                        ..Default::default()
                                    });
                                }
                            }
                        }
                    }
                    "response.output_item.done" => {
                        // 部分网关不发 added，或只在 done 里给完整 function_call
                        let item = &v["item"];
                        if item["type"].as_str() == Some("function_call") {
                            match index_by_item.get(item["id"].as_str().unwrap_or("")) {
                                Some(&index) => {
                                    // 补齐可能缺失的 call_id / name / arguments
                                    let name = item["name"].as_str();
                                    let args = item["arguments"].as_str();
                                    let need_name = name.is_some() && !named_slots.contains(&index);
                                    let need_args = args.is_some() && !argued_slots.contains(&index);
                                    if item["call_id"].as_str().is_some() || need_name || need_args {
                                        if need_name {
                                            named_slots.insert(index);
                                        }
                                        if need_args {
                                            argued_slots.insert(index);
                                        }
                                        on_delta(Delta {
                                            tool_calls: vec![(
                                                index,
                                                item["call_id"].as_str().map(String::from),
                                                if need_name { name.map(String::from) } else { None },
                                                if need_args { args.map(String::from) } else { None },
                                            )],
                                            ..Default::default()
                                        });
                                    }
                                }
                                None => {
                                    saw_tool = true;
                                    let index = next_index;
                                    next_index += 1;
                                    index_by_item
                                        .insert(item["id"].as_str().unwrap_or("").to_string(), index);
                                    named_slots.insert(index);
                                    argued_slots.insert(index);
                                    on_delta(Delta {
                                        tool_calls: vec![(
                                            index,
                                            item["call_id"].as_str().map(String::from),
                                            item["name"].as_str().map(String::from),
                                            item["arguments"].as_str().map(String::from),
                                        )],
                                        ..Default::default()
                                    });
                                }
                            }
                        }
                    }
                    "response.completed" | "response.incomplete" => {
                        let has_fn = v["response"]["output"]
                            .as_array()
                            .map(|items| {
                                items
                                    .iter()
                                    .any(|i| i["type"].as_str() == Some("function_call"))
                            })
                            .unwrap_or(false);
                        finish = Some(if has_fn || saw_tool {
                            "tool_calls".into()
                        } else {
                            "stop".into()
                        });
                        return Ok(finish);
                    }
                    _ => {}
                }
            }
        }

        if finish.is_none() && saw_tool {
            finish = Some("tool_calls".into());
        }
        Ok(finish)
    }
}

/// `ChatMsg[]` → (`instructions`, Responses `input[]`)
fn to_input(messages: &[ChatMsg]) -> (Option<String>, Vec<Value>) {
    let mut instructions: Vec<String> = Vec::new();
    let mut input: Vec<Value> = Vec::new();

    for msg in messages {
        match msg {
            ChatMsg::System { content } => instructions.push(content.clone()),
            // 文本消息直接传字符串：Responses 对 input 里的 content part 类型更挑剔，
            // 字符串形式在各家实现上都可用。
            ChatMsg::User { content } => input.push(json!({
                "role": "user",
                "content": content
            })),
            ChatMsg::Assistant { content, tool_calls } => {
                if let Some(text) = content {
                    if !text.trim().is_empty() {
                        input.push(json!({
                            "role": "assistant",
                            "content": text
                        }));
                    }
                }
                if let Some(calls) = tool_calls {
                    for call in calls {
                        input.push(json!({
                            "type": "function_call",
                            "call_id": call.id,
                            "name": call.function.name,
                            "arguments": call.function.arguments
                        }));
                    }
                }
            }
            ChatMsg::Tool {
                content,
                tool_call_id,
            } => input.push(json!({
                "type": "function_call_output",
                "call_id": tool_call_id,
                "output": content
            })),
        }
    }

    let instructions = if instructions.is_empty() {
        None
    } else {
        Some(instructions.join("\n\n"))
    };
    (instructions, input)
}

/// Chat Completions 的 tools 结构 → Responses 的扁平结构
fn convert_tools(tools: &Value) -> Value {
    let Some(list) = tools.as_array() else {
        return tools.clone();
    };
    Value::Array(
        list.iter()
            .map(|tool| match tool.get("function") {
                Some(f) => json!({
                    "type": "function",
                    "name": f["name"],
                    "description": f["description"],
                    "parameters": f["parameters"]
                }),
                None => tool.clone(),
            })
            .collect(),
    )
}

/// 从非流式响应里取 `output_text`
fn extract_output_text(v: &Value) -> String {
    let mut text = String::new();
    if let Some(items) = v["output"].as_array() {
        for item in items {
            if item["type"].as_str() != Some("message") {
                continue;
            }
            if let Some(parts) = item["content"].as_array() {
                for part in parts {
                    if part["type"].as_str() == Some("output_text") {
                        if let Some(t) = part["text"].as_str() {
                            text.push_str(t);
                        }
                    }
                }
            }
        }
    }
    text
}

//! AI Agent：ReAct 循环 + 流式事件 + 危险操作确认
//!
//! 对应 `electron/ai/agents/sql-agent.ts`。
//!
//! 设计要点：
//! - 工具循环有熔断：达到配置轮数或检测到重复调用即停止，并强制模型总结；
//! - 危险操作通过 `oneshot` 暂停，`ai_confirm` 命令唤醒，绝不 sleep 轮询；
//! - 取消通过 `AtomicBool` + `AppError::Abort` 短路；
//! - 事件通过回调实时推给 Tauri 层（→ 前端）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::{oneshot, Mutex};

use super::llm::{ChatClient, ChatMsg, Delta, ToolCall, ToolCallAccumulator};
use super::prompts::{build_diagnose_prompt, build_generate_sql_prompt, build_system_prompt};
use super::safety::classify_sql_safety;
use super::tools::{tool_schemas, tool_title, ToolCtx, ToolOutcome};
use super::types::{AiConfig, ChatSession, DatabaseContext, DangerousOperation, StreamEvent};
use crate::error::{AppError, AppResult};
use crate::services::sqlite::DbService;
use crate::services::store::Store;

/// 连续多少轮「工具名 + 参数」完全一致就判定为死循环
const LOOP_REPEAT_LIMIT: usize = 3;
/// 单个工具结果回填给模型时的最大字符数（防止上下文爆掉）
const MAX_TOOL_RESULT_CHARS: usize = 12_000;
/// 熔断后的强制总结指令。
///
/// 用 user 消息而不是 assistant 预填充：部分模型（如 Claude 系列）不接受
/// 以 assistant 结尾的请求，会直接 400（opencode 也踩过这个坑）。
const SUMMARY_INSTRUCTION: &str = "工具调用已停止（达到轮数上限或检测到重复调用）。\
请基于上面的对话与工具结果，直接给出目前的分析结论：\n\
1. 已经确认的事实\n\
2. 发现的问题与影响\n\
3. 建议的下一步\n\
不要再调用工具，用中文回答。";

/// 循环提前结束的原因（正常「模型不再调用工具」不在此列）
#[derive(Clone, Copy)]
enum StopReason {
    MaxRounds,
    LoopDetected,
}

/// 一组工具调用的指纹，用于检测「模型反复做同一件事」。
fn calls_signature(calls: &[ToolCall]) -> String {
    calls
        .iter()
        .map(|c| format!("{}:{}", c.function.name, c.function.arguments))
        .collect::<Vec<_>>()
        .join("|")
}

/// 待确认的挂起点
pub struct PendingConfirm {
    pub operation: DangerousOperation,
    pub tx: oneshot::Sender<ConfirmAnswer>,
}

#[derive(Debug, Clone)]
pub struct ConfirmAnswer {
    pub approved: bool,
    pub execute_sql: Option<String>,
}

pub type ConfirmMap = Arc<Mutex<HashMap<String, PendingConfirm>>>;

/// 一次对话的运行时上下文
pub struct ChatRun {
    pub session_id: String,
    pub cancel: Arc<AtomicBool>,
}

pub struct Agent {
    pub db: Arc<DbService>,
    pub config: tokio::sync::RwLock<AiConfig>,
    pub confirms: ConfirmMap,
    pub store: Store,
}

impl Agent {
    pub fn new(db: Arc<DbService>, config: AiConfig, confirms: ConfirmMap, store: Store) -> Self {
        Self {
            db,
            config: tokio::sync::RwLock::new(config),
            confirms,
            store,
        }
    }

    /// 热更新配置
    pub async fn set_config(&self, cfg: AiConfig) {
        *self.config.write().await = cfg;
    }

    // -----------------------------------------------------------------------
    // 会话持久化
    // -----------------------------------------------------------------------

    fn sessions_file(&self) -> &'static str {
        "ai-sessions.json"
    }

    pub fn load_sessions(&self) -> Vec<ChatSession> {
        self.store
            .read_typed::<Vec<ChatSession>>(self.sessions_file())
            .unwrap_or_default()
    }

    fn save_sessions(&self, sessions: &[ChatSession]) {
        if let Ok(v) = serde_json::to_value(sessions) {
            if let Err(e) = self.store.write_json(self.sessions_file(), &v) {
                log::warn!("保存 AI 会话失败: {e}");
            }
        }
    }

    pub fn get_session(&self, id: &str) -> Option<ChatSession> {
        self.load_sessions().into_iter().find(|s| s.id == id)
    }

    /// 会话列表（按更新时间倒序，与 Electron 版一致）
    pub fn list_sessions(&self) -> Vec<ChatSession> {
        let mut all = self.load_sessions();
        // 按 updated_at 倒序（新的在前）
        all.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
        all
    }

    pub fn upsert_session(&self, session: ChatSession) -> AppResult<()> {
        let mut all = self.load_sessions();
        match all.iter_mut().find(|s| s.id == session.id) {
            Some(s) => *s = session,
            None => all.push(session),
        }
        self.save_sessions(&all);
        Ok(())
    }

    pub fn delete_session(&self, id: &str) -> bool {
        let mut all = self.load_sessions();
        let before = all.len();
        all.retain(|s| s.id != id);
        if all.len() != before {
            self.save_sessions(&all);
            true
        } else {
            false
        }
    }

    pub fn clear_sessions(&self) -> AppResult<()> {
        self.save_sessions(&[]);
        Ok(())
    }

    // -----------------------------------------------------------------------
    // 流式对话
    // -----------------------------------------------------------------------

    /// ReAct 循环。事件通过 `emit` 实时抛出。
    pub async fn chat_stream<F>(
        &self,
        input: &str,
        mut context: DatabaseContext,
        session_id: Option<String>,
        cancel: Arc<AtomicBool>,
        mut emit: F,
    ) -> AppResult<String>
    where
        F: FnMut(StreamEvent) + Send + 'static,
    {
        let cfg0 = self.config.read().await.clone();
        if !cfg0.ready() {
            let msg = "AI 助手未启用或未配置 API Key".to_string();
            emit(StreamEvent::Error {
                message: msg.clone(),
                code: None,
            });
            return Err(AppError::AiNotReady);
        }

        // 1. 会话：读历史 → 追加用户消息
        let sid = session_id
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("session_{}", uuid::Uuid::new_v4().simple()));
        let mut session = self.get_session(&sid).unwrap_or_else(|| ChatSession {
            id: sid.clone(),
            title: format!("会话 {}", self.load_sessions().len() + 1),
            messages: Vec::new(),
            context: context.clone(),
            created_at: now_ms(),
            updated_at: now_ms(),
        });

        let history_len = session.messages.len();
        session.messages.push(super::types::ChatMessage {
            id: format!("msg_{}_user", now_ms()),
            role: "user".into(),
            kind: "text".into(),
            content: input.to_string(),
            sql: None,
            result: None,
            analysis: None,
            confirmation: None,
            is_streaming: None,
            timestamp: now_ms(),
        });
        session.context = context.clone();
        session.updated_at = now_ms();
        let _ = self.upsert_session(session.clone());
        let _ = history_len;

        // 2. 组装消息
        let mut messages: Vec<ChatMsg> = vec![ChatMsg::system(build_system_prompt(&context))];
        let keep = cfg0.context.max_history_messages.max(0) as usize;
        let start = session.messages.len().saturating_sub(keep + 1);
        for m in &session.messages[start..] {
            if m.content.trim().is_empty() {
                continue;
            }
            match m.role.as_str() {
                "user" => messages.push(ChatMsg::user(m.content.clone())),
                "assistant" => messages.push(ChatMsg::Assistant {
                    content: Some(m.content.clone()),
                    tool_calls: None,
                }),
                _ => messages.push(ChatMsg::system(m.content.clone())),
            }
        }
        // 保证最后一条是本次用户输入（历史裁剪可能把它裁掉）
        if !matches!(messages.last(), Some(ChatMsg::User { content }) if content == input) {
            messages.push(ChatMsg::user(input.to_string()));
        }

        let client = ChatClient::from_config(&cfg0);
        let tools = tool_schemas();
        let mut full_text = String::new();

        // 3. ReAct 循环
        //
        // 结束方式（优先级从高到低）：
        // 1) 模型返回不带工具调用的文本 —— 正常结束；
        // 2) 连续多轮调用完全相同的工具（名 + 参数）—— 判定死循环，提前熔断；
        // 3) 达到配置的轮数上限（0 = 不限制）。
        // 2/3 触发后都会再发一轮「不带工具」的请求强制模型总结，
        // 保证用户永远能拿到阶段性结论（对齐 opencode v2 的做法）。
        let max_rounds = cfg0.max_tool_rounds.max(0) as usize;
        let mut round = 0usize;
        let mut last_signature: Option<String> = None;
        let mut repeat_count = 0usize;
        let mut stop_reason: Option<StopReason> = None;

        loop {
            if max_rounds > 0 && round >= max_rounds {
                stop_reason = Some(StopReason::MaxRounds);
                break;
            }
            if cancel.load(Ordering::SeqCst) {
                emit(StreamEvent::Error {
                    message: "已中止".into(),
                    code: Some("ABORTED".into()),
                });
                return Err(AppError::Abort);
            }

            let mut acc = ToolCallAccumulator::default();
            let mut round_text = String::new();

            // 取消标志在回调里每 16 个 token 检查一次：一旦用户中止，
            // 立刻把本轮文本原样推完并跳出，不再让闭包继续持有 emit。
            let mut tick = 0usize;
            let mut aborted_midway = false;
            let res = client
                .stream_chat(&messages, Some(&tools), Some(cancel.clone()), |d: Delta| {
                    if d.content.is_some() {
                        tick += 1;
                        if tick.is_multiple_of(16) && cancel.load(Ordering::SeqCst) {
                            aborted_midway = true;
                        }
                    }
                    if let Some(c) = &d.content {
                        round_text.push_str(c);
                        emit(StreamEvent::Token {
                            content: c.clone(),
                        });
                    }
                    acc.apply(&d);
                })
                .await;

            match res {
                Ok(_) => {}
                Err(AppError::Abort) => {
                    emit(StreamEvent::Error {
                        message: "已中止".into(),
                        code: Some("ABORTED".into()),
                    });
                    return Err(AppError::Abort);
                }
                Err(e) => {
                    let msg = e.to_string();
                    emit(StreamEvent::Error {
                        message: msg.clone(),
                        code: Some("LLM_ERROR".into()),
                    });
                    return Err(AppError::msg(msg));
                }
            }

            full_text.push_str(&round_text);
            let calls = acc.take();

            if calls.is_empty() {
                // 没有工具调用 → 本轮即最终答案
                break;
            }

            // 记录 assistant 的工具调用消息
            messages.push(ChatMsg::Assistant {
                content: if round_text.trim().is_empty() {
                    None
                } else {
                    Some(round_text.clone())
                },
                tool_calls: Some(calls.clone()),
            });

            for call in &calls {
                if cancel.load(Ordering::SeqCst) {
                    emit(StreamEvent::Error {
                        message: "已中止".into(),
                        code: Some("ABORTED".into()),
                    });
                    return Err(AppError::Abort);
                }
                let tool_out = self
                    .run_one_tool(call, &mut context, &cancel, &mut emit)
                    .await;
                messages.push(ChatMsg::Tool {
                    content: tool_out,
                    tool_call_id: call.id.clone(),
                });
            }

            // 死循环判定：连续 LOOP_REPEAT_LIMIT 轮调用签名完全相同
            let signature = calls_signature(&calls);
            if last_signature.as_deref() == Some(signature.as_str()) {
                repeat_count += 1;
            } else {
                repeat_count = 1;
                last_signature = Some(signature);
            }
            if repeat_count >= LOOP_REPEAT_LIMIT {
                stop_reason = Some(StopReason::LoopDetected);
                break;
            }

            round += 1;
        }

        // 熔断后强制总结：不带工具再发一轮，确保不会「停在半句话」。
        if let Some(reason) = stop_reason {
            let reason_code = match reason {
                StopReason::MaxRounds => "max_rounds",
                StopReason::LoopDetected => "loop_detected",
            };
            emit(StreamEvent::Stopped {
                reason: reason_code.into(),
            });
            let notice = match reason {
                StopReason::MaxRounds => format!(
                    "\n\n（已达到工具调用轮数上限 {max_rounds}，正在整理已有结果…）\n\n"
                ),
                StopReason::LoopDetected => {
                    "\n\n（检测到重复的工具调用，正在整理已有结果…）\n\n".to_string()
                }
            };
            emit(StreamEvent::Token {
                content: notice.clone(),
            });
            full_text.push_str(&notice);

            messages.push(ChatMsg::user(SUMMARY_INSTRUCTION));
            let mut summary = String::new();
            let res = client
                .stream_chat(&messages, None, Some(cancel.clone()), |d: Delta| {
                    if let Some(c) = &d.content {
                        summary.push_str(c);
                        emit(StreamEvent::Token {
                            content: c.clone(),
                        });
                    }
                })
                .await;
            match res {
                Ok(_) => full_text.push_str(&summary),
                Err(AppError::Abort) => {
                    emit(StreamEvent::Error {
                        message: "已中止".into(),
                        code: Some("ABORTED".into()),
                    });
                    return Err(AppError::Abort);
                }
                Err(e) => {
                    // 总结失败不抹掉已经产生的分析内容，提示后正常收尾。
                    let msg = format!("\n\n（整理阶段请求失败：{e}）");
                    emit(StreamEvent::Token {
                        content: msg.clone(),
                    });
                    full_text.push_str(&msg);
                }
            }
        }

        // 4. 落盘会话
        session.messages.push(super::types::ChatMessage {
            id: format!("msg_{}_ai", now_ms()),
            role: "assistant".into(),
            kind: "text".into(),
            content: full_text.clone(),
            sql: None,
            result: None,
            analysis: None,
            confirmation: None,
            is_streaming: None,
            timestamp: now_ms(),
        });
        session.updated_at = now_ms();
        if session.title.starts_with("会话 ") && session.messages.len() <= 2 {
            // 首轮对话用用户输入做标题
            session.title = input.chars().take(20).collect();
        }
        let _ = self.upsert_session(session);

        emit(StreamEvent::Complete {
            summary: Some("对话完成".into()),
        });
        Ok(full_text)
    }

    /// 执行单个工具调用，返回要回填给模型的 JSON 字符串
    async fn run_one_tool<F>(
        &self,
        call: &ToolCall,
        context: &mut DatabaseContext,
        cancel: &Arc<AtomicBool>,
        emit: &mut F,
    ) -> String
    where
        F: FnMut(StreamEvent) + Send + 'static,
    {
        let args: Value = serde_json::from_str(&call.function.arguments).unwrap_or_else(|_| json!({}));

        emit(StreamEvent::ToolStart {
            tool: call.function.name.clone(),
            params: Some(args.clone()),
        });

        let ctx = ToolCtx {
            db: &self.db,
            context: context.clone(),
            warning_threshold: self.config.read().await.execution.warning.max_rows,
        };
        let outcome = ctx.run(&call.function.name, &args).await;

        let payload: Value = match outcome {
            ToolOutcome::Done(v) => v,
            ToolOutcome::WithEvents(v, events) => {
                for e in events {
                    emit(e);
                }
                v
            }
            ToolOutcome::NeedsConfirm(op) => {
                let sql = op.operation.clone();
                let (tx, rx) = oneshot::channel();
                {
                    let mut map = self.confirms.lock().await;
                    map.insert(call.id.clone(), PendingConfirm { operation: op.clone(), tx });
                }
                emit(StreamEvent::ConfirmationRequired { operation: op.clone() });

                // 等待用户点击「确认执行」/「取消」/ 或发出取消
                let approved = tokio::select! {
                    r = rx => {
                        match r {
                            Ok(ans) => {
                                // 若用户改写了 SQL，按用户给的执行
                                let exec_sql = ans.execute_sql.clone().unwrap_or_else(|| sql.clone());
                                if ans.approved {
                                    emit(StreamEvent::SqlExecuting { sql: exec_sql.clone() });
                                    let r = self.db.execute(&context.connection_id, &context.db_path, &exec_sql).await;
                                    let v = if r.success {
                                        json!({
                                            "success": true,
                                            "affectedRows": r.affected_rows,
                                            "message": format!("用户已确认，执行成功，影响 {} 行", r.affected_rows.unwrap_or(0)),
                                        })
                                    } else {
                                        json!({ "error": r.message.unwrap_or_else(|| "执行失败".into()) })
                                    };
                                    v
                                } else {
                                    json!({ "cancelled": true, "message": "用户取消了该操作，请不要再尝试自动执行它。" })
                                }
                            }
                            Err(_) => json!({ "cancelled": true, "message": "确认已失效" }),
                        }
                    }
                    _ = wait_cancel(cancel.clone()) => {
                        json!({ "cancelled": true, "message": "对话已中止" })
                    }
                };
                {
                    let mut map = self.confirms.lock().await;
                    map.remove(&call.id);
                }
                approved
            }
        };

        emit(StreamEvent::ToolEnd {
            tool: call.function.name.clone(),
            result: payload.clone(),
        });

        let text = payload.to_string();
        if text.chars().count() > MAX_TOOL_RESULT_CHARS {
            let head: String = text.chars().take(MAX_TOOL_RESULT_CHARS).collect();
            format!("{head}…（结果过长已截断）")
        } else {
            text
        }
    }

    // -----------------------------------------------------------------------
    // 单轮辅助能力
    // -----------------------------------------------------------------------

    /// 自然语言 → SQL（纯 LLM，无工具）
    pub async fn generate_sql(
        &self,
        description: &str,
        context: &DatabaseContext,
    ) -> AppResult<Value> {
        self.ensure_ready().await?;
        let cfg = self.config.read().await.clone();
        let client = ChatClient::from_config(&cfg);
        let content = client
            .complete(&[
                ChatMsg::system(build_system_prompt(context)),
                ChatMsg::user(build_generate_sql_prompt(description)),
            ])
            .await?;
        let sql = extract_sql(&content);
        let safety = classify_sql_safety(&sql);
        Ok(json!({
            "sql": sql,
            "explanation": format!("生成的 SQL 安全级别为 {}", safety.label()),
            "safety": safety,
        }))
    }

    /// SQL 报错诊断
    pub async fn diagnose_error(
        &self,
        sql: &str,
        error: &str,
        context: &DatabaseContext,
    ) -> AppResult<Value> {
        self.ensure_ready().await?;
        let cfg = self.config.read().await.clone();
        let client = ChatClient::from_config(&cfg);
        let content = client
            .complete(&[
                ChatMsg::system(build_system_prompt(context)),
                ChatMsg::user(build_diagnose_prompt(sql, error)),
            ])
            .await
            .unwrap_or_else(|_| {
                "1. 原因：诊断失败\n2. 建议：请检查 SQL 语法是否正确".to_string()
            });

        let mut diagnosis = "未知错误".to_string();
        let mut suggestion = "请检查 SQL 语法".to_string();
        for line in content.lines() {
            let l = line.trim_start_matches(['-', '*', ' ']);
            if (l.contains("原因") || l.contains("错误")) && diagnosis == "未知错误" {
                diagnosis = l.to_string();
            } else if (l.contains("建议") || l.contains("修复")) && suggestion == "请检查 SQL 语法" {
                suggestion = l.to_string();
            }
        }
        let fixed = extract_sql(&content);
        let mut out = json!({ "diagnosis": diagnosis, "suggestion": suggestion });
        if !fixed.trim().is_empty() && fixed.to_lowercase() != sql.to_lowercase() {
            out["fixedSQL"] = json!(fixed);
        }
        Ok(out)
    }

    async fn ensure_ready(&self) -> AppResult<()> {
        if self.config.read().await.ready() {
            Ok(())
        } else {
            Err(AppError::AiNotReady)
        }
    }
}

/// 等待取消信号（50ms 粒度，仅用于 select 分支，不承担业务节奏）
async fn wait_cancel(cancel: Arc<AtomicBool>) {
    loop {
        if cancel.load(Ordering::SeqCst) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// 从回复中抽取 SQL：优先 ```sql 代码块，其次整段
pub fn extract_sql(content: &str) -> String {
    if let Some(start) = content.find("```sql") {
        let rest = &content[start + 6..];
        if let Some(end) = rest.find("```") {
            return rest[..end].trim().to_string();
        }
    }
    if let Some(start) = content.find("```") {
        let rest = &content[start + 3..];
        // 跳过语言标识行
        let rest = rest.split_once('\n').map(|(_, r)| r).unwrap_or(rest);
        if let Some(end) = rest.find("```") {
            return rest[..end].trim().to_string();
        }
    }
    content.trim().to_string()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 工具名 → 中文标题（给前端用）
pub fn title_of(tool: &str) -> &'static str {
    tool_title(tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_sql_from_fence() {
        let s = "好的：\n```sql\nSELECT * FROM t LIMIT 10;\n```\n说明";
        assert_eq!(extract_sql(s), "SELECT * FROM t LIMIT 10;");
    }

    #[test]
    fn extract_sql_plain() {
        assert_eq!(extract_sql("  SELECT 1  "), "SELECT 1");
    }

    #[test]
    fn extract_sql_unnamed_fence() {
        let s = "```\nSELECT 2\n```";
        assert_eq!(extract_sql(s), "SELECT 2");
    }

    fn mk_call(name: &str, args: &str) -> ToolCall {
        ToolCall {
            id: "call_1".into(),
            kind: "function".into(),
            function: super::super::llm::FunctionCall {
                name: name.into(),
                arguments: args.into(),
            },
        }
    }

    #[test]
    fn signature_same_for_identical_calls() {
        let a = calls_signature(&[mk_call("execute_query", "{\"sql\":\"SELECT 1\"}")]);
        let b = calls_signature(&[mk_call("execute_query", "{\"sql\":\"SELECT 1\"}")]);
        assert_eq!(a, b);
    }

    #[test]
    fn signature_differs_when_arguments_change() {
        let a = calls_signature(&[mk_call("execute_query", "{\"sql\":\"SELECT 1\"}")]);
        let b = calls_signature(&[mk_call("execute_query", "{\"sql\":\"SELECT 2\"}")]);
        assert_ne!(a, b);
    }
}
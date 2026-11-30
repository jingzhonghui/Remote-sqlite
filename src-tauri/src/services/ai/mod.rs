//! AI 助手模块
//!
//! 替代 Electron 版的 LangChain + ChatOpenAI 实现：
//! | Electron | 这里 |
//! |---|---|
//! | `@langchain/openai` ChatOpenAI | [`llm::ChatClient`]（reqwest + SSE） |
//! | `langchain` createAgent | [`agent::Agent::chat_stream`]（自建 ReAct 循环） |
//! | `safeStorage` 加密 | [`config`]（系统凭据库 keyring） |
//! | electron-store | [`crate::services::store::Store`] |

pub mod agent;
pub mod analytics;
pub mod config;
pub mod llm;
pub mod model_catalog;
pub mod prompts;
pub mod responses;
pub mod safety;
pub mod tools;
pub mod types;

pub use agent::{Agent, ConfirmAnswer, ConfirmMap, PendingConfirm};
pub use config::AiConfigStore;
pub use types::{AiConfig, ChatSession, DatabaseContext, StreamEvent};
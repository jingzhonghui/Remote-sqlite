//! 模型目录拉取（`GET {baseUrl}/models`）。
//!
//! 为什么在 Rust 侧：API Key 只应留在主进程，且 WebView 的 CSP 只放行
//! `ipc:`，渲染层无法直接访问外部地址。
//!
//! 两种接口格式（`openai-compatible` / `openai-responses`）的列表端点与鉴权头
//! 完全相同，所以这里不按格式分派。

use std::collections::HashSet;
use std::time::Duration;

use serde_json::Value;

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_MODELS: usize = 500;
const MAX_ID_LEN: usize = 200;

/// 规范化 Base URL：去空白与尾部斜杠，并剥掉可能被误填的完整端点。
pub fn normalize_base_url(raw: &str) -> String {
    let mut base = raw.trim().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/responses"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            base = stripped.trim_end_matches('/').to_string();
            break;
        }
    }
    base
}

/// 拉取模型 id 列表。成功返回去重、排序后的 id；失败返回可直接展示的中文原因。
pub async fn fetch_models(base_url: &str, api_key: &str) -> Result<Vec<String>, String> {
    let base = normalize_base_url(base_url);
    if base.is_empty() {
        return Err("请先填写 API 地址".into());
    }
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("AI 服务地址仅支持 HTTP 或 HTTPS".into());
    }

    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent("RemoteSQLite/0.9")
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let mut request = client
        .get(format!("{base}/models"))
        .header("accept", "application/json");
    if !api_key.trim().is_empty() {
        request = request.bearer_auth(api_key.trim());
    }

    let response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "获取模型列表超时：AI 服务长时间无响应".to_string()
        } else {
            format!("无法连接到 AI 服务：{e}")
        }
    })?;

    let status = response.status();
    if !status.is_success() {
        let code = status.as_u16();
        let message = match code {
            401 | 403 => "鉴权失败：API Key 无效或未授权".to_string(),
            404 => "该地址没有 /models 接口，请确认地址以 /v1 结尾".to_string(),
            429 => "请求过于频繁：已触发速率限制".to_string(),
            s if s >= 500 => "AI 服务暂时不可用：服务器错误".to_string(),
            s => format!("获取模型列表失败：HTTP {s}"),
        };
        return Err(message);
    }

    let payload: Value = response
        .json()
        .await
        .map_err(|_| "该地址返回的不是 JSON，可能不是模型列表接口".to_string())?;

    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for raw in extract_ids(&payload) {
        let id = raw.trim().to_string();
        if id.is_empty() || id.chars().count() > MAX_ID_LEN || !seen.insert(id.clone()) {
            continue;
        }
        models.push(id);
        if models.len() >= MAX_MODELS {
            break;
        }
    }

    if models.is_empty() {
        return Err("该服务没有返回任何模型".into());
    }
    models.sort();
    Ok(models)
}

/// 兼容四种响应形态：OpenAI 标准 `{data:[{id}]}`、`{data:["id"]}`、
/// 本地服务的 `{models:[...]}`，以及裸数组。
fn extract_ids(payload: &Value) -> Vec<String> {
    let list: &[Value] = if let Some(arr) = payload.as_array() {
        arr.as_slice()
    } else if let Some(arr) = payload.get("data").and_then(|v| v.as_array()) {
        arr.as_slice()
    } else if let Some(arr) = payload.get("models").and_then(|v| v.as_array()) {
        arr.as_slice()
    } else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in list {
        if let Some(s) = item.as_str() {
            out.push(s.to_string());
            continue;
        }
        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
            out.push(id.to_string());
        } else if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
            out.push(name.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_full_endpoint() {
        assert_eq!(
            normalize_base_url(" https://api.example.com/v1/chat/completions/ "),
            "https://api.example.com/v1"
        );
        assert_eq!(
            normalize_base_url("https://api.example.com/v1/responses"),
            "https://api.example.com/v1"
        );
        assert_eq!(
            normalize_base_url("https://api.example.com/v1/"),
            "https://api.example.com/v1"
        );
    }

    #[test]
    fn extracts_standard_data_objects() {
        let ids = extract_ids(&json!({ "data": [{ "id": "gpt-4o" }, { "id": "o3" }] }));
        assert_eq!(ids, vec!["gpt-4o", "o3"]);
    }

    #[test]
    fn extracts_string_data_and_models_and_bare_array() {
        assert_eq!(extract_ids(&json!({ "data": ["a", "b"] })), vec!["a", "b"]);
        assert_eq!(extract_ids(&json!({ "models": [{ "name": "c" }] })), vec!["c"]);
        assert_eq!(extract_ids(&json!(["d"])), vec!["d"]);
    }
}

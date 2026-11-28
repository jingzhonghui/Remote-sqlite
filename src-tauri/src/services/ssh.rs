//! SSH 服务（russh）
//!
//! 对应 `electron/services/sshService.ts`。
//! - 密码 / 私钥两种认证（Agent 认证按计划移除）
//! - `exec` 收集 stdout / stderr / exit code
//! - `list_directory` 移植原 `ls -la` 解析逻辑

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use russh::client::{self, Handle};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub auth_type: String, // password | privateKey
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConnInfo {
    pub id: String,
    pub name: String,
    pub host: String,
    pub status: String,
}

pub struct SshSession {
    pub config: SshConfig,
    pub handle: Handle<ClientHandler>,
    /// 建立时间（Unix 毫秒）
    pub connected_at: u64,
}

pub type SharedHandle = Handle<ClientHandler>;

/// russh 回调处理器
pub struct ClientHandler {
    expected_fingerprint: Option<String>,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKey,
    ) -> Result<bool, Self::Error> {
        // 首版不做 host key 固定验证（与 ssh2 默认行为一致：接受任意主机密钥）
        let _ = &self.expected_fingerprint;
        Ok(true)
    }
}

#[derive(Default)]
pub struct SshService {
    sessions: Mutex<HashMap<String, Arc<SshSession>>>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl SshService {
    pub fn new() -> Self {
        Self::default()
    }

    /// 建立连接（内部使用），返回 handle
    async fn open(config: &SshConfig) -> AppResult<Handle<ClientHandler>> {
        let handler = ClientHandler {
            expected_fingerprint: None,
        };
        let ssh_config = Arc::new(client::Config {
            inactivity_timeout: Some(Duration::from_secs(600)),
            ..Default::default()
        });

        let addr = (config.host.as_str(), config.port);
        let connect_fut = client::connect(ssh_config, addr, handler);
        let mut session = tokio::time::timeout(Duration::from_secs(20), connect_fut)
            .await
            .map_err(|_| AppError::Ssh("连接超时".into()))?
            .map_err(|e| AppError::Ssh(format!("连接失败: {e}")))?;

        let authed = match config.auth_type.as_str() {
            "privateKey" => {
                let key_text = config
                    .private_key
                    .as_deref()
                    .ok_or_else(|| AppError::Ssh("未提供私钥".into()))?;
                // russh 0.60 的 keys 模块直接返回 PrivateKey（不再有 KeyPair）
                let private_key = russh::keys::decode_secret_key(
                    key_text,
                    config.passphrase.as_deref().filter(|s| !s.is_empty()),
                )
                .map_err(|e| AppError::Ssh(format!("私钥解析失败: {e}")))?;
                // RSA 需要按服务端支持选择 hash 算法（sha2-256/512），否则老服务端可能拒绝
                let hash_alg = session
                    .best_supported_rsa_hash()
                    .await
                    .ok()
                    .flatten()
                    .flatten();
                let key = russh::keys::PrivateKeyWithHashAlg::new(Arc::new(private_key), hash_alg);
                session
                    .authenticate_publickey(&config.username, key)
                    .await
                    .map_err(|e| AppError::Ssh(format!("公钥认证失败: {e}")))?
            }
            _ => {
                let password = config.password.clone().unwrap_or_default();
                session
                    .authenticate_password(&config.username, password)
                    .await
                    .map_err(|e| AppError::Ssh(format!("密码认证失败: {e}")))?
            }
        };

        if !authed.success() {
            return Err(AppError::Ssh("认证失败：用户名或凭据不正确".into()));
        }
        Ok(session)
    }

    /// 测试连接：连上就断开
    pub async fn test_connection(&self, config: &SshConfig) -> AppResult<String> {
        let session = Self::open(config).await?;
        let _ = session
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        Ok("连接成功".into())
    }

    pub async fn connect(&self, config: &SshConfig) -> AppResult<String> {
        // 空的 id 视为未提供（前端新建连接时可能传空串）
        let connection_id = match config.id.as_deref().map(str::trim) {
            Some(id) if !id.is_empty() => id.to_string(),
            _ => format!("conn_{}_{}", now_ms(), uuid::Uuid::new_v4().simple()),
        };

        // 已存在则先断开
        {
            let mut map = self.sessions.lock().await;
            if let Some(old) = map.remove(&connection_id) {
                let _ = old
                    .handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
            }
        }

        let handle = Self::open(config).await?;
        let session = Arc::new(SshSession {
            config: config.clone(),
            handle,
            connected_at: now_ms(),
        });
        self.sessions
            .lock()
            .await
            .insert(connection_id.clone(), session);
        Ok(connection_id)
    }

    pub async fn disconnect(&self, connection_id: &str) -> bool {
        let removed = self.sessions.lock().await.remove(connection_id);
        if let Some(s) = removed {
            let _ = s
                .handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
            true
        } else {
            false
        }
    }

    pub async fn disconnect_all(&self) {
        let all: Vec<Arc<SshSession>> = {
            let mut map = self.sessions.lock().await;
            let v = map.drain().map(|(_, s)| s).collect();
            v
        };
        for s in all {
            let _ = s
                .handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
        }
    }

    pub async fn list_connections(&self) -> Vec<SshConnInfo> {
        let map = self.sessions.lock().await;
        map.values()
            .map(|s| SshConnInfo {
                id: s.config.id.clone().unwrap_or_default(),
                name: s.config.name.clone(),
                host: format!("{}:{}", s.config.host, s.config.port),
                status: "connected".into(),
            })
            .collect()
    }

    /// 获取连接元信息（供 UI 展示隧道信息）
    pub async fn connection_meta(&self, connection_id: &str) -> Option<(String, String, u16, String, u64)> {
        let map = self.sessions.lock().await;
        map.get(connection_id).map(|s| {
            (
                s.config.username.clone(),
                s.config.host.clone(),
                s.config.port,
                s.config.auth_type.clone(),
                s.connected_at,
            )
        })
    }

    async fn get_handle(&self, connection_id: &str) -> AppResult<Arc<SshSession>> {
        self.sessions
            .lock()
            .await
            .get(connection_id)
            .cloned()
            .ok_or(AppError::NotConnected)
    }

    /// 执行远程命令
    pub async fn exec(
        &self,
        connection_id: &str,
        command: &str,
    ) -> AppResult<(String, String, u32)> {
        let session = self.get_handle(connection_id).await?;
        let mut channel = session
            .handle
            .channel_open_session()
            .await
            .map_err(|e| AppError::Ssh(format!("打开通道失败: {e}")))?;

        channel
            .exec(true, command)
            .await
            .map_err(|e| AppError::Ssh(format!("执行失败: {e}")))?;

        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut code: u32 = 0;

        // `wait()` 在通道关闭后返回 None，因此循环到 None 即代表已收齐
        // stdout / stderr / exit status（与 electron 版 sshService 行为一致）。
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { ref data } => stdout.extend_from_slice(data),
                ChannelMsg::ExtendedData { ref data, ext } => {
                    if ext == 1 {
                        stderr.extend_from_slice(data)
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => code = exit_status,
                _ => {}
            }
        }

        Ok((
            String::from_utf8_lossy(&stdout).to_string(),
            String::from_utf8_lossy(&stderr).to_string(),
            code,
        ))
    }

    /// 用 stdin 方式执行 sqlite3（避免 shell 引号问题）
    pub async fn exec_sqlite_json(
        &self,
        connection_id: &str,
        db_path: &str,
        sql: &str,
    ) -> AppResult<(String, String, u32)> {
        let session = self.get_handle(connection_id).await?;
        let mut channel = session
            .handle
            .channel_open_session()
            .await
            .map_err(|e| AppError::Ssh(format!("打开通道失败: {e}")))?;

        let escaped = shell_quote_path(db_path);
        let cmd = format!("sqlite3 -batch -json {escaped}");
        channel
            .exec(true, cmd)
            .await
            .map_err(|e| AppError::Ssh(format!("执行失败: {e}")))?;

        channel
            .data(sql.as_bytes())
            .await
            .map_err(|e| AppError::Ssh(format!("写入 SQL 失败: {e}")))?;
        // 必须 EOF，否则 sqlite3 一直等待输入
        channel
            .eof()
            .await
            .map_err(|e| AppError::Ssh(format!("关闭输入失败: {e}")))?;

        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut code: u32 = 0;
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { ref data }) => stdout.extend_from_slice(data),
                Some(ChannelMsg::ExtendedData { ref data, ext }) => {
                    if ext == 1 {
                        stderr.extend_from_slice(data)
                    }
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => code = exit_status,
                None => break,
                _ => {}
            }
        }
        Ok((
            String::from_utf8_lossy(&stdout).to_string(),
            String::from_utf8_lossy(&stderr).to_string(),
            code,
        ))
    }

    /// 列出远程目录
    pub async fn list_directory(
        &self,
        connection_id: &str,
        dir_path: &str,
    ) -> AppResult<DirListing> {
        let normalized = {
            let t = dir_path.trim();
            if t.is_empty() { "~".to_string() } else { t.to_string() }
        };

        let cd_path = if normalized.starts_with('~') {
            normalized.clone()
        } else {
            format!("\"{}\"", normalized.replace('"', "\\\""))
        };

        let command = format!(
            "cd {cd_path} 2>/dev/null && ls -la 2>/dev/null || echo \"ERROR: Permission denied or directory not found\""
        );
        let (stdout, _stderr, code) = self.exec(connection_id, &command).await?;

        if stdout.contains("ERROR:") || code != 0 {
            return Err(AppError::msg("无法访问该目录"));
        }

        // 真实路径
        let pwd_cmd = format!("cd {cd_path} 2>/dev/null && pwd");
        let (pwd_stdout, _, _) = self.exec(connection_id, &pwd_cmd).await?;
        let actual_path = {
            let t = pwd_stdout.trim();
            if t.is_empty() { normalized.clone() } else { t.to_string() }
        };

        let parent_cmd = format!("dirname \"{}\"", actual_path.replace('"', "\\\""));
        let (parent_stdout, _, _) = self.exec(connection_id, &parent_cmd).await?;
        let parent_trim = parent_stdout.trim();
        let parent = if parent_trim == actual_path {
            None
        } else {
            Some(parent_trim.to_string())
        };

        let mut items: Vec<DirEntry> = Vec::new();
        for line in stdout.lines() {
            let line = line.trim_end();
            if line.is_empty() || line.starts_with("total") || line.ends_with(" .") {
                continue;
            }
            if let Some(entry) = parse_ls_line(line) {
                items.push(entry);
            }
        }

        items.sort_by(|a, b| {
            let a_dir = a.kind == "directory";
            let b_dir = b.kind == "directory";
            match (a_dir, b_dir) {
                (true, false) => std::cmp::Ordering::Less,
                (false, true) => std::cmp::Ordering::Greater,
                _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
            }
        });

        Ok(DirListing {
            success: true,
            path: actual_path,
            parent,
            items,
            message: None,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub size: u64,
    pub modified: String,
    pub is_db_file: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub success: bool,
    pub path: String,
    pub parent: Option<String>,
    pub items: Vec<DirEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// 单引号包裹并转义（等价于 shell 的 `'...'`）
pub fn shell_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// 路径参数引号化：展开前导 `~` / `~/` / `~user`
///
/// 单引号内 `~` 不会被 shell 展开，所以 `'~/a.db'` 会被 sqlite3 当成字面量路径而打开失败。
/// 这里把 `~` 部分放到引号外，其余仍单引号包裹。
pub fn shell_quote_path(p: &str) -> String {
    if p == "~" {
        return "\"$HOME\"".to_string();
    }
    if let Some(rest) = p.strip_prefix("~/") {
        return format!("\"$HOME\"/{}", shell_single_quote(rest));
    }
    if let Some(rest) = p.strip_prefix('~') {
        if let Some((user, tail)) = rest.split_once('/') {
            if !user.is_empty()
                && user
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
            {
                let home = format!("\"$(getent passwd {user} | cut -d: -f6)\"");
                return if tail.is_empty() {
                    home
                } else {
                    format!("{home}/{}", shell_single_quote(tail))
                };
            }
        } else if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return format!("\"$(getent passwd {rest} | cut -d: -f6)\"");
        }
    }
    shell_single_quote(p)
}

/// 解析 `ls -la` 的一行
///
/// 形如：`-rw-r--r-- 1 user group 1234 Mar 12 14:33 name.db`
fn parse_ls_line(line: &str) -> Option<DirEntry> {
    let mut parts = line.split_whitespace();
    let perms = parts.next()?;
    let type_char = perms.chars().next()?;
    if !matches!(type_char, '-' | 'd' | 'l' | 'c' | 'b' | 's' | 'p') {
        return None;
    }
    // 权限串应为 9 位 rwx 形式（符号链接可能带 @ / +）
    if perms.len() < 10 {
        return None;
    }
    let _links = parts.next()?;
    let _owner = parts.next()?;
    let _group = parts.next()?;
    let size_str = parts.next()?;
    let size: u64 = size_str.parse().ok()?;
    let _month = parts.next()?;
    let _day = parts.next()?;
    let _time_or_year = parts.next()?;
    // 剩余部分为文件名（可能含空格）
    let name = parts.collect::<Vec<_>>().join(" ");
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }

    let kind = match type_char {
        'd' => "directory",
        'l' => "link",
        _ => "file",
    };

    let is_db_file = kind == "file"
        && (name.ends_with(".db") || name.ends_with(".sqlite") || name.ends_with(".sqlite3"));

    let modified = format!("{_month} {_day} {_time_or_year}");

    Some(DirEntry {
        name,
        kind: kind.to_string(),
        size,
        modified,
        is_db_file,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_file() {
        let e = parse_ls_line("-rw-r--r-- 1 user group 1234 Mar 12 14:33 app.db").unwrap();
        assert_eq!(e.name, "app.db");
        assert_eq!(e.kind, "file");
        assert_eq!(e.size, 1234);
        assert!(e.is_db_file);
    }

    #[test]
    fn parse_dir() {
        let e = parse_ls_line("drwxr-xr-x 2 user group 4096 Jan  1 2024 my dir").unwrap();
        assert_eq!(e.kind, "directory");
        assert_eq!(e.name, "my dir");
        assert!(!e.is_db_file);
    }

    #[test]
    fn parse_link() {
        let e = parse_ls_line("lrwxrwxrwx 1 root root 5 Jan 1 00:00 link -> target").unwrap();
        assert_eq!(e.kind, "link");
    }

    #[test]
    fn skip_total() {
        assert!(parse_ls_line("total 48").is_none());
    }

    #[test]
    fn skip_dot() {
        assert!(parse_ls_line("drwxr-xr-x 2 user group 4096 Jan  1 2024 .").is_none());
    }

    #[test]
    fn quote() {
        assert_eq!(shell_single_quote("/a/b'c.db"), "'/a/b'\\''c.db'");
    }

    #[test]
    fn quote_path_expands_home() {
        assert_eq!(shell_quote_path("~"), "\"$HOME\"");
        assert_eq!(shell_quote_path("~/a.db"), "\"$HOME\"/'a.db'");
        assert_eq!(shell_quote_path("~/a b'c.db"), "\"$HOME\"/'a b'\\''c.db'");
        assert_eq!(shell_quote_path("/srv/a.db"), "'/srv/a.db'");
        assert_eq!(
            shell_quote_path("~jzh/x.db"),
            "\"$(getent passwd jzh | cut -d: -f6)\"/'x.db'"
        );
    }
}
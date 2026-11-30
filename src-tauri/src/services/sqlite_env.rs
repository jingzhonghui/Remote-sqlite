//! 远程 SQLite3 环境检测与自动安装
//!
//! 远程查询统一使用 `sqlite3 -batch -json`，而 `json` 输出模式自
//! **SQLite 3.33.0（2020-08-14）** 起才提供，因此「能用」的最低版本是 3.33.0。
//! 只判断 `command -v sqlite3` 不够：CentOS 7（3.7）、Ubuntu 20.04（3.31）
//! 都有 sqlite3，但不支持 `-json`。
//!
//! 自动安装遵循「方案 A」：仅当登录用户是 root，或拥有免密 sudo 时执行；
//! 否则只返回手动安装命令，由前端提示用户自行处理。

use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::services::ssh::SshService;

/// 远程 `sqlite3 -json` 所需的最低版本
pub const MIN_VERSION: (u64, u64, u64) = (3, 33, 0);
pub const MIN_VERSION_TEXT: &str = "3.33.0";

/// 安装命令的最长等待时间（秒）
const INSTALL_TIMEOUT_SECS: u64 = 240;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteEnvStatus {
    /// 远程是否能找到可执行的 sqlite3
    pub installed: bool,
    /// `sqlite3 --version` 的原始首行（如 `3.45.1 2024-01-30 ...`）
    pub version: Option<String>,
    /// 版本是否满足 `-json` 的要求（≥ 3.33.0）
    pub version_ok: bool,
    /// 最低版本要求（供前端展示）
    pub version_required: String,
    /// 当前是否具备执行自动安装的权限（root 或免密 sudo + 已知包管理器）
    pub can_install: bool,
    /// 识别到的系统包管理器：apt-get / dnf / yum / microdnf / apk / zypper / pacman / brew / pkg
    pub package_manager: Option<String>,
    /// 手动安装命令（无权限或自动安装失败时展示）
    pub install_command: Option<String>,
    pub is_root: bool,
    pub sudo_nopasswd: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteInstallResult {
    pub success: bool,
    pub message: String,
    /// 安装后的最新环境状态
    pub status: SqliteEnvStatus,
    /// 安装命令输出（截断后）
    pub log: Option<String>,
}

/// 解析 `3.45.1 2024-01-30 ...` 这类版本号，返回 (major, minor, patch)
fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let token = text.split_whitespace().next()?;
    let mut parts = token.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
    Some((major, minor, patch))
}

fn manager_install_arg(manager: &str) -> String {
    match manager {
        "apt-get" => "apt-get install -y sqlite3".into(),
        "dnf" => "dnf install -y sqlite".into(),
        "yum" => "yum install -y sqlite".into(),
        "microdnf" => "microdnf install -y sqlite".into(),
        "apk" => "apk add --no-cache sqlite".into(),
        "zypper" => "zypper --non-interactive install sqlite3".into(),
        "pacman" => "pacman -Sy --noconfirm sqlite".into(),
        "brew" => "brew install sqlite".into(),
        "pkg" => "pkg install -y sqlite3".into(),
        other => format!("{other} install -y sqlite3"),
    }
}

fn with_prefix(command: &str, use_sudo: bool) -> String {
    if use_sudo {
        format!("sudo -n {command}")
    } else {
        command.to_string()
    }
}

/// 带超时地执行远程命令（包管理器卡住时避免前端一直等待）
async fn run_command(
    ssh: &SshService,
    connection_id: &str,
    command: &str,
) -> AppResult<(String, String, u32)> {
    match tokio::time::timeout(
        Duration::from_secs(INSTALL_TIMEOUT_SECS),
        ssh.exec(connection_id, command),
    )
    .await
    {
        Ok(result) => result,
        Err(_) => Err(AppError::msg(format!(
            "命令执行超时（{INSTALL_TIMEOUT_SECS} 秒）"
        ))),
    }
}

fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max_chars).collect();
    out.push_str("\n…（输出已截断）");
    out
}

/// 检测远程 sqlite3 的安装情况、版本、权限与包管理器
pub async fn detect(ssh: &SshService, connection_id: &str) -> AppResult<SqliteEnvStatus> {
    // 1) 是否存在 + 版本
    let version_cmd = "if command -v sqlite3 >/dev/null 2>&1; then \
         echo 1; sqlite3 --version 2>/dev/null | head -n 1; \
       else echo 0; fi";
    let (version_out, _, _) = ssh.exec(connection_id, version_cmd).await?;
    let mut lines = version_out.lines();
    let installed = lines.next().map(|l| l.trim() == "1").unwrap_or(false);
    let mut version = lines
        .next()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty());
    // 只保留版本号本身（去掉日期与哈希），便于展示与比较
    if let Some(v) = version.as_mut() {
        if let Some(token) = v.split_whitespace().next() {
            *v = token.to_string();
        }
    }

    let parsed = version.as_deref().and_then(parse_version);
    let version_ok = parsed.map(|v| v >= MIN_VERSION).unwrap_or(false);

    // 2) 当前用户与 sudo 权限（非 root 才检查免密 sudo）
    let (uid_out, _, _) = ssh.exec(connection_id, "id -u 2>/dev/null").await?;
    let is_root = uid_out.trim() == "0";

    let sudo_nopasswd = if is_root {
        false
    } else {
        let (out, _, _) = ssh
            .exec(
                connection_id,
                "if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; \
                 then echo 1; else echo 0; fi",
            )
            .await?;
        out.trim() == "1"
    };

    // 3) 包管理器（按常见优先级取第一个）
    let managers_cmd = "for m in apt-get dnf yum microdnf apk zypper pacman brew pkg; do \
         if command -v \"$m\" >/dev/null 2>&1; then echo \"$m\"; break; fi; \
       done";
    let (manager_out, _, _) = ssh.exec(connection_id, managers_cmd).await?;
    let package_manager = manager_out
        .lines()
        .next()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty());

    let can_install = package_manager.is_some() && (is_root || sudo_nopasswd);
    let install_command = package_manager
        .as_ref()
        .map(|m| with_prefix(&manager_install_arg(m), !is_root));

    Ok(SqliteEnvStatus {
        installed,
        version,
        version_ok,
        version_required: MIN_VERSION_TEXT.to_string(),
        can_install,
        package_manager,
        install_command,
        is_root,
        sudo_nopasswd,
    })
}

/// 自动安装 sqlite3。无权限/无包管理器时返回 `success: false` 与手动命令。
pub async fn install(ssh: &SshService, connection_id: &str) -> AppResult<SqliteInstallResult> {
    let before = detect(ssh, connection_id).await?;
    if before.version_ok {
        return Ok(SqliteInstallResult {
            success: true,
            message: format!(
                "SQLite 已可用：{}",
                before.version.as_deref().unwrap_or("版本未知")
            ),
            status: before,
            log: None,
        });
    }

    let Some(manager) = before.package_manager.clone() else {
        return Ok(SqliteInstallResult {
            success: false,
            message: format!(
                "未识别到系统包管理器，无法自动安装。请手动安装 SQLite {MIN_VERSION_TEXT} 或更高版本。"
            ),
            status: before,
            log: None,
        });
    };

    if !before.can_install {
        return Ok(SqliteInstallResult {
            success: false,
            message: format!(
                "当前用户没有 root 权限，也没有免密 sudo，无法自动安装。\n可让有权限的账号执行：{}",
                before.install_command.clone().unwrap_or_default()
            ),
            status: before,
            log: None,
        });
    }

    let use_sudo = !before.is_root;
    let command = with_prefix(&manager_install_arg(&manager), use_sudo);

    let (out, err, mut code) = match run_command(ssh, connection_id, &command).await {
        Ok(v) => v,
        Err(e) => {
            return Ok(SqliteInstallResult {
                success: false,
                message: format!("自动安装失败：{e}"),
                status: before,
                log: None,
            })
        }
    };
    let mut log = format!("$ {command}\n{out}{err}");

    // apt 的软件包索引缺失时，自动 update 后重试一次
    if code != 0 && manager == "apt-get" {
        let combined = format!("{out}{err}").to_lowercase();
        if combined.contains("unable to locate package")
            || combined.contains("has no installation candidate")
        {
            let update_cmd = with_prefix("apt-get update", use_sudo);
            if let Ok((uout, uerr, ucode)) =
                run_command(ssh, connection_id, &update_cmd).await
            {
                log.push_str(&format!("\n$ {update_cmd}\n{uout}{uerr}"));
                if ucode == 0 {
                    if let Ok((out2, err2, code2)) =
                        run_command(ssh, connection_id, &command).await
                    {
                        log.push_str(&format!("\n$ {command}\n{out2}{err2}"));
                        code = code2;
                    }
                }
            }
        }
    }

    let after = detect(ssh, connection_id).await?;
    let version = after
        .version
        .clone()
        .unwrap_or_else(|| "未知".to_string());

    let (success, message) = if after.version_ok {
        (true, format!("SQLite 已安装：{version}"))
    } else if after.installed {
        (
            false,
            format!(
                "已安装 sqlite3，但版本为 {version}，仍低于 {MIN_VERSION_TEXT}。\
                 当前系统软件源可能不提供新版，请升级系统或手动安装 SQLite ≥ {MIN_VERSION_TEXT}。"
            ),
        )
    } else if code != 0 {
        (
            false,
            format!("自动安装失败（退出码 {code}），请查看日志或手动安装。"),
        )
    } else {
        (
            false,
            "安装命令已执行，但仍未检测到 sqlite3，请手动检查。".to_string(),
        )
    };

    Ok(SqliteInstallResult {
        success,
        message,
        status: after,
        log: Some(truncate(&log, 6000)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_versions() {
        assert_eq!(parse_version("3.45.1 2024-01-30 12:00:00"), Some((3, 45, 1)));
        assert_eq!(parse_version("3.8.11.1"), Some((3, 8, 11)));
        assert_eq!(parse_version("3.33"), Some((3, 33, 0)));
        assert_eq!(parse_version(""), None);
        assert_eq!(parse_version("not-a-version"), None);
    }

    #[test]
    fn compares_against_minimum() {
        assert!((3, 33, 0) >= MIN_VERSION);
        assert!((3, 32, 9) < MIN_VERSION);
        assert!((3, 7, 17) < MIN_VERSION);
        assert!((4, 0, 0) >= MIN_VERSION);
    }

    #[test]
    fn builds_manager_commands() {
        assert_eq!(manager_install_arg("apt-get"), "apt-get install -y sqlite3");
        assert_eq!(manager_install_arg("dnf"), "dnf install -y sqlite");
        assert_eq!(
            with_prefix(&manager_install_arg("apk"), true),
            "sudo -n apk add --no-cache sqlite"
        );
        assert_eq!(
            with_prefix(&manager_install_arg("apt-get"), false),
            "apt-get install -y sqlite3"
        );
    }

    #[test]
    fn truncates_long_logs_on_char_boundary() {
        let text = "中文输出".repeat(100);
        let out = truncate(&text, 10);
        let expected: String = text.chars().take(10).collect();
        assert!(out.starts_with(&expected));
        assert!(out.ends_with("（输出已截断）"));
    }
}

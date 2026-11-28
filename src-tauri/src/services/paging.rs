//! 结果集分页
//!
//! 仅对「单条、可包裹」的 SELECT 语句做分页：
//! - `SELECT COUNT(*) FROM (user_sql)` 取总数
//! - `SELECT * FROM (user_sql) LIMIT n OFFSET m` 取当前页
//!
//! PRAGMA / EXPLAIN / 写操作 / 多语句 一律原样执行，`paged = false`。

use serde::Serialize;
use sqlparser::ast::Statement;
use sqlparser::dialect::SQLiteDialect;
use sqlparser::parser::Parser;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagedResult {
    pub success: bool,
    pub columns: Vec<String>,
    pub rows: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// 是否真的做了分页（前端据此决定是否显示分页器）
    pub paged: bool,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

/// 判断语句能否被 `SELECT * FROM (...) LIMIT ...` 包裹
fn can_wrap(stmt: &Statement) -> bool {
    matches!(stmt, Statement::Query(_))
}

/// 判断是否为「读查询」。PRAGMA / EXPLAIN 需要单独处理（不能包裹）。
fn classify(sql: &str) -> Classification {
    let trimmed = sql.trim_start();
    let head = trimmed
        .chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .collect::<String>()
        .to_ascii_uppercase();
    match head.as_str() {
        "PRAGMA" | "EXPLAIN" | "ATTACH" | "DETACH" | "VACUUM" | "ANALYZE" => {
            Classification::NoPaging
        }
        _ => Classification::Parse,
    }
}

enum Classification {
    /// 不能分页：PRAGMA 等
    NoPaging,
    /// 尝试解析后判断
    Parse,
}

/// 计算分页后的 SQL
///
/// 返回 `(paged, count_sql, page_sql)`
pub fn build_paged_sql(sql: &str, page: u32, page_size: u32) -> (bool, Option<String>, Option<String>) {
    let page = page.max(1);
    let page_size = page_size.clamp(1, 1000);
    let offset = (page - 1) * page_size;

    if matches!(classify(sql), Classification::NoPaging) {
        return (false, None, None);
    }

    let dialect = SQLiteDialect {};
    let stmts = match Parser::parse_sql(&dialect, sql) {
        Ok(s) => s,
        Err(_) => return (false, None, None),
    };
    // 只处理单条语句
    if stmts.len() != 1 {
        return (false, None, None);
    }
    if !can_wrap(&stmts[0]) {
        return (false, None, None);
    }

    // 去掉末尾分号
    let body = sql.trim().trim_end_matches(';').trim();
    let count_sql = format!("SELECT COUNT(*) AS __cnt FROM ({body})");
    let page_sql = format!("SELECT * FROM ({body}) LIMIT {page_size} OFFSET {offset}");
    (true, Some(count_sql), Some(page_sql))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_select_is_paged() {
        let (paged, count, page) = build_paged_sql("SELECT * FROM users", 2, 10);
        assert!(paged);
        assert_eq!(
            count.unwrap(),
            "SELECT COUNT(*) AS __cnt FROM (SELECT * FROM users)"
        );
        assert_eq!(
            page.unwrap(),
            "SELECT * FROM (SELECT * FROM users) LIMIT 10 OFFSET 10"
        );
    }

    #[test]
    fn trailing_semicolon_removed() {
        let (paged, _, page) = build_paged_sql("SELECT 1;", 1, 5);
        assert!(paged);
        assert_eq!(page.unwrap(), "SELECT * FROM (SELECT 1) LIMIT 5 OFFSET 0");
    }

    #[test]
    fn pragma_not_paged() {
        let (paged, _, _) = build_paged_sql("PRAGMA table_info(users)", 1, 10);
        assert!(!paged);
    }

    #[test]
    fn write_not_paged() {
        assert!(!build_paged_sql("INSERT INTO t VALUES (1)", 1, 10).0);
        assert!(!build_paged_sql("UPDATE t SET a=1", 1, 10).0);
        assert!(!build_paged_sql("DELETE FROM t", 1, 10).0);
        assert!(!build_paged_sql("CREATE TABLE t(a)", 1, 10).0);
    }

    #[test]
    fn multi_statement_not_paged() {
        assert!(!build_paged_sql("SELECT 1; SELECT 2", 1, 10).0);
    }

    #[test]
    fn explain_not_paged() {
        assert!(!build_paged_sql("EXPLAIN SELECT * FROM t", 1, 10).0);
    }

    #[test]
    fn page_bounds() {
        let (_, _, page) = build_paged_sql("SELECT 1", 3, 20);
        assert_eq!(page.unwrap(), "SELECT * FROM (SELECT 1) LIMIT 20 OFFSET 40");
        // page 0 视为 1
        let (_, _, page) = build_paged_sql("SELECT 1", 0, 20);
        assert_eq!(page.unwrap(), "SELECT * FROM (SELECT 1) LIMIT 20 OFFSET 0");
    }
}
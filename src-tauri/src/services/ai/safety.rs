//! SQL 安全分级与影响预估
//!
//! 对应 `electron/ai/utils/sql-safety.ts`。
//! 判断规则保持逐条等价，避免行为漂移。

use regex::Regex;
use serde::Serialize;
use std::sync::OnceLock;

use crate::services::sqlite::DbService;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SafetyLevel {
    Safe,
    Warning,
    Dangerous,
}

impl SafetyLevel {
    pub fn label(self) -> &'static str {
        match self {
            SafetyLevel::Safe => "安全",
            SafetyLevel::Warning => "警告",
            SafetyLevel::Dangerous => "危险",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactEstimate {
    pub level: SafetyLevel,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affected_rows: Option<i64>,
    pub can_auto_execute: bool,
}

/// 一次性编译的正则集合（避免每次对话重复编译）
struct Patterns {
    safe: Regex,
    structural: Regex,
    delete_all: Regex,
    delete_all_where_true: Regex,
    update_set: Regex,
    where_clause: Regex,
    update_where_true: Regex,
    dml: Regex,
    insert_select: Regex,
    update_from: Regex,
    delete_join: Regex,
    delete_prefix: Regex,
    update_prefix: Regex,
    insert_prefix: Regex,
    comment_strip: Regex,
    leading_pragma: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| Patterns {
        safe: Regex::new(r#"(?i)^(SELECT|PRAGMA|EXPLAIN|WITH)\s"#).unwrap(),
        structural: Regex::new(r#"(?i)^(DROP|ALTER|TRUNCATE|CREATE|REINDEX)\s"#).unwrap(),
        delete_all: Regex::new(r#"(?i)^DELETE\s+FROM\s+[\w"`\[\]]+\s*;?\s*$"#).unwrap(),
        delete_all_where_true: Regex::new(
            r#"(?i)^DELETE\s+FROM\s+[\w"`\[\]]+\s+WHERE\s+(1\s*=\s*1|TRUE|1)\s*;?\s*$"#,
        )
        .unwrap(),
        update_set: Regex::new(r#"(?i)^UPDATE\s+\S+\s+SET\s+"#).unwrap(),
        where_clause: Regex::new(r#"(?i)WHERE\s+"#).unwrap(),
        update_where_true: Regex::new(
            r#"(?i)^UPDATE\s+\S+\s+SET\s+.+WHERE\s+(1\s*=\s*1|TRUE|1)\s*;?\s*$"#,
        )
        .unwrap(),
        dml: Regex::new(r#"(?i)^(INSERT|UPDATE|DELETE)"#).unwrap(),
        insert_select: Regex::new(r#"(?i)INSERT\s+INTO\s+[\w"`\[\]]+\s+SELECT"#).unwrap(),
        update_from: Regex::new(r#"(?i)UPDATE\s+\S+\s+SET\s+.+FROM\s+"#).unwrap(),
        delete_join: Regex::new(r#"(?i)DELETE\s+(FROM\s+)?[\w"`\[\]]+\s+.*JOIN\s+"#).unwrap(),
        delete_prefix: Regex::new(r#"(?i)^DELETE"#).unwrap(),
        update_prefix: Regex::new(r#"(?i)^UPDATE"#).unwrap(),
        insert_prefix: Regex::new(r#"(?i)^INSERT"#).unwrap(),

        comment_strip: Regex::new(r#"(?s)--[^\n]*|/\*.*?\*/"#).unwrap(),
        leading_pragma: Regex::new(r#"(?i)^\s*(PRAGMA|EXPLAIN)"#).unwrap(),
    })
}

/// 去掉注释，避免 `-- DELETE FROM x` 这类注释干扰分类
fn effective(sql: &str) -> String {
    let p = patterns();
    p.comment_strip.replace_all(sql, " ").trim().to_string()
}

/// 判断 SQL 语句的安全级别
pub fn classify_sql_safety(sql: &str) -> SafetyLevel {
    let p = patterns();
    let s = effective(sql);
    if s.is_empty() {
        return SafetyLevel::Warning;
    }
    let upper = s.to_uppercase();

    if p.safe.is_match(&upper) {
        return SafetyLevel::Safe;
    }
    if p.structural.is_match(&upper) {
        return SafetyLevel::Dangerous;
    }
    // 无 WHERE 的 DELETE
    if p.delete_all.is_match(&upper) || p.delete_all_where_true.is_match(&upper) {
        return SafetyLevel::Dangerous;
    }
    // 无 WHERE 的 UPDATE
    if p.update_set.is_match(&upper) && !p.where_clause.is_match(&upper) {
        return SafetyLevel::Dangerous;
    }
    if p.update_where_true.is_match(&upper) {
        return SafetyLevel::Dangerous;
    }
    if p.dml.is_match(&upper) {
        return SafetyLevel::Warning;
    }
    SafetyLevel::Warning
}

/// 是否为批量操作
pub fn is_bulk_operation(sql: &str) -> bool {
    let p = patterns();
    let upper = effective(sql).to_uppercase();
    p.insert_select.is_match(&upper) || p.update_from.is_match(&upper) || p.delete_join.is_match(&upper)
}

/// 提取 SQL 中涉及的表名（按出现顺序去重）
pub fn extract_table_names(sql: &str) -> Vec<String> {
    let s = effective(sql);
    let mut out: Vec<String> = Vec::new();
    let mut push = |name: &str| {
        let name = name.trim_matches(|c| c == '"' || c == '`' || c == '[' || c == ']');
        if !name.is_empty() && !out.iter().any(|t| t.eq_ignore_ascii_case(name)) {
            out.push(name.to_string());
        }
    };

    let patterns_to_try: [&str; 5] = [
        r#"(?i)FROM\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_]\w*)"#,
        r#"(?i)\bJOIN\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_]\w*)"#,
        r#"(?i)INSERT\s+INTO\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_]\w*)"#,
        r#"(?i)^\s*UPDATE\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_]\w*)"#,
        r#"(?i)DELETE\s+FROM\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_]\w*)"#,
    ];
    for pat in patterns_to_try {
        if let Ok(re) = Regex::new(pat) {
            for cap in re.captures_iter(&s) {
                if let Some(m) = cap.get(1) {
                    push(m.as_str());
                }
            }
        }
    }
    out
}

/// 预估影响（DELETE/UPDATE 走 COUNT 预查）
pub async fn estimate_impact(
    db: &DbService,
    connection_id: &str,
    db_path: &str,
    sql: &str,
    warning_threshold: i64,
) -> ImpactEstimate {
    let s = effective(sql);
    let safety = classify_sql_safety(&s);
    let p = patterns();

    if safety == SafetyLevel::Safe {
        return ImpactEstimate {
            level: SafetyLevel::Safe,
            affected_rows: None,
            can_auto_execute: true,
        };
    }

    if p.delete_prefix.is_match(&s) || p.update_prefix.is_match(&s) {
        let count_sql = if p.delete_prefix.is_match(&s) {
            // DELETE FROM t WHERE c -> SELECT COUNT(*) AS count FROM t WHERE c
            p.delete_prefix.replace(&s, "SELECT COUNT(*) AS count").to_string()
        } else {
            // UPDATE t SET ... WHERE c -> SELECT COUNT(*) AS count FROM t WHERE c
            match Regex::new(r#"(?is)^UPDATE\s+(\S+)\s+SET\s+.+?\bWHERE\b"#) {
                Ok(re) => re
                    .replace(&s, "SELECT COUNT(*) AS count FROM $1 WHERE")
                    .to_string(),
                Err(_) => return ImpactEstimate { level: SafetyLevel::Dangerous, affected_rows: None, can_auto_execute: false },
            }
        };

        if !p.where_clause.is_match(&count_sql) && p.update_prefix.is_match(&s) {
            return ImpactEstimate {
                level: SafetyLevel::Dangerous,
                affected_rows: None,
                can_auto_execute: false,
            };
        }

        let r = db.query(connection_id, db_path, &count_sql).await;
        let affected = r
            .rows
            .first()
            .and_then(|row| {
                row.as_object()
                    .and_then(|o| o.get("count").or_else(|| o.values().next()))
                    .map(|v| match v {
                        serde_json::Value::Number(n) => n.as_i64().unwrap_or(0),
                        serde_json::Value::String(s) => s.parse().unwrap_or(0),
                        _ => 0,
                    })
            })
            .unwrap_or(0);

        if affected > warning_threshold {
            return ImpactEstimate {
                level: SafetyLevel::Dangerous,
                affected_rows: Some(affected),
                can_auto_execute: false,
            };
        }
        return ImpactEstimate {
            level: SafetyLevel::Warning,
            affected_rows: Some(affected),
            can_auto_execute: true,
        };
    }

    if p.insert_prefix.is_match(&s) {
        if is_bulk_operation(&s) {
            return ImpactEstimate {
                level: SafetyLevel::Dangerous,
                affected_rows: None,
                can_auto_execute: false,
            };
        }
        return ImpactEstimate {
            level: SafetyLevel::Warning,
            affected_rows: None,
            can_auto_execute: true,
        };
    }

    ImpactEstimate {
        level: SafetyLevel::Dangerous,
        affected_rows: None,
        can_auto_execute: false,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewData {
    pub columns: Vec<String>,
    pub rows: Vec<serde_json::Value>,
}

/// 生成危险操作的数据预览（前 N 行）
pub async fn generate_preview(
    db: &DbService,
    connection_id: &str,
    db_path: &str,
    sql: &str,
    limit: i64,
) -> Option<PreviewData> {
    let s = effective(sql);
    let p = patterns();
    let preview_sql = if p.delete_prefix.is_match(&s) {
        let s = p.delete_prefix.replace(&s, "SELECT *").to_string();
        format!("{} LIMIT {}", s.trim_end_matches(';').trim_end(), limit)
    } else if p.update_prefix.is_match(&s) {
        let table = Regex::new(r#"(?i)^UPDATE\s+(\S+)"#)
            .ok()
            .and_then(|re| re.captures(&s).map(|c| c[1].to_string()))?;
        let where_clause = Regex::new(r#"(?is)\bWHERE\b\s*(.+)$"#)
            .ok()
            .and_then(|re| re.captures(&s).map(|c| c[1].trim_end_matches(';').to_string()))?;
        format!("SELECT * FROM {table} WHERE {where_clause} LIMIT {limit}")
    } else {
        return None;
    };

    let r = db.query(connection_id, db_path, &preview_sql).await;
    if !r.success {
        return None;
    }
    Some(PreviewData {
        columns: r.columns,
        rows: r.rows,
    })
}

/// 给 `execute_query` 追加 LIMIT（PRAGMA / EXPLAIN 不动）
pub fn apply_row_limit(sql: &str, limit: i64) -> String {
    let p = patterns();
    if p.leading_pragma.is_match(sql) {
        return sql.trim().to_string();
    }
    let re = Regex::new(r#"(?i)\s+LIMIT\s+\d+\s*$"#).unwrap();
    let stripped = re.replace(sql.trim(), "").to_string();
    format!("{stripped} LIMIT {limit}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn select_is_safe() {
        assert_eq!(classify_sql_safety("SELECT * FROM t"), SafetyLevel::Safe);
        assert_eq!(classify_sql_safety("  with x as (select 1) select * from x"), SafetyLevel::Safe);
        assert_eq!(classify_sql_safety("PRAGMA table_info(t)"), SafetyLevel::Safe);
        assert_eq!(classify_sql_safety("EXPLAIN QUERY PLAN SELECT 1"), SafetyLevel::Safe);
    }

    #[test]
    fn structural_is_dangerous() {
        assert_eq!(classify_sql_safety("DROP TABLE t"), SafetyLevel::Dangerous);
        assert_eq!(classify_sql_safety("ALTER TABLE t ADD COLUMN a"), SafetyLevel::Dangerous);
        assert_eq!(classify_sql_safety("CREATE INDEX i ON t(a)"), SafetyLevel::Dangerous);
    }

    #[test]
    fn delete_without_where_is_dangerous() {
        assert_eq!(classify_sql_safety("DELETE FROM users"), SafetyLevel::Dangerous);
        assert_eq!(classify_sql_safety("delete from users;"), SafetyLevel::Dangerous);
        assert_eq!(classify_sql_safety("DELETE FROM users WHERE 1=1"), SafetyLevel::Dangerous);
    }

    #[test]
    fn update_without_where_is_dangerous() {
        assert_eq!(classify_sql_safety("UPDATE users SET name='a'"), SafetyLevel::Dangerous);
        assert_eq!(classify_sql_safety("UPDATE users SET name='a' WHERE TRUE"), SafetyLevel::Dangerous);
    }

    #[test]
    fn conditional_dml_is_warning() {
        assert_eq!(classify_sql_safety("DELETE FROM users WHERE id=1"), SafetyLevel::Warning);
        assert_eq!(classify_sql_safety("UPDATE users SET name='a' WHERE id=1"), SafetyLevel::Warning);
        assert_eq!(classify_sql_safety("INSERT INTO users(name) VALUES('a')"), SafetyLevel::Warning);
    }

    #[test]
    fn comments_do_not_fool_classifier() {
        // 注释里的 DROP 不应影响判定
        assert_eq!(
            classify_sql_safety("-- DROP TABLE x\nSELECT * FROM t"),
            SafetyLevel::Safe
        );
        assert_eq!(
            classify_sql_safety("/* DELETE FROM x */ SELECT * FROM t"),
            SafetyLevel::Safe
        );
    }

    #[test]
    fn bulk_detection() {
        assert!(is_bulk_operation("INSERT INTO b SELECT * FROM a"));
        assert!(is_bulk_operation("UPDATE t SET a=1 FROM s WHERE t.id=s.id"));
        assert!(!is_bulk_operation("INSERT INTO b(name) VALUES('x')"));
    }

    #[test]
    fn table_names() {
        let names = extract_table_names("SELECT * FROM users u JOIN orders o ON u.id=o.uid");
        assert_eq!(names, vec!["users".to_string(), "orders".to_string()]);
        assert_eq!(extract_table_names("UPDATE \"user table\" SET a=1"), vec!["user table".to_string()]);
    }

    #[test]
    fn row_limit_applied() {
        assert_eq!(apply_row_limit("SELECT * FROM t LIMIT 5", 100), "SELECT * FROM t LIMIT 100");
        assert_eq!(apply_row_limit("SELECT * FROM t", 100), "SELECT * FROM t LIMIT 100");
        assert_eq!(apply_row_limit("PRAGMA table_info(t)", 100), "PRAGMA table_info(t)");
    }
}

//! SQLite 服务（本地 rusqlite + 远程 ssh 分发）
//!
//! 对应 `electron/services/sqliteService.ts` + `localSqliteService.ts`。
//! 对外统一返回 Electron 版的 `{ success, columns, rows, message }` 形状。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Map, Value};
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::services::paging::{build_paged_sql, PagedResult};
use crate::services::ssh::SshService;
use crate::services::split_statements::split_statements;

/// 本地文件伪连接的固定 id，与前端约定一致
pub const LOCAL_CONNECTION_ID: &str = "local";

pub fn is_local(connection_id: &str) -> bool {
    connection_id == LOCAL_CONNECTION_ID
}

const SQLITE_MAGIC: &[u8] = b"SQLite format 3\0";

/// JS `Number.MAX_SAFE_INTEGER`（2^53 - 1）及其负数，超出后转字符串避免前端丢精度
const SAFE_INT_MAX: i64 = 9_007_199_254_740_991;
const SAFE_INT_MIN: i64 = -9_007_199_254_740_991;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub success: bool,
    pub columns: Vec<String>,
    pub rows: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affected_rows: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablesResult {
    pub success: bool,
    pub tables: Vec<String>,
    /// 视图名（`sqlite_master.type = 'view'`），用于左栏「视图」分组
    pub views: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub cid: i64,
    pub name: String,
    #[serde(rename = "type")]
    pub col_type: String,
    pub notnull: i64,
    pub dflt_value: Value,
    pub pk: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfoResult {
    pub success: bool,
    pub columns: Vec<ColumnInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexInfo {
    pub name: String,
    pub unique: i64,
    pub origin: String,
    pub partial: i64,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexesResult {
    pub success: bool,
    pub indexes: Vec<IndexInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

// ---------------------------------------------------------------------------
// 值归一化
// ---------------------------------------------------------------------------

/// 单个 SQLite 值 → JSON 值
///
/// - BLOB → `0x<hex>`（超过 32 字节截断并标注总长）
/// - i64 超出 JS 安全整数范围 → 字符串（避免前端精度丢失）
/// - REAL 的 NaN/Inf → 字符串
fn value_to_json(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => {
            // JS Number.MAX_SAFE_INTEGER = 2^53 - 1
            if !(SAFE_INT_MIN..=SAFE_INT_MAX).contains(&i) {
                Value::String(i.to_string())
            } else {
                Value::Number(i.into())
            }
        }
        ValueRef::Real(f) => {
            if f.is_finite() {
                serde_json::Number::from_f64(f)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            } else {
                Value::String(f.to_string())
            }
        }
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).to_string()),
        ValueRef::Blob(bytes) => {
            let take = bytes.len().min(32);
            let hex = bytes[..take]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            if bytes.len() > 32 {
                Value::String(format!("0x{hex}… ({} bytes)", bytes.len()))
            } else {
                Value::String(format!("0x{hex}"))
            }
        }
    }
}

/// 把远程结果的字段值做 BLOB 友好化处理
///
/// `sqlite3 -json` 对 BLOB 直接输出原始字节，非法 UTF-8 序列会被 JSON 解析变成
/// U+FFFD 替换字符。真正可打印的 BLOB（如 x'414243'）本身是合法文本，无法区分；
/// 因此这里只处理含 U+FFFD 的情况，转成 `0x<hex>` 便于前端识别。
fn normalize_remote_row(row: Value) -> Value {
    match row {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, normalize_remote_value(v)))
                .collect(),
        ),
        other => other,
    }
}

fn normalize_remote_value(v: Value) -> Value {
    match v {
        Value::String(s) if s.contains('\u{fffd}') => {
            // 无法从 JSON 文本还原原始字节，明确标记为不可显示，避免前端把替换字符当真实内容。
            Value::String(format!("[BLOB: 含不可显示字节, utf8 有效长度 {}]", s.chars().count()))
        }
        Value::String(s) => Value::String(s),
        Value::Array(items) => Value::Array(items.into_iter().map(normalize_remote_value).collect()),
        other => other,
    }
}

pub fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub fn quote_str(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

// ---------------------------------------------------------------------------
// 本地库句柄缓存
// ---------------------------------------------------------------------------

type ConnMap = HashMap<PathBuf, Arc<Mutex<Connection>>>;

pub struct DbService {
    pub ssh: Arc<SshService>,
    local: Mutex<ConnMap>,
}

impl DbService {
    pub fn new(ssh: Arc<SshService>) -> Self {
        Self {
            ssh,
            local: Mutex::new(HashMap::new()),
        }
    }

    fn validate_file(path: &Path) -> AppResult<()> {
        let meta = std::fs::metadata(path)
            .map_err(|_| AppError::msg(format!("文件不存在: {}", path.display())))?;
        if !meta.is_file() {
            return Err(AppError::msg(format!("不是文件: {}", path.display())));
        }
        if meta.len() == 0 {
            // 空文件是合法的新数据库
            return Ok(());
        }
        use std::io::Read;
        let mut f = std::fs::File::open(path)?;
        let mut header = [0u8; 16];
        let n = f.read(&mut header)?;
        if n < 16 || header != SQLITE_MAGIC {
            return Err(AppError::msg("不是有效的 SQLite 数据库文件"));
        }
        Ok(())
    }

    async fn open_local(&self, db_path: &str) -> AppResult<Arc<Mutex<Connection>>> {
        let path = std::path::absolute(PathBuf::from(db_path))
            .unwrap_or_else(|_| PathBuf::from(db_path));

        {
            let map = self.local.lock().await;
            if let Some(c) = map.get(&path) {
                return Ok(c.clone());
            }
        }

        Self::validate_file(&path)?;
        let p = path.clone();
        // rusqlite 是同步库，放到阻塞线程池打开
        let conn = tokio::task::spawn_blocking(move || -> AppResult<Connection> {
            let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
                | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let c = Connection::open_with_flags(&p, flags)?;
            // 避免外部进程短暂占用时立刻报 database is locked
            c.busy_timeout(std::time::Duration::from_millis(5000))?;
            Ok(c)
        })
        .await
        .map_err(|e| AppError::msg(format!("打开数据库任务失败: {e}")))??;

        let shared = Arc::new(Mutex::new(conn));
        self.local.lock().await.insert(path, shared.clone());
        Ok(shared)
    }

    pub async fn close_local(&self, db_path: &str) {
        let path = std::path::absolute(PathBuf::from(db_path))
            .unwrap_or_else(|_| PathBuf::from(db_path));
        let removed = self.local.lock().await.remove(&path);
        if let Some(c) = removed {
            // 等所有使用者释放后再 close
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(c) = Arc::try_unwrap(c) {
                    let _ = c.into_inner().close();
                }
            })
            .await;
        }
    }

    pub async fn close_all(&self) {
        let all: Vec<Arc<Mutex<Connection>>> = {
            let mut map = self.local.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        let _ = tokio::task::spawn_blocking(move || {
            for c in all {
                if let Ok(c) = Arc::try_unwrap(c) {
                    let _ = c.into_inner().close();
                }
            }
        })
        .await;
    }

    // -----------------------------------------------------------------------
    // 本地执行
    // -----------------------------------------------------------------------

    fn run_query(conn: &Connection, sql: &str) -> AppResult<QueryResult> {
        let statements = split_statements(sql);
        if statements.is_empty() {
            return Ok(QueryResult {
                success: true,
                columns: vec![],
                rows: vec![],
                message: None,
            });
        }

        let mut columns: Vec<String> = vec![];
        let mut rows: Vec<Value> = vec![];

        for statement in statements {
            let mut stmt = conn.prepare(&statement)?;
            let col_count = stmt.column_count();
            if col_count > 0 {
                let names: Vec<String> = stmt
                    .column_names()
                    .into_iter()
                    .map(|s| s.to_string())
                    .collect();
                let mut out = Vec::new();
                let mut q = stmt.query([])?;
                while let Some(row) = q.next()? {
                    let mut obj = Map::new();
                    for (i, name) in names.iter().enumerate() {
                        let v = row.get_ref(i)?;
                        obj.insert(name.clone(), value_to_json(v));
                    }
                    out.push(Value::Object(obj));
                }
                columns = names;
                rows = out;
            } else {
                stmt.execute([])?;
            }
        }

        Ok(QueryResult {
            success: true,
            columns,
            rows,
            message: None,
        })
    }

    fn run_execute(conn: &Connection, sql: &str) -> AppResult<ExecuteResult> {
        let statements = split_statements(sql);
        let mut affected = 0i64;
        for statement in statements {
            let mut stmt = conn.prepare(&statement)?;
            if stmt.column_count() > 0 {
                let mut q = stmt.query([])?;
                while q.next()?.is_some() {}
            } else {
                affected += stmt.execute([])? as i64;
            }
        }
        Ok(ExecuteResult {
            success: true,
            affected_rows: Some(affected),
            message: None,
        })
    }

    // -----------------------------------------------------------------------
    // 远程执行
    // -----------------------------------------------------------------------

    async fn remote_query(&self, connection_id: &str, db_path: &str, sql: &str) -> AppResult<QueryResult> {
        let (stdout, stderr, code) = self
            .ssh
            .exec_sqlite_json(connection_id, db_path, sql)
            .await?;

        if code != 0 {
            return Ok(QueryResult {
                success: false,
                columns: vec![],
                rows: vec![],
                message: Some(if stderr.trim().is_empty() {
                    "查询失败".into()
                } else {
                    stderr.trim().to_string()
                }),
            });
        }

        let text = stdout.trim();
        if text.is_empty() {
            return Ok(QueryResult {
                success: true,
                columns: vec![],
                rows: vec![],
                message: None,
            });
        }

        // sqlite3 -json 多语句输出可能有多段 JSON，逐段解析合并
        let rows: Vec<Value> = match parse_json_stream(text) {
            Ok(v) => v,
            Err(e) => {
                return Ok(QueryResult {
                    success: false,
                    columns: vec![],
                    rows: vec![],
                    message: Some(format!("解析查询结果失败: {e}")),
                })
            }
        };
        // sqlite3 -json 会把 BLOB 当文本输出，非法 UTF-8 字节被替换为 U+FFFD，
        // 这里把含替换字符的字段标记为不可显示。
        let rows: Vec<Value> = rows.into_iter().map(normalize_remote_row).collect();

        let columns = rows
            .first()
            .and_then(|r| r.as_object())
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();

        Ok(QueryResult {
            success: true,
            columns,
            rows,
            message: None,
        })
    }

    async fn remote_execute(&self, connection_id: &str, db_path: &str, sql: &str) -> AppResult<ExecuteResult> {
        // 每次 exec 都是新的 sqlite3 进程，任何“前后比较”都不可行。
        // 在同一进程内用 `SELECT changes()` 紧跟在最后一条写语句之后取值：
        // sqlite3 顺序执行 stdin 中的语句，changes() 反映最近一条 DML 的影响行数。
        let probe = format!(
            "{};\nSELECT changes() AS __affected;",
            sql.trim().trim_end_matches(';').trim_end_matches(char::is_whitespace),
        );
        let (stdout, stderr, code) = self
            .ssh
            .exec_sqlite_json(connection_id, db_path, &probe)
            .await?;

        if code != 0 {
            return Ok(ExecuteResult {
                success: false,
                affected_rows: None,
                message: Some(if stderr.trim().is_empty() {
                    "执行失败".into()
                } else {
                    stderr.trim().to_string()
                }),
            });
        }

        // 最后一段 JSON 是 __affected；其余是用户 SQL 自身的输出
        let mut affected_rows: Option<i64> = None;
        let mut user_parts: Vec<String> = Vec::new();
        let chunks = split_json_chunks(stdout.trim());
        let total = chunks.len();
        for (idx, chunk) in chunks.into_iter().enumerate() {
            let rows = match parse_json_stream(chunk) {
                Ok(r) => r,
                Err(e) => {
                    return Ok(ExecuteResult {
                        success: false,
                        affected_rows: None,
                        message: Some(format!("解析执行结果失败: {e}")),
                    })
                }
            };
            if idx == total - 1 && rows.len() == 1 {
                if let Some(n) = rows[0].get("__affected").and_then(|x| x.as_i64()) {
                    affected_rows = Some(n);
                    continue;
                }
            }
            user_parts.push(chunk.to_string());
        }

        Ok(ExecuteResult {
            success: true,
            affected_rows,
            message: if user_parts.is_empty() {
                None
            } else {
                Some(user_parts.join("\n"))
            },
        })
    }

    // -----------------------------------------------------------------------
    // 对外 API
    // -----------------------------------------------------------------------

    pub async fn query(&self, connection_id: &str, db_path: &str, sql: &str) -> QueryResult {
        if is_local(connection_id) {
            let conn = match self.open_local(db_path).await {
                Ok(c) => c,
                Err(e) => {
                    return QueryResult {
                        success: false,
                        columns: vec![],
                        rows: vec![],
                        message: Some(e.to_string()),
                    }
                }
            };
            let owned = sql.to_string();
            let res = tokio::task::spawn_blocking(move || {
                let guard = conn.blocking_lock();
                Self::run_query(&guard, &owned)
            })
            .await;
            return match res {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => QueryResult {
                    success: false,
                    columns: vec![],
                    rows: vec![],
                    message: Some(e.to_string()),
                },
                Err(e) => QueryResult {
                    success: false,
                    columns: vec![],
                    rows: vec![],
                    message: Some(format!("任务失败: {e}")),
                },
            };
        }

        match self.remote_query(connection_id, db_path, sql).await {
            Ok(r) => r,
            Err(e) => QueryResult {
                success: false,
                columns: vec![],
                rows: vec![],
                message: Some(e.to_string()),
            },
        }
    }

    pub async fn execute(&self, connection_id: &str, db_path: &str, sql: &str) -> ExecuteResult {
        if is_local(connection_id) {
            let conn = match self.open_local(db_path).await {
                Ok(c) => c,
                Err(e) => {
                    return ExecuteResult {
                        success: false,
                        affected_rows: None,
                        message: Some(e.to_string()),
                    }
                }
            };
            let owned = sql.to_string();
            let res = tokio::task::spawn_blocking(move || {
                let guard = conn.blocking_lock();
                Self::run_execute(&guard, &owned)
            })
            .await;
            return match res {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => ExecuteResult {
                    success: false,
                    affected_rows: None,
                    message: Some(e.to_string()),
                },
                Err(e) => ExecuteResult {
                    success: false,
                    affected_rows: None,
                    message: Some(format!("任务失败: {e}")),
                },
            };
        }

        match self.remote_execute(connection_id, db_path, sql).await {
            Ok(r) => r,
            Err(e) => ExecuteResult {
                success: false,
                affected_rows: None,
                message: Some(e.to_string()),
            },
        }
    }

    pub async fn get_tables(&self, connection_id: &str, db_path: &str) -> TablesResult {
        // 一次查出表与视图，按 sqlite_master.type 归类
        let sql = "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name";
        let r = self.query(connection_id, db_path, sql).await;
        if !r.success {
            return TablesResult {
                success: false,
                tables: vec![],
                views: vec![],
                message: r.message,
            };
        }
        let mut tables = Vec::new();
        let mut views = Vec::new();
        for row in r.rows.iter() {
            let Some(name) = row.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()) else {
                continue;
            };
            match row.get("type").and_then(|v| v.as_str()) {
                Some("view") => views.push(name),
                _ => tables.push(name),
            }
        }
        TablesResult {
            success: true,
            tables,
            views,
            message: None,
        }
    }

    pub async fn get_table_info(
        &self,
        connection_id: &str,
        db_path: &str,
        table_name: &str,
    ) -> TableInfoResult {
        let sql = format!("PRAGMA table_info({})", quote_ident(table_name));
        let r = self.query(connection_id, db_path, &sql).await;
        if !r.success {
            return TableInfoResult {
                success: false,
                columns: vec![],
                message: r.message,
            };
        }
        let columns = r
            .rows
            .iter()
            .map(|row| ColumnInfo {
                cid: row.get("cid").and_then(|v| v.as_i64()).unwrap_or(0),
                name: row
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                col_type: row
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                notnull: row.get("notnull").and_then(|v| v.as_i64()).unwrap_or(0),
                dflt_value: row.get("dflt_value").cloned().unwrap_or(Value::Null),
                pk: row.get("pk").and_then(|v| v.as_i64()).unwrap_or(0),
            })
            .collect();
        TableInfoResult {
            success: true,
            columns,
            message: None,
        }
    }

    pub async fn get_indexes(
        &self,
        connection_id: &str,
        db_path: &str,
        table_name: &str,
    ) -> IndexesResult {
        let sql = format!("PRAGMA index_list({})", quote_ident(table_name));
        let list = self.query(connection_id, db_path, &sql).await;
        if !list.success {
            return IndexesResult {
                success: false,
                indexes: vec![],
                message: list.message,
            };
        }

        let mut indexes = Vec::with_capacity(list.rows.len());
        for row in &list.rows {
            let name = row
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let info_sql = format!("PRAGMA index_info({})", quote_ident(&name));
            let info = self.query(connection_id, db_path, &info_sql).await;
            let columns = if info.success {
                info.rows
                    .iter()
                    .filter_map(|r| {
                        r.get("name")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                    })
                    .collect()
            } else {
                vec![]
            };
            indexes.push(IndexInfo {
                name,
                unique: row.get("unique").and_then(|v| v.as_i64()).unwrap_or(0),
                origin: row
                    .get("origin")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                partial: row.get("partial").and_then(|v| v.as_i64()).unwrap_or(0),
                columns,
            });
        }

        IndexesResult {
            success: true,
            indexes,
            message: None,
        }
    }

    pub async fn get_table_ddl(
        &self,
        connection_id: &str,
        db_path: &str,
        table_name: &str,
    ) -> String {
        let sql = format!(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name={}",
            quote_str(table_name)
        );
        let r = self.query(connection_id, db_path, &sql).await;
        if r.success {
            if let Some(first) = r.rows.first() {
                if let Some(s) = first.get("sql").and_then(|v| v.as_str()) {
                    return s.to_string();
                }
            }
        }
        String::new()
    }

    // -----------------------------------------------------------------------
    // 分页查询
    // -----------------------------------------------------------------------

    pub async fn query_page(
        &self,
        connection_id: &str,
        db_path: &str,
        sql: &str,
        page: i64,
        page_size: i64,
    ) -> PagedResult {
        let page = page.max(1);
        let page_size = page_size.clamp(1, 1000);
        let (paged, count_sql, page_sql) =
            build_paged_sql(sql, page as u32, page_size as u32);

        if !paged {
            let r = self.query(connection_id, db_path, sql).await;
            let len = r.rows.len() as i64;
            return PagedResult {
                success: r.success,
                columns: r.columns,
                rows: r.rows,
                message: r.message,
                paged: false,
                total: len,
                page: 1,
                page_size,
            };
        }

        let count_sql = count_sql.unwrap_or_default();
        let page_sql = page_sql.unwrap_or_default();

        let count_res = self.query(connection_id, db_path, &count_sql).await;
        if !count_res.success {
            return PagedResult {
                success: false,
                columns: vec![],
                rows: vec![],
                message: count_res.message,
                paged: true,
                total: 0,
                page,
                page_size,
            };
        }
        let total = count_res
            .rows
            .first()
            .and_then(|r| r.get("__cnt"))
            .and_then(|v| {
                v.as_i64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                    .or_else(|| v.as_f64().map(|f| f as i64))
            })
            .unwrap_or(0);

        let page_res = self.query(connection_id, db_path, &page_sql).await;
        PagedResult {
            success: page_res.success,
            columns: page_res.columns,
            rows: page_res.rows,
            message: page_res.message,
            paged: true,
            total,
            page,
            page_size,
        }
    }
}

/// 解析 `sqlite3 -json` 的输出：可能是单个数组，也可能是多段数组拼接
fn parse_json_stream(text: &str) -> Result<Vec<Value>, String> {
    let t = text.trim();
    if t.is_empty() {
        return Ok(vec![]);
    }
    // 先尝试整体解析
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        return Ok(match v {
            Value::Array(a) => a,
            other => vec![other],
        });
    }

    // 多段数组：用流式反序列化逐个读取
    use serde::Deserialize;
    let mut de = serde_json::Deserializer::from_str(t);
    let mut all: Vec<Value> = vec![];
    loop {
        match Value::deserialize(&mut de) {
            Ok(Value::Array(a)) => all.extend(a),
            Ok(Value::Null) => {}
            Ok(other) => all.push(other),
            Err(e) => {
                if e.is_eof() {
                    break;
                }
                return Err(e.to_string());
            }
        }
    }
    Ok(all)
}

/// 把多段 JSON 输出切成若干原始片段（保持顺序），用于区分 `sqlite3 -json` 每一段的来源
///
/// sqlite3 每段结果形如 `[...]`，逐行输出；这里按顶层 `[` … `]` 配对切分，
/// 遇到非 JSON 行（例如错误提示）即停止。
fn split_json_chunks(text: &str) -> Vec<&str> {
    let t = text.trim();
    if t.is_empty() {
        return vec![];
    }
    let bytes = t.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        // 跳过空白
        while i < bytes.len() && (bytes[i] as char).is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'[' {
            break;
        }
        let start = i;
        let mut depth = 0i32;
        let mut in_str = false;
        let mut esc = false;
        while i < bytes.len() {
            let c = bytes[i];
            if in_str {
                if esc {
                    esc = false;
                } else if c == b'\\' {
                    esc = true;
                } else if c == b'"' {
                    in_str = false;
                }
            } else if c == b'"' {
                in_str = true;
            } else if c == b'[' {
                depth += 1;
            } else if c == b']' {
                depth -= 1;
                if depth == 0 {
                    i += 1;
                    break;
                }
            }
            i += 1;
        }
        if depth != 0 {
            break;
        }
        out.push(t[start..i].trim());
    }
    if out.is_empty() {
        vec![t]
    } else {
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blob_short() {
        let b = rusqlite::types::Value::Blob(vec![0x01, 0xab]);
        match b {
            rusqlite::types::Value::Blob(v) => {
                let j = value_to_json(ValueRef::Blob(&v));
                assert_eq!(j, Value::String("0x01ab".into()));
            }
            _ => unreachable!(),
        }
    }

    #[test]
    fn blob_long() {
        let v = vec![0u8; 40];
        let j = value_to_json(ValueRef::Blob(&v));
        assert!(j.as_str().unwrap().ends_with("(40 bytes)"));
    }

    #[test]
    fn big_integer_as_string() {
        let j = value_to_json(ValueRef::Integer(i64::MAX));
        assert!(j.is_string());
    }

    #[test]
    fn normal_integer() {
        let j = value_to_json(ValueRef::Integer(42));
        assert_eq!(j, Value::Number(42.into()));
    }

    #[test]
    fn json_stream_multi() {
        let text = "[{\"a\":1}]\n[{\"a\":2}]";
        let v = parse_json_stream(text).unwrap();
        assert_eq!(v.len(), 2);
    }

    #[test]
    fn chunks_split_multi() {
        let text = "[{\"id\":1}]\n[{\"__affected\":2}]";
        let chunks = split_json_chunks(text);
        assert_eq!(chunks, vec!["[{\"id\":1}]", "[{\"__affected\":2}]"]);
    }

    #[test]
    fn chunks_ignore_trailing_garbage() {
        let text = "[{\"__affected\":3}]\nError: near \"x\": syntax error";
        let chunks = split_json_chunks(text);
        assert_eq!(chunks, vec!["[{\"__affected\":3}]"]);
    }

    #[test]
    fn chunks_handle_brackets_in_strings() {
        let text = "[{\"a\":\"x]y\"}]\n[{\"__affected\":0}]";
        let chunks = split_json_chunks(text);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[1], "[{\"__affected\":0}]");
    }

    #[test]
    fn chunks_empty() {
        assert!(split_json_chunks("   ").is_empty());
    }

    #[test]
    fn json_stream_single() {
        let v = parse_json_stream("[{\"a\":1},{\"a\":2}]").unwrap();
        assert_eq!(v.len(), 2);
    }

    #[test]
    fn json_stream_empty() {
        assert!(parse_json_stream("  ").unwrap().is_empty());
    }

    #[test]
    fn quote_helpers() {
        assert_eq!(quote_ident("a\"b"), "\"a\"\"b\"");
        assert_eq!(quote_str("it's"), "'it''s'");
    }
}
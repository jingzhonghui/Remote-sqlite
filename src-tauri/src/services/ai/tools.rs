//! Agent 工具实现
//!
//! 对应 `electron/ai/tools/sql-tools.ts` 的 6 个工具。
//! 每个工具接收 JSON 参数，返回即将作为 `role=tool` 消息回传给模型的 JSON。

use serde_json::{json, Value};

use super::safety::{
    classify_sql_safety, estimate_impact, extract_table_names, generate_preview, is_bulk_operation,
    SafetyLevel,
};
use super::types::{DatabaseContext, DangerousOperation, OperationImpact};
use crate::services::sqlite::DbService;

/// 工具上下文（一次对话一份）
pub struct ToolCtx<'a> {
    pub db: &'a DbService,
    pub context: DatabaseContext,
    pub warning_threshold: i64,
}

/// 工具执行结果
pub enum ToolOutcome {
    /// 正常返回，写入 tool 消息
    Done(Value),
    /// 需要用户确认（会暂停 Agent，等待 `ai_confirm`）
    NeedsConfirm(DangerousOperation),
    /// 顺带要把事件抛给前端
    WithEvents(Value, Vec<super::types::StreamEvent>),
}

/// OpenAI function 工具定义（tool schema）
pub fn tool_schemas() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "get_database_schema",
                "description": "获取当前数据库的完整结构信息，包括所有表、列、索引。当需要查询数据但不确定表结构时，优先调用此工具。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "includeSampleData": {
                            "type": "boolean",
                            "description": "是否包含样本数据（前3行），默认 false"
                        }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_table_info",
                "description": "获取指定表的详细信息，包括列定义、索引、统计信息。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "tableName": { "type": "string", "description": "表名" },
                        "includeStatistics": {
                            "type": "boolean",
                            "description": "是否包含统计信息（行数），默认 false"
                        }
                    },
                    "required": ["tableName"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "execute_query",
                "description": "执行 SELECT/PRAGMA/EXPLAIN 只读查询并返回结果，最多返回 1000 行。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "sql": { "type": "string", "description": "SQL 查询语句" },
                        "limit": {
                            "type": "integer",
                            "description": "最大返回行数，默认 100，最大 1000"
                        }
                    },
                    "required": ["sql"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "execute_dml",
                "description": "执行 INSERT/UPDATE/DELETE 数据修改操作。危险操作（DROP/无 WHERE 的删除等）会被拒绝；影响行数较多时会请求用户确认。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "sql": { "type": "string", "description": "DML 语句（INSERT/UPDATE/DELETE）" },
                        "requireConfirmation": {
                            "type": "boolean",
                            "description": "是否要求确认（覆盖默认配置），默认 false"
                        }
                    },
                    "required": ["sql"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "analyze_data",
                "description": "对查询结果进行统计分析：trend（趋势）、distribution（分布）、correlation（关联）、anomaly（异常）。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "要分析的查询 SQL（必须是 SELECT）" },
                        "analysisType": {
                            "type": "string",
                            "enum": ["trend", "distribution", "correlation", "anomaly"],
                            "description": "分析类型"
                        },
                        "dimensions": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "分析维度字段"
                        },
                        "timeField": { "type": "string", "description": "时间字段名（trend）" },
                        "valueField": { "type": "string", "description": "数值字段名" }
                    },
                    "required": ["query", "analysisType"]
                }
            }
        }
    ])
}

/// 工具名 → 中文标题（用于 UI 展示）
pub fn tool_title(name: &str) -> &'static str {
    match name {
        "get_database_schema" => "获取数据库结构",
        "get_table_info" => "获取表信息",
        "execute_query" => "执行查询",
        "execute_dml" => "执行数据修改",
        "analyze_data" => "数据分析",
        _ => "未知工具",
    }
}

impl<'a> ToolCtx<'a> {
    /// 执行一个工具
    pub async fn run(&self, name: &str, args: &Value) -> ToolOutcome {
        match name {
            "get_database_schema" => self.get_database_schema(args).await,
            "get_table_info" => self.get_table_info(args).await,
            "execute_query" => self.execute_query(args).await,
            "execute_dml" => self.execute_dml(args).await,
            "analyze_data" => self.analyze_data(args).await,
            other => ToolOutcome::Done(json!({ "error": format!("未知工具: {other}") })),
        }
    }

    async fn get_database_schema(&self, args: &Value) -> ToolOutcome {
        let include_sample = args
            .get("includeSampleData")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let c = &self.context;
        let tables = self.db.get_tables(&c.connection_id, &c.db_path).await;
        if !tables.success {
            return ToolOutcome::Done(json!({ "error": tables.message.unwrap_or_else(|| "获取表列表失败".into()) }));
        }

        let mut out = Vec::new();
        for name in tables.tables {
            let info = self.db.get_table_info(&c.connection_id, &c.db_path, &name).await;
            if !info.success {
                continue;
            }
            let idx = self.db.get_indexes(&c.connection_id, &c.db_path, &name).await;
            let mut entry = json!({
                "name": name,
                "columns": info.columns.iter().map(|col| json!({
                    "name": col.name,
                    "type": col.col_type,
                    "notNull": col.notnull == 1,
                    "defaultValue": col.dflt_value,
                    "isPrimaryKey": col.pk == 1,
                })).collect::<Vec<_>>(),
                "indexes": idx.indexes,
            });
            if include_sample {
                let q = format!("SELECT * FROM {} LIMIT 3", crate::services::sqlite::quote_ident(&name));
                let r = self.db.query(&c.connection_id, &c.db_path, &q).await;
                entry["sampleData"] = if r.success { Value::Array(r.rows) } else { json!([]) };
            }
            out.push(entry);
        }

        let count = out.len();
        let result = json!({
            "success": true,
            "schema": { "tables": out, "tableCount": count }
        });
        ToolOutcome::WithEvents(
            result.clone(),
            vec![super::types::StreamEvent::SqlResult { result: result.clone() }],
        )
    }

    async fn get_table_info(&self, args: &Value) -> ToolOutcome {
        let Some(table) = args.get("tableName").and_then(|v| v.as_str()) else {
            return ToolOutcome::Done(json!({ "error": "缺少参数 tableName" }));
        };
        let include_stats = args
            .get("includeStatistics")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let c = &self.context;
        let info = self.db.get_table_info(&c.connection_id, &c.db_path, table).await;
        if !info.success {
            return ToolOutcome::Done(json!({
                "error": format!("获取表 \"{table}\" 信息失败: {}", info.message.unwrap_or_default())
            }));
        }
        let idx = self.db.get_indexes(&c.connection_id, &c.db_path, table).await;
        let mut result = json!({
            "name": table,
            "columns": info.columns.iter().map(|col| json!({
                "name": col.name,
                "type": col.col_type,
                "notNull": col.notnull == 1,
                "defaultValue": col.dflt_value,
                "isPrimaryKey": col.pk == 1,
            })).collect::<Vec<_>>(),
            "indexes": idx.indexes,
        });
        if include_stats {
            let q = format!(
                "SELECT COUNT(*) AS count FROM {}",
                crate::services::sqlite::quote_ident(table)
            );
            let r = self.db.query(&c.connection_id, &c.db_path, &q).await;
            if r.success {
                result["rowCount"] = r
                    .rows
                    .first()
                    .and_then(|row| row.get("count").cloned())
                    .unwrap_or(json!(0));
            }
        }
        ToolOutcome::Done(json!({ "success": true, "table": result }))
    }

    async fn execute_query(&self, args: &Value) -> ToolOutcome {
        let Some(sql) = args.get("sql").and_then(|v| v.as_str()) else {
            return ToolOutcome::Done(json!({ "error": "缺少参数 sql" }));
        };
        let limit = args
            .get("limit")
            .and_then(|v| v.as_i64())
            .unwrap_or(100)
            .clamp(1, 1000);

        let safety = classify_sql_safety(sql);
        if safety != SafetyLevel::Safe {
            return ToolOutcome::Done(json!({
                "error": format!(
                    "此 SQL 被分类为 {} 级别，不能使用 execute_query 工具。请使用 execute_dml 工具。",
                    safety.label()
                )
            }));
        }

        // 只允许单条查询，防止 `SELECT 1; DROP TABLE x` 之类的绕过
        let stmts = crate::services::split_statements::split_statements(sql);
        if stmts.len() > 1 {
            return ToolOutcome::Done(json!({ "error": "execute_query 只接受单条 SQL 语句" }));
        }

        let final_sql = super::safety::apply_row_limit(sql, limit);
        let c = &self.context;
        let r = self.db.query(&c.connection_id, &c.db_path, &final_sql).await;
        if !r.success {
            return ToolOutcome::Done(json!({ "error": r.message.unwrap_or_else(|| "查询失败".into()) }));
        }
        let row_count = r.rows.len();
        let result = json!({
            "success": true,
            "columns": r.columns,
            "rows": r.rows,
            "rowCount": row_count,
            "truncated": row_count as i64 >= limit,
        });
        ToolOutcome::WithEvents(
            result.clone(),
            vec![super::types::StreamEvent::SqlResult { result: result.clone() }],
        )
    }

    async fn execute_dml(&self, args: &Value) -> ToolOutcome {
        let Some(sql) = args.get("sql").and_then(|v| v.as_str()) else {
            return ToolOutcome::Done(json!({ "error": "缺少参数 sql" }));
        };
        let require_confirmation = args
            .get("requireConfirmation")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let safety = classify_sql_safety(sql);
        if safety == SafetyLevel::Safe {
            return ToolOutcome::Done(json!({ "error": "此 SQL 是只读查询，请使用 execute_query 工具" }));
        }

        let stmts = crate::services::split_statements::split_statements(sql);
        if stmts.len() > 1 {
            return ToolOutcome::Done(json!({ "error": "execute_dml 只接受单条 SQL 语句" }));
        }

        let c = &self.context;

        if safety == SafetyLevel::Dangerous {
            // 结构性变更 / 批量写：直接要求确认，不自动执行
            let destructive = is_bulk_operation(sql) || {
                let s = sql.trim_start().to_uppercase();
                s.starts_with("DROP") || s.starts_with("TRUNCATE")
            };
            return ToolOutcome::NeedsConfirm(DangerousOperation {
                title: "危险操作".into(),
                operation: sql.trim().to_string(),
                level: "dangerous".into(),
                impact: OperationImpact {
                    affected_rows: 0,
                    affected_tables: extract_table_names(sql),
                    is_destructive: destructive,
                },
                preview: None,
            });
        }

        let impact = estimate_impact(
            self.db,
            &c.connection_id,
            &c.db_path,
            sql,
            self.warning_threshold,
        )
        .await;

        let need_confirm = require_confirmation
            || impact.level == SafetyLevel::Dangerous
            || !impact.can_auto_execute;

        if need_confirm {
            let preview = generate_preview(self.db, &c.connection_id, &c.db_path, sql, 5).await;
            return ToolOutcome::NeedsConfirm(DangerousOperation {
                title: if impact.level == SafetyLevel::Dangerous {
                    "高风险修改".into()
                } else {
                    "数据修改".into()
                },
                operation: sql.trim().to_string(),
                level: if impact.level == SafetyLevel::Dangerous {
                    "dangerous".into()
                } else {
                    "warning".into()
                },
                impact: OperationImpact {
                    affected_rows: impact.affected_rows.unwrap_or(0),
                    affected_tables: extract_table_names(sql),
                    is_destructive: sql.trim_start().to_uppercase().starts_with("DELETE"),
                },
                preview: preview.map(|p| serde_json::to_value(p).unwrap_or(Value::Null)),
            });
        }

        let r = self.db.execute(&c.connection_id, &c.db_path, sql).await;
        if !r.success {
            return ToolOutcome::Done(json!({ "error": r.message.unwrap_or_else(|| "执行失败".into()) }));
        }
        ToolOutcome::Done(json!({
            "success": true,
            "affectedRows": r.affected_rows,
            "message": format!("执行成功，影响 {} 行", r.affected_rows.unwrap_or(0)),
        }))
    }

    async fn analyze_data(&self, args: &Value) -> ToolOutcome {
        let Some(query) = args.get("query").and_then(|v| v.as_str()) else {
            return ToolOutcome::Done(json!({ "error": "缺少参数 query" }));
        };
        if !query.trim_start().to_uppercase().starts_with("SELECT") {
            return ToolOutcome::Done(json!({ "error": "分析查询必须是 SELECT 语句" }));
        }
        if classify_sql_safety(query) != SafetyLevel::Safe {
            return ToolOutcome::Done(json!({ "error": "分析查询只能是只读语句" }));
        }
        let kind = args
            .get("analysisType")
            .and_then(|v| v.as_str())
            .unwrap_or("distribution");
        let c = &self.context;
        let r = self.db.query(&c.connection_id, &c.db_path, query).await;
        if !r.success {
            return ToolOutcome::Done(json!({ "error": r.message.unwrap_or_else(|| "数据查询失败".into()) }));
        }
        if r.rows.is_empty() {
            return ToolOutcome::Done(json!({ "error": "没有数据可供分析" }));
        }

        let time_field = args.get("timeField").and_then(|v| v.as_str());
        let value_field = args.get("valueField").and_then(|v| v.as_str());
        let dimensions: Vec<String> = args
            .get("dimensions")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();

        let analysis = super::analytics::run(
            kind,
            &r.columns,
            &r.rows,
            time_field,
            value_field,
            &dimensions,
        );
        match analysis {
            Ok(data) => ToolOutcome::WithEvents(
                json!({ "success": true, "analysis": data.clone() }),
                vec![super::types::StreamEvent::Analysis { data }],
            ),
            Err(e) => ToolOutcome::Done(json!({ "error": e })),
        }
    }
}
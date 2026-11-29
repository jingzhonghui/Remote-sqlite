//! 数据分析（趋势 / 分布 / 关联 / 异常）
//!
//! 对应 `electron/ai/tools/sql-tools.ts` 尾部的 4 个 `analyzeXxx` 函数。
//! 数值与字符串格式化尽量与 JS 版保持一致（如 `toFixed(2)`）。

use serde_json::{json, Map, Value};

fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.trim().parse().unwrap_or(0.0),
        Value::Bool(b) => u8::from(*b) as f64,
        _ => 0.0,
    }
}

fn is_numberish(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Number(_)) => true,
        Some(Value::String(s)) => s.trim().parse::<f64>().is_ok(),
        _ => false,
    }
}

fn fixed2(x: f64) -> String {
    format!("{x:.2}")
}

/// 主入口
pub fn run(
    kind: &str,
    columns: &[String],
    rows: &[Value],
    time_field: Option<&str>,
    value_field: Option<&str>,
    dimensions: &[String],
) -> Result<Value, String> {
    match kind {
        "trend" => {
            let t = time_field.ok_or("趋势分析需要指定 timeField 和 valueField")?;
            let v = value_field.ok_or("趋势分析需要指定 timeField 和 valueField")?;
            Ok(trend(rows, t, v))
        }
        "distribution" => {
            let field = dimensions
                .first()
                .cloned()
                .or_else(|| columns.first().cloned())
                .ok_or("无法确定分布字段")?;
            Ok(distribution(rows, &field))
        }
        "correlation" => {
            let cols: Vec<String> = if dimensions.len() >= 2 {
                dimensions.to_vec()
            } else {
                columns.to_vec()
            };
            Ok(correlation(rows, &cols))
        }
        "anomaly" => {
            let field = match value_field {
                Some(f) => f.to_string(),
                None => columns
                    .iter()
                    .find(|c| is_numberish(rows.first().and_then(|r| r.get(c.as_str()))))
                    .cloned()
                    .ok_or("未能找到数值列进行异常检测")?,
            };
            Ok(anomaly(rows, &field))
        }
        other => Err(format!("不支持的分析类型: {other}")),
    }
}

fn trend(rows: &[Value], time_field: &str, value_field: &str) -> Value {
    let mut sorted: Vec<&Value> = rows.iter().collect();
    sorted.sort_by(|a, b| {
        let ta = a.get(time_field).map(|v| v.to_string()).unwrap_or_default();
        let tb = b.get(time_field).map(|v| v.to_string()).unwrap_or_default();
        ta.cmp(&tb)
    });
    let values: Vec<f64> = sorted.iter().map(|r| num(&r[value_field])).collect();
    if values.is_empty() {
        return json!({ "type": "trend", "message": "没有可用数据点" });
    }
    let n = values.len();
    let total: f64 = values.iter().sum();
    let avg = total / n as f64;
    let min = values.iter().cloned().fold(f64::INFINITY, f64::min);
    let max = values.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let first = values[0];
    let last = values[n - 1];
    let growth = if first != 0.0 {
        (last - first) / first * 100.0
    } else {
        0.0
    };
    let mid = n / 2;
    let fh: f64 = values[..mid].iter().sum::<f64>() / mid.max(1) as f64;
    let sh: f64 = if n > mid {
        values[mid..].iter().sum::<f64>() / (n - mid) as f64
    } else {
        fh
    };
    let dir = if sh > fh {
        "up"
    } else if sh < fh {
        "down"
    } else {
        "stable"
    };
    let dir_cn = match dir {
        "up" => "上升",
        "down" => "下降",
        _ => "平稳",
    };
    json!({
        "type": "trend",
        "timeField": time_field,
        "valueField": value_field,
        "total": total,
        "average": fixed2(avg),
        "min": min,
        "max": max,
        "growthRate": format!("{}%", fixed2(growth)),
        "trendDirection": dir,
        "dataPoints": n,
        "summary": format!("总体趋势{dir_cn}，总增长 {}%", fixed2(growth)),
        "series": sorted.iter().map(|r| json!({
            "x": r.get(time_field).cloned().unwrap_or(Value::Null),
            "y": r.get(value_field).cloned().unwrap_or(Value::Null),
        })).collect::<Vec<_>>(),
    })
}

fn distribution(rows: &[Value], field: &str) -> Value {
    let mut counts: Map<String, Value> = Map::new();
    for r in rows {
        let key = match r.get(field) {
            None | Some(Value::Null) => "NULL".to_string(),
            Some(Value::String(s)) => s.clone(),
            Some(v) => v.to_string(),
        };
        let e = counts.entry(key).or_insert(json!(0));
        *e = json!(e.as_i64().unwrap_or(0) + 1);
    }
    let total = rows.len();
    let mut entries: Vec<(String, i64)> = counts
        .into_iter()
        .map(|(k, v)| (k, v.as_i64().unwrap_or(0)))
        .collect();
    entries.sort_by_key(|e| std::cmp::Reverse(e.1));
    let top: Vec<Value> = entries
        .iter()
        .take(10)
        .map(|(v, c)| {
            json!({
                "value": v,
                "count": c,
                "percentage": format!("{}%", fixed2(*c as f64 / total as f64 * 100.0)),
            })
        })
        .collect();
    let summary = match entries.first() {
        Some((v, c)) => format!(
            "共 {} 个不同值，最常见的是 \"{v}\" ({}%)",
            entries.len(),
            fixed2(*c as f64 / total as f64 * 100.0)
        ),
        None => "没有数据".to_string(),
    };
    json!({
        "type": "distribution",
        "field": field,
        "total": total,
        "uniqueValues": entries.len(),
        "topValues": top,
        "summary": summary,
    })
}

fn pearson(x: &[f64], y: &[f64]) -> f64 {
    let n = x.len() as f64;
    if n == 0.0 {
        return 0.0;
    }
    let sx: f64 = x.iter().sum();
    let sy: f64 = y.iter().sum();
    let sxy: f64 = x.iter().zip(y).map(|(a, b)| a * b).sum();
    let sx2: f64 = x.iter().map(|a| a * a).sum();
    let sy2: f64 = y.iter().map(|b| b * b).sum();
    let num = n * sxy - sx * sy;
    let den = ((n * sx2 - sx * sx) * (n * sy2 - sy * sy)).sqrt();
    if den == 0.0 {
        0.0
    } else {
        num / den
    }
}

fn correlation(rows: &[Value], columns: &[String]) -> Value {
    let numeric: Vec<String> = columns
        .iter()
        .filter(|c| is_numberish(rows.first().and_then(|r| r.get(c.as_str()))))
        .cloned()
        .collect();
    if numeric.len() < 2 {
        return json!({
            "type": "correlation",
            "message": "数据中没有足够的数值列进行关联分析",
        });
    }
    let mut pairs: Vec<(String, String, f64)> = Vec::new();
    for i in 0..numeric.len() {
        for j in (i + 1)..numeric.len() {
            let x: Vec<f64> = rows.iter().map(|r| num(&r[numeric[i].as_str()])).collect();
            let y: Vec<f64> = rows.iter().map(|r| num(&r[numeric[j].as_str()])).collect();
            pairs.push((numeric[i].clone(), numeric[j].clone(), pearson(&x, &y)));
        }
    }
    pairs.sort_by(|a, b| b.2.abs().partial_cmp(&a.2.abs()).unwrap_or(std::cmp::Ordering::Equal));
    let top: Vec<Value> = pairs
        .iter()
        .take(5)
        .map(|(a, b, c)| {
            let strength = if c.abs() > 0.7 {
                "strong"
            } else if c.abs() > 0.3 {
                "moderate"
            } else {
                "weak"
            };
            json!({
                "field1": a,
                "field2": b,
                "correlation": format!("{c:.3}"),
                "strength": strength,
            })
        })
        .collect();
    let summary = match pairs.first() {
        Some((a, b, c)) => format!("\"{a}\" 和 \"{b}\" 相关性最强 ({c:.3})"),
        None => "未找到明显的字段关联".to_string(),
    };
    json!({
        "type": "correlation",
        "numericColumns": numeric,
        "correlations": top,
        "summary": summary,
    })
}

fn anomaly(rows: &[Value], field: &str) -> Value {
    let values: Vec<f64> = rows.iter().map(|r| num(&r[field])).collect();
    let n = values.len() as f64;
    let mean = values.iter().sum::<f64>() / n.max(1.0);
    let variance = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n.max(1.0);
    let sd = variance.sqrt();

    let mut found: Vec<Value> = Vec::new();
    if sd > 0.0 {
        for (i, r) in rows.iter().enumerate() {
            let z = ((values[i] - mean) / sd).abs();
            if z > 3.0 {
                let mut obj = r.clone();
                if let Value::Object(o) = &mut obj {
                    o.insert("_anomalyScore".into(), json!(format!("{z:.2}")));
                }
                found.push(obj);
            }
        }
    }
    let rate = found.len() as f64 / n.max(1.0) * 100.0;
    json!({
        "type": "anomaly",
        "field": field,
        "total": rows.len(),
        "anomalyCount": found.len(),
        "anomalyRate": format!("{}%", fixed2(rate)),
        "mean": fixed2(mean),
        "stdDev": fixed2(sd),
        "anomalies": found.iter().take(5).cloned().collect::<Vec<_>>(),
        "summary": if found.is_empty() {
            "未发现明显异常值".to_string()
        } else {
            format!("发现 {} 个异常值（ {}% ）", found.len(), fixed2(rate))
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows() -> Vec<Value> {
        vec![
            json!({ "d": "2024-01-01", "v": 10, "g": "a" }),
            json!({ "d": "2024-01-02", "v": 20, "g": "a" }),
            json!({ "d": "2024-01-03", "v": 30, "g": "b" }),
        ]
    }

    #[test]
    fn trend_computes_growth() {
        let v = trend(&rows(), "d", "v");
        assert_eq!(v["growthRate"], "200.00%");
        assert_eq!(v["trendDirection"], "up");
        assert_eq!(v["dataPoints"], 3);
    }

    #[test]
    fn distribution_counts() {
        let v = distribution(&rows(), "g");
        assert_eq!(v["uniqueValues"], 2);
        // a 出现两次排第一
        assert_eq!(v["topValues"][0]["value"], "a");
        assert_eq!(v["topValues"][0]["count"], 2);
    }

    #[test]
    fn correlation_is_strong_for_linear() {
        let v = correlation(&rows(), &["v".into(), "v".into()]);
        // 同列自相关为 1
        assert_eq!(v["correlations"][0]["strength"], "strong");
    }

    #[test]
    fn anomaly_detects_outlier() {
        let mut r: Vec<Value> = (0..20).map(|i| json!({ "v": i })).collect();
        r.push(json!({ "v": 1000 }));
        let v = anomaly(&r, "v");
        assert!(v["anomalyCount"].as_u64().unwrap() >= 1);
    }

    #[test]
    fn unknown_kind_errors() {
        assert!(run("nope", &[], &[], None, None, &[]).is_err());
    }
}
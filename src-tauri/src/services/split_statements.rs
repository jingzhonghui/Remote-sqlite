//! SQL 语句拆分
//!
//! 逐字移植自 `electron/services/localSqliteService.ts` 的 `splitStatements`。
//! 要求：保留字符串、标识符、注释中的分号，并把 `CREATE TRIGGER ... BEGIN ... END;`
//! 视为单条语句。

/// 判断缓冲区内容是否以 CREATE TRIGGER 开头（忽略前导空白，关键字大小写不敏感）
fn is_trigger_start(buf: &str) -> bool {
    let t = buf.trim_start();
    // 手工做大小写不敏感前缀匹配，避免引入额外依赖
    let lower: String = t.chars().take(32).collect::<String>().to_lowercase();
    let rest = lower.strip_prefix("create").unwrap_or_default();
    let rest = rest.trim_start();
    let rest = if let Some(r) = rest.strip_prefix("temporary") {
        r
    } else if let Some(r) = rest.strip_prefix("temp") {
        r
    } else {
        rest
    };
    rest.trim_start().starts_with("trigger")
}

/// 缓冲区是否以 END 结尾（触发器体结束标志）
fn ends_with_end(buf: &str) -> bool {
    let t = buf.trim_end();
    let lower = t.to_lowercase();
    if !lower.ends_with("end") {
        return false;
    }
    // 保证 END 是独立单词
    lower.len() == 3 || !lower.as_bytes()[lower.len() - 4].is_ascii_alphanumeric()
}

pub fn split_statements(sql: &str) -> Vec<String> {
    let bytes: Vec<char> = sql.chars().collect();
    let n = bytes.len();
    let mut statements: Vec<String> = Vec::new();
    let mut buffer = String::new();
    let mut i = 0usize;

    let push_statement = |buffer: &mut String, statements: &mut Vec<String>| {
        let trimmed = buffer.trim();
        if !trimmed.is_empty() {
            statements.push(trimmed.to_string());
        }
        buffer.clear();
    };

    while i < n {
        let ch = bytes[i];
        let next = if i + 1 < n { Some(bytes[i + 1]) } else { None };

        // 行注释
        if ch == '-' && next == Some('-') {
            let mut j = i;
            let mut end = n;
            while j < n {
                if bytes[j] == '\n' {
                    end = j;
                    break;
                }
                j += 1;
            }
            buffer.extend(bytes[i..end].iter());
            i = end;
            continue;
        }

        // 块注释
        if ch == '/' && next == Some('*') {
            let mut j = i + 2;
            let mut end = n;
            while j + 1 < n {
                if bytes[j] == '*' && bytes[j + 1] == '/' {
                    end = j + 2;
                    break;
                }
                j += 1;
            }
            buffer.extend(bytes[i..end].iter());
            i = end;
            continue;
        }

        // 字符串与引号标识符：'' / "" / `` 视为转义
        if ch == '\'' || ch == '"' || ch == '`' {
            let mut j = i + 1;
            while j < n {
                if bytes[j] == ch {
                    if j + 1 < n && bytes[j + 1] == ch {
                        j += 2;
                        continue;
                    }
                    j += 1;
                    break;
                }
                j += 1;
            }
            let end = j.min(n);
            buffer.extend(bytes[i..end].iter());
            i = end;
            continue;
        }

        // [方括号标识符]
        if ch == '[' {
            let mut j = i;
            let mut end = n;
            while j < n {
                if bytes[j] == ']' {
                    end = j + 1;
                    break;
                }
                j += 1;
            }
            buffer.extend(bytes[i..end].iter());
            i = end;
            continue;
        }

        if ch == ';' {
            // CREATE TRIGGER 的 BEGIN...END 体内含分号，需等到 END; 才结束
            if is_trigger_start(&buffer) && !ends_with_end(&buffer) {
                buffer.push(ch);
                i += 1;
                continue;
            }
            push_statement(&mut buffer, &mut statements);
            i += 1;
            continue;
        }

        buffer.push(ch);
        i += 1;
    }

    push_statement(&mut buffer, &mut statements);
    statements
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple() {
        assert_eq!(split_statements("SELECT 1; SELECT 2"), vec!["SELECT 1", "SELECT 2"]);
    }

    #[test]
    fn semicolon_in_string() {
        let r = split_statements("SELECT 'a;b'; SELECT 2");
        assert_eq!(r, vec!["SELECT 'a;b'", "SELECT 2"]);
    }

    #[test]
    fn escaped_quote_in_string() {
        let r = split_statements("SELECT 'it''s; ok'");
        assert_eq!(r, vec!["SELECT 'it''s; ok'"]);
    }

    #[test]
    fn semicolon_in_line_comment() {
        let r = split_statements("SELECT 1 -- a;b\n; SELECT 2");
        assert_eq!(r.len(), 2);
        assert!(r[0].contains("-- a;b"));
    }

    #[test]
    fn semicolon_in_block_comment() {
        let r = split_statements("SELECT 1 /* a;b */; SELECT 2");
        assert_eq!(r.len(), 2);
    }

    #[test]
    fn bracket_identifier() {
        let r = split_statements("SELECT [a;b] FROM t");
        assert_eq!(r, vec!["SELECT [a;b] FROM t"]);
    }

    #[test]
    fn trigger_body() {
        let sql = "CREATE TRIGGER t1 AFTER INSERT ON a BEGIN UPDATE a SET x=1; UPDATE a SET y=2; END; SELECT 1";
        let r = split_statements(sql);
        assert_eq!(r.len(), 2, "触发器应作为一条语句: {:?}", r);
        assert!(r[0].to_lowercase().ends_with("end"));
    }

    #[test]
    fn empty_input() {
        assert!(split_statements("   \n  ").is_empty());
    }

    #[test]
    fn trailing_semicolon() {
        assert_eq!(split_statements("SELECT 1;"), vec!["SELECT 1"]);
    }

    #[test]
    fn backtick_and_double_quote() {
        let r = split_statements("SELECT `a;b`, \"c;d\" FROM t");
        assert_eq!(r.len(), 1);
    }
}
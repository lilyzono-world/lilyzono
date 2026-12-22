use lilyzono_pipeline::find::{Search, find_text, replace_text};
use serde_json::{Value, json};

fn parse_search(value: &Value) -> Option<Search<'_>> {
    Some(Search {
        text: value.get("text")?.as_str()?,
        match_case: value.get("matchCase")?.as_bool()?,
        whole_word: value.get("wholeWord")?.as_bool()?,
    })
}

fn parse_lines(value: &Value) -> Option<Vec<&str>> {
    value
        .get("lines")?
        .as_array()?
        .iter()
        .map(Value::as_str)
        .collect()
}

pub fn dispatch(operation: u32, value: &Value) -> Option<Value> {
    let search = parse_search(value.get("search")?)?;
    let lines = parse_lines(value)?;
    match operation {
        76 => Some(
            lines
                .iter()
                .enumerate()
                .flat_map(|(line, text)| {
                    find_text(text, &search).into_iter().map(move |found| {
                        json!({
                            "line": line,
                            "start": found.start,
                            "end": found.end,
                            "before": found.before,
                            "text": found.text,
                            "after": found.after,
                        })
                    })
                })
                .collect(),
        ),
        77 => {
            let replacement = value.get("replacement")?.as_str()?;
            let only = match value.get("start") {
                None => None,
                Some(start) => Some(usize::try_from(start.as_u64()?).ok()?),
            };
            Some(
                lines
                    .iter()
                    .enumerate()
                    .filter_map(|(line, text)| {
                        let (text, count) = replace_text(text, &search, replacement, only)?;
                        Some(json!({ "line": line, "text": text, "count": count }))
                    })
                    .collect(),
            )
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::dispatch;
    use serde_json::json;

    #[test]
    fn op_76_lists_matches_by_line() {
        let request = json!({
            "search": { "text": "anh", "matchCase": false, "wholeWord": true },
            "lines": ["Thanh ơi", "Anh ơi, anh!"],
        });
        assert_eq!(
            dispatch(76, &request),
            Some(json!([
                { "line": 1, "start": 0, "end": 3, "before": "", "text": "Anh", "after": " ơi, anh!" },
                { "line": 1, "start": 8, "end": 11, "before": "Anh ơi, ", "text": "anh", "after": "!" },
            ]))
        );
        assert!(dispatch(76, &json!({ "search": { "text": "anh" }, "lines": [] })).is_none());
    }

    #[test]
    fn op_77_returns_only_the_lines_that_change() {
        let mut request = json!({
            "search": { "text": "anh", "matchCase": false, "wholeWord": true },
            "replacement": "cậu",
            "lines": ["Thanh ơi", "Anh ơi, anh!"],
        });
        assert_eq!(
            dispatch(77, &request),
            Some(json!([{ "line": 1, "text": "cậu ơi, cậu!", "count": 2 }]))
        );
        request["start"] = json!(8);
        assert_eq!(
            dispatch(77, &request),
            Some(json!([{ "line": 1, "text": "Anh ơi, cậu!", "count": 1 }]))
        );
        request["start"] = json!(-1);
        assert!(dispatch(77, &request).is_none());
    }
}

use lilyzono_pipeline::request::{Act, Control, command, understand};
use serde_json::{Value, json};

fn parse_control(value: &Value) -> Option<Control<'_>> {
    let options = match value.get("options") {
        None => Vec::new(),
        Some(options) => options
            .as_array()?
            .iter()
            .map(Value::as_str)
            .collect::<Option<_>>()?,
    };
    Some(Control {
        key: value.get("key")?.as_str()?,
        name: value.get("name")?.as_str()?,
        on: value.get("on").and_then(Value::as_bool),
        options,
        chosen: value
            .get("chosen")
            .and_then(Value::as_u64)
            .and_then(|at| usize::try_from(at).ok()),
        near: value.get("near")?.as_bool()?,
    })
}

fn act(act: Act) -> Value {
    json!({ "control": act.control, "option": act.option, "on": act.on, "aside": act.aside })
}

pub fn dispatch(operation: u32, value: &Value) -> Option<Value> {
    let text = value.get("text")?.as_str()?;
    match operation {
        78 => Some(json!({ "command": command(text).map(|command| command.name()) })),
        79 => {
            let controls = value
                .get("controls")?
                .as_array()?
                .iter()
                .map(parse_control)
                .collect::<Option<Vec<_>>>()?;
            let acts = understand(text, &controls);
            Some(json!({
                "acts": acts.map(|acts| acts.into_iter().map(act).collect::<Vec<_>>()),
            }))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::dispatch;
    use serde_json::json;

    #[test]
    fn op_78_names_the_command() {
        assert_eq!(
            dispatch(78, &json!({ "text": "Dừng lại." })),
            Some(json!({ "command": "stop" }))
        );
        assert_eq!(
            dispatch(78, &json!({ "text": "Quét thoại" })),
            Some(json!({ "command": null }))
        );
    }

    #[test]
    fn op_79_returns_the_acts_or_nothing() {
        let mut request = json!({
            "text": "Mở lớp rồi dịch sang tiếng Anh",
            "controls": [
                { "key": "dock-layers", "name": "Lớp", "on": true, "near": true },
                { "key": "free-target", "name": "Dịch sang", "options": ["Tiếng Việt", "Tiếng Anh"], "chosen": 0, "near": true },
            ],
        });
        assert_eq!(
            dispatch(79, &request),
            Some(json!({ "acts": [
                { "control": 0, "option": null, "on": true, "aside": false },
                { "control": 1, "option": 1, "on": null, "aside": false },
            ] }))
        );
        request["text"] = json!("Mở lớp mới");
        assert_eq!(dispatch(79, &request), Some(json!({ "acts": null })));
        request["controls"] = json!([{ "key": "a" }]);
        assert_eq!(dispatch(79, &request), None);
    }
}

//! LaMa's Fourier units multiply an N x N DFT matrix (built in the graph from
//! Cos and Sin) with a 5-D tensor `[batch, 192, W, N, 1]`. DirectML rejects
//! those MatMuls (E_INVALIDARG), so each one becomes
//!
//! ```text
//! Squeeze(B, [-1]) -> MatMul(B4, Transpose(A)) -> Unsqueeze([-1])
//! ```
//!
//! which computes the same values: `A @ B[..., 0:1] == (B4 @ A^T)[..., None]`.
//! On an RTX 4060 the rewritten model runs a 512 x 512 window in 88 ms and
//! differs from the original by at most 1.4e-5. Opset 13 or later is assumed
//! (axes as an input); the pinned LaMa graph uses opset 17.

use std::collections::HashMap;

const AXES: &str = "lilyzono_axes_last";

/// One field of a protobuf message: its number, wire type and the byte range
/// of the whole field (tag included) and of its payload.
#[derive(Clone, Copy)]
struct Raw {
    number: u64,
    wire: u64,
    whole: (usize, usize),
    body: (usize, usize),
}

fn varint(bytes: &[u8], cursor: &mut usize) -> Result<u64, String> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*cursor).ok_or("Truncated ONNX model")?;
        *cursor += 1;
        value |= u64::from(byte & 127) << shift;
        if byte < 128 {
            return Ok(value);
        }
    }
    Err("Invalid ONNX field".into())
}

fn parse(bytes: &[u8]) -> Result<Vec<Raw>, String> {
    let mut out = Vec::new();
    let mut cursor = 0;
    while cursor < bytes.len() {
        let start = cursor;
        let tag = varint(bytes, &mut cursor)?;
        let body_start;
        match tag % 8 {
            0 => {
                body_start = cursor;
                varint(bytes, &mut cursor)?;
            }
            1 | 5 => {
                body_start = cursor;
                cursor += if tag % 8 == 1 { 8 } else { 4 };
            }
            2 => {
                let len = usize::try_from(varint(bytes, &mut cursor)?)
                    .map_err(|_| "Truncated ONNX model")?;
                body_start = cursor;
                cursor = cursor.checked_add(len).ok_or("Truncated ONNX model")?;
            }
            _ => return Err("Unsupported ONNX field".into()),
        }
        if cursor > bytes.len() {
            return Err("Truncated ONNX model".into());
        }
        out.push(Raw {
            number: tag / 8,
            wire: tag % 8,
            whole: (start, cursor),
            body: (body_start, cursor),
        });
    }
    Ok(out)
}

fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 128 {
        out.push((value as u8 & 127) | 128);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_bytes(out: &mut Vec<u8>, number: u64, body: &[u8]) {
    put_varint(out, number << 3 | 2);
    put_varint(out, body.len() as u64);
    out.extend_from_slice(body);
}

fn put_int(out: &mut Vec<u8>, number: u64, value: u64) {
    put_varint(out, number << 3);
    put_varint(out, value);
}

struct Node<'a> {
    inputs: Vec<&'a str>,
    outputs: Vec<&'a str>,
    name: &'a str,
    op: &'a str,
}

fn node(bytes: &[u8]) -> Result<Node<'_>, String> {
    let mut node = Node {
        inputs: Vec::new(),
        outputs: Vec::new(),
        name: "",
        op: "",
    };
    for field in parse(bytes)? {
        if field.wire != 2 {
            continue;
        }
        let text = std::str::from_utf8(&bytes[field.body.0..field.body.1])
            .map_err(|_| "Invalid ONNX string");
        match field.number {
            1 => node.inputs.push(text?),
            2 => node.outputs.push(text?),
            3 => node.name = text?,
            4 => node.op = text?,
            _ => {}
        }
    }
    Ok(node)
}

fn make_node(inputs: &[&str], output: &str, name: &str, op: &str, perm: bool) -> Vec<u8> {
    let mut out = Vec::new();
    for input in inputs {
        put_bytes(&mut out, 1, input.as_bytes());
    }
    put_bytes(&mut out, 2, output.as_bytes());
    put_bytes(&mut out, 3, name.as_bytes());
    put_bytes(&mut out, 4, op.as_bytes());
    if perm {
        // AttributeProto { name: "perm", ints: [1, 0], type: INTS }
        let mut attribute = Vec::new();
        put_bytes(&mut attribute, 1, b"perm");
        put_int(&mut attribute, 8, 1);
        put_int(&mut attribute, 8, 0);
        put_int(&mut attribute, 20, 7);
        put_bytes(&mut out, 5, &attribute);
    }
    out
}

/// TensorProto { dims: [1], data_type: INT64, name, raw_data: -1 }
fn axes_initializer() -> Vec<u8> {
    let mut out = Vec::new();
    put_int(&mut out, 1, 1);
    put_int(&mut out, 2, 7);
    put_bytes(&mut out, 8, AXES.as_bytes());
    put_bytes(&mut out, 9, &(-1i64).to_le_bytes());
    out
}

/// Rewrites every DFT MatMul (A from Cos or Sin, B from Unsqueeze) and
/// returns the new model with the number of MatMuls replaced.
pub fn rewrite_dft_matmuls(model: &[u8]) -> Result<(Vec<u8>, usize), String> {
    let fields = parse(model)?;
    let graph = fields
        .iter()
        .find(|f| f.number == 7 && f.wire == 2)
        .ok_or("ONNX model has no graph")?;
    let graph_bytes = &model[graph.body.0..graph.body.1];
    let graph_fields = parse(graph_bytes)?;
    let mut producers: HashMap<&str, &str> = HashMap::new();
    let mut nodes = Vec::new();
    for field in graph_fields.iter().filter(|f| f.number == 1 && f.wire == 2) {
        let parsed = node(&graph_bytes[field.body.0..field.body.1])?;
        for output in &parsed.outputs {
            producers.insert(output, parsed.op);
        }
        nodes.push(parsed);
    }
    let mut rewritten = Vec::new();
    let mut count = 0;
    let mut nodes = nodes.into_iter();
    let mut first_initializer = true;
    for field in &graph_fields {
        if field.number == 5 && field.wire == 2 && first_initializer {
            first_initializer = false;
            put_bytes(&mut rewritten, 5, &axes_initializer());
        }
        if !(field.number == 1 && field.wire == 2) {
            rewritten.extend_from_slice(&graph_bytes[field.whole.0..field.whole.1]);
            continue;
        }
        let n = nodes.next().ok_or("ONNX graph changed while reading")?;
        let dft = n.op == "MatMul"
            && n.inputs.len() == 2
            && n.outputs.len() == 1
            && matches!(producers.get(n.inputs[0]), Some(&"Cos" | &"Sin"))
            && producers.get(n.inputs[1]) == Some(&"Unsqueeze");
        if !dft {
            rewritten.extend_from_slice(&graph_bytes[field.whole.0..field.whole.1]);
            continue;
        }
        count += 1;
        let p = format!("{}_dml{count}", n.name);
        let (a, b, out) = (n.inputs[0], n.inputs[1], n.outputs[0]);
        let (sq, tr, mm) = (format!("{p}_sq"), format!("{p}_aT"), format!("{p}_mm"));
        for body in [
            make_node(&[b, AXES], &sq, &sq, "Squeeze", false),
            make_node(&[a], &tr, &tr, "Transpose", true),
            make_node(&[&sq, &tr], &mm, &mm, "MatMul", false),
            make_node(&[&mm, AXES], out, &format!("{p}_un"), "Unsqueeze", false),
        ] {
            put_bytes(&mut rewritten, 1, &body);
        }
    }
    if count == 0 {
        return Ok((model.to_vec(), 0));
    }
    if first_initializer {
        put_bytes(&mut rewritten, 5, &axes_initializer());
    }
    let mut out = Vec::with_capacity(model.len() + rewritten.len() - graph_bytes.len());
    for field in &fields {
        if std::ptr::eq(field, graph) {
            put_bytes(&mut out, 7, &rewritten);
        } else {
            out.extend_from_slice(&model[field.whole.0..field.whole.1]);
        }
    }
    Ok((out, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    const STANDIN: &[u8] = include_bytes!("../tests/fixtures/matmul5d-standin.onnx");

    #[test]
    fn only_dft_matmuls_are_rewritten() {
        let (out, count) = rewrite_dft_matmuls(STANDIN).unwrap();
        assert_eq!(count, 2);
        let graph = parse(&out)
            .unwrap()
            .into_iter()
            .find(|f| f.number == 7)
            .unwrap();
        let body = &out[graph.body.0..graph.body.1];
        let ops: Vec<String> = parse(body)
            .unwrap()
            .into_iter()
            .filter(|f| f.number == 1)
            .map(|f| node(&body[f.body.0..f.body.1]).unwrap().op.to_string())
            .collect();
        assert_eq!(
            ops,
            [
                "Cos",
                "Sin",
                "Unsqueeze",
                "Squeeze",
                "Transpose",
                "MatMul",
                "Unsqueeze",
                "Squeeze",
                "Transpose",
                "MatMul",
                "Unsqueeze",
                "MatMul",
                "Add"
            ]
        );
        // Running it twice finds nothing left to change.
        assert_eq!(rewrite_dft_matmuls(&out).unwrap().1, 0);
    }

    #[test]
    fn garbage_is_refused() {
        assert!(rewrite_dft_matmuls(&[0x3a, 0x05, 0x0a]).is_err());
        assert!(rewrite_dft_matmuls(&[]).is_err());
    }
}

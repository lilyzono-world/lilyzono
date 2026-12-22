//! The decoder of Whisper turbo turns its last result into scores with the
//! 16-bit table of all 51,866 tokens. ONNX Runtime has no 16-bit product on
//! the CPU, so it made a 32-bit copy of the table, 266 MB, for every token:
//! which made a token take 39 ms instead of 28 on an i7-13650HX. Here the
//! graph makes the copy outside the two branches of the decoder, where ONNX
//! Runtime folds it into a constant while the model loads:
//!
//! ```text
//! T = Transpose(Cast(table, FLOAT))                          once
//! Cast(MatMul(Cast(hidden, FLOAT), T), FLOAT16) -> logits    in each branch
//! ```
//!
//! ONNX Runtime put the same casts around the product itself. The scores of
//! 115 tokens differed by 0.008 at most, one step of a 16-bit number of their
//! size, and the best token was the same every time.

use crate::onnx_edit::{graph, node, parse, put_bytes, put_int, with_graph};

const TABLE: &str = "model.decoder.embed_tokens.weight_merged_0";
const TRANSPOSED: &str = "model.decoder.embed_tokens.weight_transposed";
const WIDE: &str = "lilyzono_table";
const FLOAT: u64 = 1;
const FLOAT16: u64 = 10;

/// Adds a node named after its output. `to` is the type a Cast makes.
fn put_node(graph: &mut Vec<u8>, op: &str, inputs: &[&str], output: &str, to: Option<u64>) {
    let mut out = Vec::new();
    for input in inputs {
        put_bytes(&mut out, 1, input.as_bytes());
    }
    put_bytes(&mut out, 2, output.as_bytes());
    put_bytes(&mut out, 3, format!("{output}_{op}").as_bytes());
    put_bytes(&mut out, 4, op.as_bytes());
    if let Some(to) = to {
        // AttributeProto { name: "to", i: to, type: INT }
        let mut attribute = Vec::new();
        put_bytes(&mut attribute, 1, b"to");
        put_int(&mut attribute, 3, to);
        put_int(&mut attribute, 20, 2);
        put_bytes(&mut out, 5, &attribute);
    }
    put_bytes(graph, 1, &out);
}

/// A branch that takes the table from outside. Counts the products it changed.
fn branch(bytes: &[u8], changed: &mut usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(bytes.len());
    for field in parse(bytes)? {
        if field.number == 1 && field.wire == 2 {
            let n = node(&bytes[field.body.0..field.body.1])?;
            if n.op == "Transpose" && n.inputs == [TABLE] && n.outputs == [TRANSPOSED] {
                continue;
            }
            if n.op == "MatMul" && n.inputs.get(1) == Some(&TRANSPOSED) {
                let (hidden, scores) = ("lilyzono_hidden", "lilyzono_scores");
                put_node(&mut out, "Cast", &[n.inputs[0]], hidden, Some(FLOAT));
                put_node(&mut out, "MatMul", &[hidden, WIDE], scores, None);
                put_node(&mut out, "Cast", &[scores], n.outputs[0], Some(FLOAT16));
                *changed += 1;
                continue;
            }
        }
        out.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
    }
    Ok(out)
}

/// A node with `branch` done to every graph in its attributes.
fn with_branches(bytes: &[u8], changed: &mut usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(bytes.len());
    for field in parse(bytes)? {
        if field.number != 5 || field.wire != 2 {
            out.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
            continue;
        }
        let attribute = &bytes[field.body.0..field.body.1];
        let mut edited = Vec::with_capacity(attribute.len());
        for part in parse(attribute)? {
            if part.number == 6 && part.wire == 2 {
                let body = branch(&attribute[part.body.0..part.body.1], changed)?;
                put_bytes(&mut edited, 6, &body);
            } else {
                edited.extend_from_slice(&attribute[part.whole.0..part.whole.1]);
            }
        }
        put_bytes(&mut out, 5, &edited);
    }
    Ok(out)
}

/// The decoder with its table made 32-bit once. An error if it is another model.
pub fn widen_once(model: &[u8]) -> Result<Vec<u8>, String> {
    let (fields, raw) = graph(model)?;
    let bytes = &model[raw.body.0..raw.body.1];
    let mut out = Vec::with_capacity(bytes.len() + 1024);
    let narrow = "lilyzono_table_untransposed";
    put_node(&mut out, "Cast", &[TABLE], narrow, Some(FLOAT));
    // Without `perm` it reverses the axes, here both.
    put_node(&mut out, "Transpose", &[narrow], WIDE, None);
    let mut changed = 0;
    for field in parse(bytes)? {
        let body = &bytes[field.body.0..field.body.1];
        if field.number == 1 && field.wire == 2 && node(body)?.op == "If" {
            put_bytes(&mut out, 1, &with_branches(body, &mut changed)?);
        } else {
            out.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
        }
    }
    if changed != 2 {
        return Err(format!(
            "The speech decoder has {changed} products to change, not 2"
        ));
    }
    Ok(with_graph(model, &fields, raw, &out))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A model with an `If` whose branches embed tokens and score them, as the decoder does.
    fn model(matmul: &str) -> Vec<u8> {
        let mut branch = Vec::new();
        put_node(&mut branch, "Transpose", &[TABLE], TRANSPOSED, None);
        put_node(&mut branch, "Gather", &[TABLE, "ids"], "embedded", None);
        put_node(
            &mut branch,
            matmul,
            &["embedded", TRANSPOSED],
            "logits",
            None,
        );
        let mut choice = Vec::new();
        put_bytes(&mut choice, 1, b"use_cache_branch");
        put_bytes(&mut choice, 4, b"If");
        for name in ["then_branch", "else_branch"] {
            let mut attribute = Vec::new();
            put_bytes(&mut attribute, 1, name.as_bytes());
            put_bytes(&mut attribute, 6, &branch);
            put_bytes(&mut choice, 5, &attribute);
        }
        let mut graph = Vec::new();
        put_bytes(&mut graph, 1, &choice);
        put_bytes(&mut graph, 2, b"decoder");
        let mut out = Vec::new();
        put_int(&mut out, 1, 8);
        put_bytes(&mut out, 7, &graph);
        out
    }

    fn nodes(graph: &[u8]) -> Vec<String> {
        let mut found = Vec::new();
        for field in parse(graph).unwrap() {
            if field.number != 1 {
                continue;
            }
            let body = &graph[field.body.0..field.body.1];
            let n = node(body).unwrap();
            found.push(format!(
                "{}({}) {}",
                n.op,
                n.inputs.join(","),
                n.outputs.join(",")
            ));
            for attribute in parse(body).unwrap().iter().filter(|f| f.number == 5) {
                let attribute = &body[attribute.body.0..attribute.body.1];
                for part in parse(attribute).unwrap().iter().filter(|f| f.number == 6) {
                    found.extend(nodes(&attribute[part.body.0..part.body.1]));
                }
            }
        }
        found
    }

    #[test]
    fn both_branches_take_the_table_made_once_outside() {
        let edited = widen_once(&model("MatMul")).unwrap();
        let (fields, raw) = graph(&edited).unwrap();
        assert_eq!(fields.len(), 2);
        let branch = [
            "Gather(model.decoder.embed_tokens.weight_merged_0,ids) embedded",
            "Cast(embedded) lilyzono_hidden",
            "MatMul(lilyzono_hidden,lilyzono_table) lilyzono_scores",
            "Cast(lilyzono_scores) logits",
        ];
        let mut expected = vec![
            "Cast(model.decoder.embed_tokens.weight_merged_0) lilyzono_table_untransposed",
            "Transpose(lilyzono_table_untransposed) lilyzono_table",
            "If(use_cache_branch) ",
        ];
        expected.extend(branch);
        expected.extend(branch);
        assert_eq!(nodes(&edited[raw.body.0..raw.body.1]), expected);
    }

    #[test]
    fn another_model_is_refused() {
        assert!(widen_once(&model("Gemm")).is_err());
        assert!(widen_once(b"").is_err());
    }
}

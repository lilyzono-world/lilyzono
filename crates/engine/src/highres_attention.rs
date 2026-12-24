//! HighRes's backbone writes each attention out as blocks of 1024 queries:
//! MatMul -> Mul -> Softmax -> MatMul, seven blocks in the nine windowed
//! layers and 26 in the three that see the whole page. The scores of one block
//! take 629 MB, so DirectML fills 6.3 GB of an 8 GB card. ONNX Runtime's own
//! MultiHeadAttention computes the same without storing the parts in between.
//!
//! Measured on an i7-13650HX with an RTX 4060 Laptop, one 1920 x 1920 input:
//!
//! ```text
//!                     DirectML, RTX 4060     CPU, 8 threads
//! as exported         4.05 s, 6.3 GB         21.7 s
//! blocks of 1024      3.24 s, 5.0 GB
//! blocks of 512       3.34 s, 4.0 GB
//! one block           out of memory          17.0 s
//! ```
//!
//! The values differ in the last bits, as between two graphics cards. On eight
//! pages, the boxes, scores and mask pixels of the exported model on DirectML
//! were further from its own results on the processor than those of this one.

use crate::onnx_edit::{graph, node, parse, put_bytes, put_int, with_graph};
use std::collections::HashSet;

/// Queries computed at a time on DirectML. The last quarter of the memory costs 0.1 s.
pub const DIRECTML_BLOCK: usize = 512;

/// One kind of attention layer: how it was exported and what it works on.
pub struct Layer {
    pub exported_blocks: usize,
    pub batch: usize,
    pub tokens: usize,
}

pub struct Backbone<'a> {
    /// What the names of a layer's nodes start with, around the layer's number.
    pub prefix: (&'a str, &'a str),
    pub layers: usize,
    pub heads: usize,
    pub head_size: usize,
    pub kinds: &'a [Layer],
}

pub const HIGHRES: Backbone = Backbone {
    prefix: (
        "/backbone/backbone.0/encoder/encoder/encoder/layer.",
        "/attention/attention/",
    ),
    layers: 12,
    heads: 6,
    head_size: 64,
    kinds: &[
        // The page in four windows, and the whole page. Each window has a class token.
        Layer {
            exported_blocks: 7,
            batch: 4,
            tokens: 6401,
        },
        Layer {
            exported_blocks: 26,
            batch: 1,
            tokens: 25604,
        },
    ],
};

enum Attribute<'a> {
    Int(&'a str, u64),
    Ints(&'a str, &'a [u64]),
}

fn make_node(
    op: &str,
    domain: &str,
    inputs: &[&str],
    outputs: &[&str],
    attributes: &[Attribute],
) -> Vec<u8> {
    let mut out = Vec::new();
    for input in inputs {
        put_bytes(&mut out, 1, input.as_bytes());
    }
    for output in outputs {
        put_bytes(&mut out, 2, output.as_bytes());
    }
    put_bytes(&mut out, 3, outputs[0].as_bytes());
    put_bytes(&mut out, 4, op.as_bytes());
    for attribute in attributes {
        let mut body = Vec::new();
        match attribute {
            Attribute::Int(name, value) => {
                put_bytes(&mut body, 1, name.as_bytes());
                put_int(&mut body, 3, *value);
                put_int(&mut body, 20, 2);
            }
            Attribute::Ints(name, values) => {
                put_bytes(&mut body, 1, name.as_bytes());
                for value in *values {
                    put_int(&mut body, 8, *value);
                }
                put_int(&mut body, 20, 7);
            }
        }
        put_bytes(&mut out, 5, &body);
    }
    put_bytes(&mut out, 7, domain.as_bytes());
    out
}

fn int64s(name: &str, values: &[usize]) -> Vec<u8> {
    let mut out = Vec::new();
    put_int(&mut out, 1, values.len() as u64);
    put_int(&mut out, 2, 7);
    put_bytes(&mut out, 8, name.as_bytes());
    let raw: Vec<u8> = values
        .iter()
        .flat_map(|&v| (v as i64).to_le_bytes())
        .collect();
    put_bytes(&mut out, 9, &raw);
    out
}

fn text(bytes: &[u8], number: u64) -> Result<&str, String> {
    let field = parse(bytes)?
        .into_iter()
        .find(|f| f.number == number && f.wire == 2);
    field.map_or(Ok(""), |f| {
        std::str::from_utf8(&bytes[f.body.0..f.body.1]).map_err(|_| "Invalid ONNX string".into())
    })
}

/// The model with every attention of `backbone` computed by MultiHeadAttention,
/// `block` queries at a time. Fails when the graph is not the expected one.
pub fn rewrite(model: &[u8], backbone: &Backbone, block: usize) -> Result<Vec<u8>, String> {
    let (fields, graph_field) = graph(model)?;
    let body = &model[graph_field.body.0..graph_field.body.1];
    let graph_fields = parse(body)?;
    let mut nodes: Vec<Vec<u8>> = graph_fields
        .iter()
        .filter(|f| f.number == 1 && f.wire == 2)
        .map(|f| body[f.body.0..f.body.1].to_vec())
        .collect();
    let mut tensors = Vec::new();
    for number in 0..backbone.layers {
        let prefix = format!("{}{number}{}", backbone.prefix.0, backbone.prefix.1);
        let [query, key, value] =
            ["query", "key", "value"].map(|n| format!("{prefix}{n}/Add_output_0"));
        let mut joined = None;
        let mut found = 0;
        for (at, bytes) in nodes.iter().enumerate() {
            let n = node(bytes)?;
            if !n.name.starts_with(&prefix) {
                continue;
            }
            found += [&query, &key, &value]
                .iter()
                .filter(|name| n.outputs.contains(&name.as_str()))
                .count();
            // The blocks are joined again by the only Concat with this many inputs.
            if n.op == "Concat"
                && let Some(kind) = backbone
                    .kinds
                    .iter()
                    .find(|kind| kind.exported_blocks == n.inputs.len())
            {
                if joined.is_some() {
                    return Err(format!("{prefix} joins its blocks twice"));
                }
                joined = Some((at, n.outputs[0].to_owned(), kind));
            }
        }
        let (at, output, kind) = joined.ok_or(format!("{prefix} has no blocks"))?;
        if found != 3 {
            return Err(format!("{prefix} has no query, key and value"));
        }
        let name = |part: &str| format!("lilyzono_attention{number}_{part}");
        let sizes: Vec<usize> = (0..kind.tokens)
            .step_by(block.min(kind.tokens))
            .map(|start| block.min(kind.tokens - start))
            .collect();
        let parts = |what: &str| -> Vec<String> {
            (0..sizes.len())
                .map(|i| name(&format!("{what}{i}")))
                .collect()
        };
        let (mut queries, attended) = (parts("query"), parts("out"));
        let mut added = Vec::new();
        if sizes.len() == 1 {
            queries = vec![query];
        } else {
            tensors.push(int64s(&name("sizes"), &sizes));
            added.push(make_node(
                "Split",
                "",
                &[&query, &name("sizes")],
                &queries.iter().map(String::as_str).collect::<Vec<_>>(),
                &[Attribute::Int("axis", 1)],
            ));
        }
        for (query, out) in queries.iter().zip(&attended) {
            added.push(make_node(
                "MultiHeadAttention",
                "com.microsoft",
                &[query, &key, &value],
                &[out],
                &[Attribute::Int("num_heads", backbone.heads as u64)],
            ));
        }
        let all = if sizes.len() == 1 {
            attended[0].clone()
        } else {
            added.push(make_node(
                "Concat",
                "",
                &attended.iter().map(String::as_str).collect::<Vec<_>>(),
                &[&name("all")],
                &[Attribute::Int("axis", 1)],
            ));
            name("all")
        };
        // Batch x heads x tokens x head size, as the nodes after it expect.
        tensors.push(int64s(
            &name("shape"),
            &[kind.batch, kind.tokens, backbone.heads, backbone.head_size],
        ));
        added.push(make_node(
            "Reshape",
            "",
            &[&all, &name("shape")],
            &[&name("split")],
            &[],
        ));
        added.push(make_node(
            "Transpose",
            "",
            &[&name("split")],
            &[&output],
            &[Attribute::Ints("perm", &[0, 2, 1, 3])],
        ));
        nodes.splice(at..=at, added);
    }

    // What only the blocks used goes, from the end of the graph to its start.
    let mut used = HashSet::new();
    for field in graph_fields
        .iter()
        .filter(|f| f.number == 12 && f.wire == 2)
    {
        used.insert(text(&body[field.body.0..field.body.1], 1)?.to_owned());
    }
    let mut kept = Vec::new();
    for bytes in nodes.iter().rev() {
        let n = node(bytes)?;
        if n.outputs.iter().any(|output| used.contains(*output)) {
            used.extend(n.inputs.iter().map(|&input| input.to_owned()));
            kept.push(bytes);
        }
    }

    let mut rewritten = Vec::with_capacity(body.len());
    for bytes in kept.into_iter().rev() {
        put_bytes(&mut rewritten, 1, bytes);
    }
    for tensor in &tensors {
        put_bytes(&mut rewritten, 5, tensor);
    }
    for field in &graph_fields {
        let unused = match (field.number, field.wire) {
            (1, 2) => true,
            (5, 2) => !used.contains(text(&body[field.body.0..field.body.1], 8)?),
            _ => false,
        };
        if !unused {
            rewritten.extend_from_slice(&body[field.whole.0..field.whole.1]);
        }
    }
    let mut out = with_graph(model, &fields, graph_field, &rewritten);
    let mut known = false;
    for field in fields.iter().filter(|f| f.number == 8 && f.wire == 2) {
        known |= text(&model[field.body.0..field.body.1], 1)? == "com.microsoft";
    }
    if !known {
        let mut opset = Vec::new();
        put_bytes(&mut opset, 1, b"com.microsoft");
        put_int(&mut opset, 2, 1);
        put_bytes(&mut out, 8, &opset);
    }
    Ok(out)
}

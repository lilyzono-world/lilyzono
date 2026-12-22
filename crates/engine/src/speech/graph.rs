//! Changes to the Whisper models before they are loaded.
//!
//! As exported, the decoder works out what each of its layers looks up in the
//! sound every time it starts to read, twice for a recording, on the CPU. And
//! that of the large model has 16-bit numbers, for which ONNX Runtime has no
//! products on the CPU: it converted the table of all 51,866 tokens and the
//! lookups for every single token. Here
//!
//! - the lookups are made once, at the end of the encoder, where the graphics
//!   card has the numbers already, and the decoder takes them as input,
//! - all numbers of the large decoder are made 32-bit once, while it loads.
//!
//! On an i7-13650HX with an RTX 4060 Laptop a first read went from 135 ms to
//! 13 to 35 ms and each token from 28 ms to 12.5 ms.
//!
//! An encoder that hears less than 30 seconds would be faster still, but the
//! model is not made for it: with 10 or 15 seconds it repeated or made up words
//! in many of 48 recordings.

use super::{listen::Shape, mel};
use crate::onnx_edit::{graph, node, parse, put_bytes, put_int, varint, with_graph};
use std::{borrow::Cow, collections::HashSet};

const FLOAT: u64 = 1;
const INT64: u64 = 7;
const FLOAT16: u64 = 10;
/// Positions in the sound, two frames each.
const POSITIONS: u64 = mel::FRAMES as u64 / 2;
const TABLE: &str = "model.decoder.embed_tokens.weight_merged_0";
const TRANSPOSED: &str = "model.decoder.embed_tokens.weight_transposed";
const WIDE: &str = "lilyzono_table";

/// A GraphProto taken apart. Each part is still the message it was.
struct Parts<'a> {
    nodes: Vec<Cow<'a, [u8]>>,
    tensors: Vec<Cow<'a, [u8]>>,
    inputs: Vec<Cow<'a, [u8]>>,
    outputs: Vec<Cow<'a, [u8]>>,
    name: &'a [u8],
}

impl<'a> Parts<'a> {
    /// Leaves out the types of the values in between, which may change.
    fn read(bytes: &'a [u8]) -> Result<Parts<'a>, String> {
        let mut parts = Parts {
            nodes: Vec::new(),
            tensors: Vec::new(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            name: b"",
        };
        for field in parse(bytes)? {
            let body = &bytes[field.body.0..field.body.1];
            match field.number {
                1 => parts.nodes.push(body.into()),
                2 => parts.name = body,
                5 => parts.tensors.push(body.into()),
                11 => parts.inputs.push(body.into()),
                12 => parts.outputs.push(body.into()),
                _ => {}
            }
        }
        Ok(parts)
    }

    fn write(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for (number, list) in [
            (1, &self.nodes),
            (5, &self.tensors),
            (11, &self.inputs),
            (12, &self.outputs),
        ] {
            for part in list {
                put_bytes(&mut out, number, part);
            }
        }
        put_bytes(&mut out, 2, self.name);
        out
    }

    /// The node that makes `name`.
    fn maker(&self, name: &str) -> Result<Option<&Cow<'a, [u8]>>, String> {
        for bytes in &self.nodes {
            if node(bytes)?.outputs.contains(&name) {
                return Ok(Some(bytes));
            }
        }
        Ok(None)
    }
}

enum Attribute<'a> {
    Int(&'a str, u64),
    Ints(&'a str, &'a [u64]),
}

/// A node named after its output.
fn new_node(op: &str, inputs: &[&str], output: &str, attributes: &[Attribute]) -> Vec<u8> {
    let mut out = Vec::new();
    for input in inputs {
        put_bytes(&mut out, 1, input.as_bytes());
    }
    put_bytes(&mut out, 2, output.as_bytes());
    put_bytes(&mut out, 3, format!("{output}_{op}").as_bytes());
    put_bytes(&mut out, 4, op.as_bytes());
    for attribute in attributes {
        // AttributeProto { name, i or ints, type: INT or INTS }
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
    out
}

fn cast(input: &str, output: &str, to: u64) -> Vec<u8> {
    new_node("Cast", &[input], output, &[Attribute::Int("to", to)])
}

/// The node with other inputs, given as a function of the old ones.
fn with_inputs(bytes: &[u8], new: impl Fn(&str) -> String) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(bytes.len());
    for input in node(bytes)?.inputs {
        put_bytes(&mut out, 1, new(input).as_bytes());
    }
    for field in parse(bytes)?.iter().filter(|field| field.number != 1) {
        out.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
    }
    Ok(out)
}

/// A list of whole numbers as a TensorProto.
fn numbers(name: &str, values: &[i64]) -> Vec<u8> {
    let mut out = Vec::new();
    put_int(&mut out, 1, values.len() as u64);
    put_int(&mut out, 2, INT64);
    put_bytes(&mut out, 8, name.as_bytes());
    let raw: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    put_bytes(&mut out, 9, &raw);
    out
}

/// A ValueInfoProto of 32-bit numbers.
fn value(name: &str, sizes: Option<&[u64]>) -> Vec<u8> {
    let mut tensor = Vec::new();
    put_int(&mut tensor, 1, FLOAT);
    if let Some(sizes) = sizes {
        let mut shape = Vec::new();
        for size in sizes {
            let mut dimension = Vec::new();
            put_int(&mut dimension, 1, *size);
            put_bytes(&mut shape, 1, &dimension);
        }
        put_bytes(&mut tensor, 2, &shape);
    }
    let mut kind = Vec::new();
    put_bytes(&mut kind, 1, &tensor);
    let mut out = Vec::new();
    put_bytes(&mut out, 1, name.as_bytes());
    put_bytes(&mut out, 2, &kind);
    out
}

/// The name and type of a TensorProto.
fn tensor(bytes: &[u8]) -> Result<(&str, u64), String> {
    let (mut name, mut kind) = ("", 0);
    for field in parse(bytes)? {
        let body = &bytes[field.body.0..field.body.1];
        match field.number {
            2 => kind = varint(body, &mut 0)?,
            8 => name = std::str::from_utf8(body).map_err(|_| "Invalid ONNX string")?,
            _ => {}
        }
    }
    Ok((name, kind))
}

/// The name of a ValueInfoProto.
fn value_name(bytes: &[u8]) -> Result<&str, String> {
    let field = parse(bytes)?.into_iter().find(|field| field.number == 1);
    let field = field.ok_or("ONNX value without a name")?;
    std::str::from_utf8(&bytes[field.body.0..field.body.1])
        .map_err(|_| "Invalid ONNX string".into())
}

/// The graphs in the attributes of a node, each replaced by what `edit` makes of it.
fn with_branches(
    bytes: &[u8],
    mut edit: impl FnMut(&str, &[u8]) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(bytes.len());
    for field in parse(bytes)? {
        if field.number != 5 {
            out.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
            continue;
        }
        let attribute = &bytes[field.body.0..field.body.1];
        let name = value_name(attribute)?;
        let mut edited = Vec::with_capacity(attribute.len());
        for part in parse(attribute)? {
            let body = &attribute[part.body.0..part.body.1];
            if part.number == 6 {
                put_bytes(&mut edited, 6, &edit(name, body)?);
            } else {
                edited.extend_from_slice(&attribute[part.whole.0..part.whole.1]);
            }
        }
        put_bytes(&mut out, 5, &edited);
    }
    Ok(out)
}

/// What the decoder's layers look up in the sound.
fn lookups(layers: usize) -> impl Iterator<Item = String> {
    (0..layers).flat_map(|layer| ["key", "value"].map(|part| format!("{layer}.encoder.{part}")))
}

/// The part of the decoder that moves to the encoder.
#[derive(Default)]
struct Moved<'a> {
    nodes: Vec<Cow<'a, [u8]>>,
    tensors: Vec<Cow<'a, [u8]>>,
    /// Values the nodes make, and names of the tensors.
    names: HashSet<String>,
    /// Each lookup and the value it is made of, before its split into heads.
    lookups: Vec<(String, String)>,
}

impl<'a> Moved<'a> {
    /// Adds everything that `name` is made of. The decoder's own graph has `outer`, its branch `inner`.
    fn add(&mut self, name: &str, inner: &Parts<'a>, outer: &Parts<'a>) -> Result<(), String> {
        if name == HIDDEN || self.names.contains(name) {
            return Ok(());
        }
        for parts in [inner, outer] {
            if let Some(bytes) = parts.maker(name)? {
                let made = node(bytes)?;
                for input in &made.inputs {
                    self.add(input, inner, outer)?;
                }
                self.names
                    .extend(made.outputs.iter().map(ToString::to_string));
                self.nodes.push(bytes.clone());
                return Ok(());
            }
            for bytes in &parts.tensors {
                if tensor(bytes)?.0 == name {
                    self.names.insert(name.into());
                    self.tensors.push(bytes.clone());
                    return Ok(());
                }
            }
        }
        Err(format!("The speech decoder has no {name}"))
    }
}

/// What the encoder heard, as the decoder calls it.
const HIDDEN: &str = "encoder_hidden_states";

/// Makes a branch compute in 32-bit numbers: 16-bit constants are converted once, while it loads.
fn widen(parts: &mut Parts) -> Result<(), String> {
    let mut nodes = Vec::with_capacity(parts.nodes.len());
    for bytes in &mut parts.tensors {
        let (name, kind) = tensor(bytes)?;
        if kind != FLOAT16 {
            continue;
        }
        let narrow = format!("{name}_16");
        nodes.push(cast(&narrow, name, FLOAT).into());
        let mut renamed = Vec::with_capacity(bytes.len() + 8);
        for field in parse(bytes)?.iter().filter(|field| field.number != 8) {
            renamed.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
        }
        put_bytes(&mut renamed, 8, narrow.as_bytes());
        *bytes = renamed.into();
    }
    for bytes in &parts.nodes {
        let n = node(bytes)?;
        match n.op {
            // The only casts are those to and from 16 bits.
            "Cast" => nodes.push(new_node("Identity", &n.inputs, n.outputs[0], &[]).into()),
            "Constant" | "ConstantOfShape" if makes_float16(bytes)? => {
                let narrow = format!("{}_16", n.outputs[0]);
                let mut renamed = Vec::with_capacity(bytes.len() + 8);
                for field in parse(bytes)?.iter().filter(|field| field.number != 2) {
                    renamed.extend_from_slice(&bytes[field.whole.0..field.whole.1]);
                }
                put_bytes(&mut renamed, 2, narrow.as_bytes());
                nodes.push(renamed.into());
                nodes.push(cast(&narrow, n.outputs[0], FLOAT).into());
            }
            // The table is turned once, outside. See `decoder`.
            "Transpose" if n.outputs == [TRANSPOSED] => {}
            _ if n.inputs.contains(&TRANSPOSED) => {
                let wide = |name: &str| if name == TRANSPOSED { WIDE } else { name }.to_string();
                nodes.push(with_inputs(bytes, wide)?.into());
            }
            _ => nodes.push(bytes.clone()),
        }
    }
    parts.nodes = nodes;
    Ok(())
}

/// Whether the tensor in the attributes of a node has 16-bit numbers.
fn makes_float16(bytes: &[u8]) -> Result<bool, String> {
    for field in parse(bytes)?.iter().filter(|field| field.number == 5) {
        let attribute = &bytes[field.body.0..field.body.1];
        for part in parse(attribute)?.iter().filter(|part| part.number == 5) {
            if tensor(&attribute[part.body.0..part.body.1])?.1 == FLOAT16 {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// The decoder with the lookups as input, and the part of it that makes them.
fn decoder(bytes: &[u8], layers: usize) -> Result<(Parts<'_>, Moved<'_>), String> {
    let mut main = Parts::read(bytes)?;
    let mut moved = Moved::default();
    let wide = main
        .tensors
        .iter()
        .any(|bytes| matches!(tensor(bytes), Ok((TABLE, FLOAT16))));
    let choice = main
        .nodes
        .iter()
        .position(|bytes| matches!(node(bytes), Ok(n) if n.op == "If"))
        .ok_or("The speech decoder has no branches")?;
    let Cow::Borrowed(branches) = main.nodes[choice] else {
        return Err("The speech decoder was changed twice".into());
    };
    // The branch that starts to read, in place in the model.
    let mut first = None;
    with_branches(branches, |name, body| {
        if name == "else_branch" {
            let at = body.as_ptr() as usize - branches.as_ptr() as usize;
            first = Some(&branches[at..at + body.len()]);
        }
        Ok(Vec::new())
    })?;
    let first = Parts::read(first.ok_or("The speech decoder has no first branch")?)?;
    let present: HashSet<String> = lookups(layers)
        .map(|name| format!("present.{name}"))
        .collect();
    let mut gone = present.clone();
    for name in lookups(layers) {
        // Transpose(Reshape(made, heads))
        let missing = || format!("The speech decoder does not make {name}");
        let output = format!("present.{name}");
        let turned = first.maker(&output)?.ok_or_else(missing)?;
        let split = node(turned)?.inputs[0];
        let reshape = node(first.maker(split)?.ok_or_else(missing)?)?;
        let made = reshape.inputs[0];
        moved.add(made, &first, &main)?;
        gone.insert(split.to_string());
        moved.lookups.push((name, made.to_string()));
    }
    // The lookups come in and need not go out again. Outside they have other
    // names, in the same order.
    let mut outside = HashSet::new();
    let mut kept = Vec::with_capacity(branches.len());
    let mut results = first.outputs.iter();
    for field in parse(branches)? {
        let body = &branches[field.body.0..field.body.1];
        if field.number == 2 {
            let result = results.next().ok_or("The speech decoder lacks a result")?;
            if present.contains(value_name(result)?) {
                let name = std::str::from_utf8(body).map_err(|_| "Invalid ONNX string")?;
                outside.insert(name.to_string());
                continue;
            }
        }
        kept.extend_from_slice(&branches[field.whole.0..field.whole.1]);
    }
    gone.extend(moved.names.iter().cloned());
    outside.extend(moved.names.iter().cloned());
    let without = |gone: &HashSet<String>, bytes: &[u8]| {
        node(bytes).is_ok_and(|n| !n.outputs.iter().any(|output| gone.contains(*output)))
    };
    let unmoved =
        |bytes: &Cow<[u8]>| tensor(bytes).is_ok_and(|(name, _)| !moved.names.contains(name));

    let edited = with_branches(&kept, |name, body| {
        let mut parts = Parts::read(body)?;
        parts
            .outputs
            .retain(|bytes| value_name(bytes).is_ok_and(|name| !present.contains(name)));
        // The other branch has the same names for other values.
        if name != "else_branch" {
            parts.nodes.retain(|bytes| without(&present, bytes));
        } else {
            parts.nodes.retain(|bytes| without(&gone, bytes));
            parts.tensors.retain(unmoved);
            let past = |name: &str| match name.strip_prefix("present.") {
                Some(lookup) if present.contains(name) => format!("past_key_values.{lookup}"),
                _ => name.to_string(),
            };
            for bytes in &mut parts.nodes {
                *bytes = with_inputs(bytes, past)?.into();
            }
        }
        if wide {
            widen(&mut parts)?;
            for output in &mut parts.outputs {
                *output = value(value_name(output)?, None).into();
            }
        }
        Ok(parts.write())
    })?;
    main.nodes[choice] = edited.into();
    // Outside, the results pass through a Cast.
    main.nodes.retain(|bytes| {
        without(&outside, bytes)
            && node(bytes).is_ok_and(|n| !n.inputs.iter().any(|input| outside.contains(*input)))
    });
    main.outputs
        .retain(|bytes| value_name(bytes).is_ok_and(|name| !present.contains(name)));
    main.tensors.retain(unmoved);
    main.inputs.retain(|bytes| value_name(bytes) != Ok(HIDDEN));
    if wide {
        widen(&mut main)?;
        // Without `perm` it reverses the axes, here both.
        let turn = new_node("Transpose", &[TABLE], WIDE, &[]);
        let table = main
            .nodes
            .iter()
            .position(|bytes| matches!(node(bytes), Ok(n) if n.outputs == [TABLE]));
        main.nodes.insert(table.map_or(0, |at| at + 1), turn.into());
    }
    Ok((main, moved))
}

/// The encoder that makes the lookups instead of its last state.
fn encoder<'a>(bytes: &'a [u8], moved: Moved<'a>, shape: Shape) -> Result<Parts<'a>, String> {
    let mut parts = Parts::read(bytes)?;
    let [output] = &parts.outputs[..] else {
        return Err("The speech encoder has several results".into());
    };
    let output = value_name(output)?.to_string();
    parts.outputs.clear();
    parts.tensors.extend(moved.tensors);
    for bytes in moved.nodes {
        let heard = |name: &str| if name == HIDDEN { &output } else { name }.to_string();
        parts.nodes.push(with_inputs(&bytes, heard)?.into());
    }
    let (heads, width) = (shape.heads as u64, (shape.width / shape.heads) as u64);
    // In a Reshape, 0 is the size that was there.
    let split = numbers("lilyzono_heads", &[0, 0, heads as i64, width as i64]);
    parts.tensors.push(split.into());
    for (name, made) in moved.lookups {
        let (split, turned) = (format!("{name}_split"), format!("{name}_turned"));
        let perm = Attribute::Ints("perm", &[0, 2, 1, 3]);
        parts.nodes.extend(
            [
                new_node("Reshape", &[&made, "lilyzono_heads"], &split, &[]),
                new_node("Transpose", &[&split], &turned, &[perm]),
                cast(&turned, &name, FLOAT),
            ]
            .map(Cow::from),
        );
        let sizes = [1, heads, POSITIONS, width];
        parts.outputs.push(value(&name, Some(&sizes)).into());
    }
    Ok(parts)
}

/// The encoder and the decoder as described above, from the models as exported.
/// An error if they are other models.
pub fn arrange(
    encoder_model: &[u8],
    decoder_model: &[u8],
    shape: Shape,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let (decoder_fields, decoder_graph) = graph(decoder_model)?;
    let (encoder_fields, encoder_graph) = graph(encoder_model)?;
    let decoder_bytes = &decoder_model[decoder_graph.body.0..decoder_graph.body.1];
    let encoder_bytes = &encoder_model[encoder_graph.body.0..encoder_graph.body.1];
    let (decoder, moved) = decoder(decoder_bytes, shape.layers)?;
    let encoder = encoder(encoder_bytes, moved, shape)?;
    Ok((
        with_graph(
            encoder_model,
            &encoder_fields,
            encoder_graph,
            &encoder.write(),
        ),
        with_graph(
            decoder_model,
            &decoder_fields,
            decoder_graph,
            &decoder.write(),
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY: Shape = Shape {
        mel_bands: 2,
        layers: 1,
        heads: 2,
        width: 4,
        shift: 0,
    };

    /// A tensor of one 16-bit number.
    fn narrow(name: &str) -> Vec<u8> {
        let mut out = Vec::new();
        put_int(&mut out, 1, 1);
        put_int(&mut out, 2, FLOAT16);
        put_bytes(&mut out, 8, name.as_bytes());
        put_bytes(&mut out, 9, &[0, 60]);
        out
    }

    fn model(nodes: &[Vec<u8>], tensors: &[&str], inputs: &[&str], outputs: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        put_int(&mut out, 1, 8);
        put_bytes(&mut out, 7, &body(nodes, tensors, inputs, outputs));
        out
    }

    fn body(nodes: &[Vec<u8>], tensors: &[&str], inputs: &[&str], outputs: &[&str]) -> Vec<u8> {
        let values = |names: &[&str]| names.iter().map(|n| value(n, None).into()).collect();
        Parts {
            nodes: nodes.iter().map(|node| node.into()).collect(),
            tensors: tensors.iter().map(|name| narrow(name).into()).collect(),
            inputs: values(inputs),
            outputs: values(outputs),
            name: b"g",
        }
        .write()
    }

    fn encoder_model() -> Vec<u8> {
        let read = new_node("Conv", &["input_features"], "last", &[]);
        model(&[read], &[], &["input_features"], &["last"])
    }

    /// One layer with everything that `arrange` changes, wired up like the exported model.
    fn decoder_model() -> Vec<u8> {
        let (key, looked) = ("present.0.encoder.key", "present.0.encoder.value");
        let results = ["scores", key, looked];
        let first = body(
            &[
                new_node("MatMul", &[HIDDEN, "key_weight"], "key", &[]),
                new_node("Reshape", &["key", "heads"], "key_split", &[]),
                new_node("Transpose", &["key_split"], key, &[]),
                new_node("MatMul", &[HIDDEN, "value_weight"], "value", &[]),
                new_node("Reshape", &["value", "heads"], "value_split", &[]),
                new_node("Transpose", &["value_split"], looked, &[]),
                new_node("Attention", &["word", key, looked], "state", &[]),
                new_node("Transpose", &[TABLE], TRANSPOSED, &[]),
                new_node("MatMul", &["state", TRANSPOSED], "scores", &[]),
            ],
            &["value_weight"],
            &[],
            &results,
        );
        // Here "key" is something else, and has to stay.
        let (past, before) = (
            "past_key_values.0.encoder.key",
            "past_key_values.0.encoder.value",
        );
        let next = body(
            &[
                new_node("MatMul", &["word", "query_weight"], "key", &[]),
                new_node("Attention", &["key", past, before], "state", &[]),
                new_node("Transpose", &[TABLE], TRANSPOSED, &[]),
                new_node("MatMul", &["state", TRANSPOSED], "scores", &[]),
                new_node("Identity", &[past], key, &[]),
                new_node("Identity", &[before], looked, &[]),
            ],
            &["query_weight"],
            &[],
            &results,
        );
        let mut choice = Vec::new();
        put_bytes(&mut choice, 1, b"use_cache_branch");
        for output in ["scores_16", "key_16", "value_16"] {
            put_bytes(&mut choice, 2, output.as_bytes());
        }
        put_bytes(&mut choice, 4, b"If");
        for (name, graph) in [("then_branch", next), ("else_branch", first)] {
            let mut attribute = Vec::new();
            put_bytes(&mut attribute, 1, name.as_bytes());
            put_bytes(&mut attribute, 6, &graph);
            put_int(&mut attribute, 20, 5);
            put_bytes(&mut choice, 5, &attribute);
        }
        model(
            &[
                new_node("Gather", &[TABLE, "input_ids"], "word", &[]),
                choice,
                cast("scores_16", "logits", FLOAT),
                cast("key_16", key, FLOAT),
                cast("value_16", looked, FLOAT),
            ],
            &[TABLE, "key_weight"],
            &["input_ids", HIDDEN, "use_cache_branch", past, before],
            &["logits", key, looked],
        )
    }

    /// Every node as "Op(inputs) -> outputs", then the tensors, inputs and outputs.
    fn told(bytes: &[u8]) -> [Vec<String>; 4] {
        let parts = Parts::read(bytes).unwrap();
        let nodes = parts.nodes.iter().map(|bytes| {
            let n = node(bytes).unwrap();
            format!(
                "{}({}) -> {}",
                n.op,
                n.inputs.join(", "),
                n.outputs.join(", ")
            )
        });
        let values = |list: &[Cow<[u8]>]| {
            list.iter()
                .map(|bytes| value_name(bytes).unwrap().to_string())
                .collect()
        };
        let tensors = parts.tensors.iter();
        [
            nodes.collect(),
            tensors
                .map(|bytes| tensor(bytes).unwrap().0.to_string())
                .collect(),
            values(&parts.inputs),
            values(&parts.outputs),
        ]
    }

    fn graph_of(model: &[u8]) -> &[u8] {
        let (_, field) = graph(model).unwrap();
        &model[field.body.0..field.body.1]
    }

    #[test]
    fn the_encoder_makes_the_lookups() {
        let (encoder, _) = arrange(&encoder_model(), &decoder_model(), TINY).unwrap();
        let [nodes, tensors, inputs, outputs] = told(graph_of(&encoder));
        assert_eq!(
            nodes,
            [
                "Conv(input_features) -> last",
                "MatMul(last, key_weight) -> key",
                "MatMul(last, value_weight) -> value",
                "Reshape(key, lilyzono_heads) -> 0.encoder.key_split",
                "Transpose(0.encoder.key_split) -> 0.encoder.key_turned",
                "Cast(0.encoder.key_turned) -> 0.encoder.key",
                "Reshape(value, lilyzono_heads) -> 0.encoder.value_split",
                "Transpose(0.encoder.value_split) -> 0.encoder.value_turned",
                "Cast(0.encoder.value_turned) -> 0.encoder.value",
            ]
        );
        // One of the weights was in the branch, the other outside it.
        assert_eq!(tensors, ["key_weight", "value_weight", "lilyzono_heads"]);
        assert_eq!(inputs, ["input_features"]);
        assert_eq!(outputs, ["0.encoder.key", "0.encoder.value"]);
    }

    #[test]
    fn the_decoder_takes_them_in_both_branches() {
        let (_, decoder) = arrange(&encoder_model(), &decoder_model(), TINY).unwrap();
        let main = graph_of(&decoder);
        let [nodes, tensors, inputs, outputs] = told(main);
        assert_eq!(
            nodes,
            [
                format!("Cast({TABLE}_16) -> {TABLE}"),
                format!("Transpose({TABLE}) -> {WIDE}"),
                format!("Gather({TABLE}, input_ids) -> word"),
                "If(use_cache_branch) -> scores_16".into(),
                "Identity(scores_16) -> logits".into(),
            ]
        );
        assert_eq!(tensors, [format!("{TABLE}_16")]);
        let (past, before) = (
            "past_key_values.0.encoder.key",
            "past_key_values.0.encoder.value",
        );
        assert_eq!(inputs, ["input_ids", "use_cache_branch", past, before]);
        assert_eq!(outputs, ["logits"]);

        let mut branches = Vec::new();
        let parts = Parts::read(main).unwrap();
        let choice = parts
            .nodes
            .iter()
            .find(|bytes| node(bytes).unwrap().op == "If");
        with_branches(choice.unwrap(), |name, body| {
            branches.push((name.to_string(), told(body)));
            Ok(Vec::new())
        })
        .unwrap();
        let [
            (next, [nodes, tensors, _, outputs]),
            (first, [first_nodes, first_tensors, ..]),
        ] = &branches[..]
        else {
            panic!("{branches:?}");
        };
        assert_eq!(
            (next.as_str(), first.as_str()),
            ("then_branch", "else_branch")
        );
        assert_eq!(
            nodes[..],
            [
                "Cast(query_weight_16) -> query_weight".to_string(),
                "MatMul(word, query_weight) -> key".into(),
                format!("Attention(key, {past}, {before}) -> state"),
                format!("MatMul(state, {WIDE}) -> scores"),
            ]
        );
        assert_eq!(tensors[..], ["query_weight_16"]);
        assert_eq!(outputs[..], ["scores"]);
        assert_eq!(
            first_nodes[..],
            [
                format!("Attention(word, {past}, {before}) -> state"),
                format!("MatMul(state, {WIDE}) -> scores"),
            ]
        );
        assert!(first_tensors.is_empty());
    }

    #[test]
    fn other_models_are_refused() {
        let encoder = encoder_model();
        let error = |decoder: &[u8], shape| arrange(&encoder, decoder, shape).unwrap_err();
        assert_eq!(error(&encoder, TINY), "The speech decoder has no branches");
        let two = Shape { layers: 2, ..TINY };
        assert_eq!(
            error(&decoder_model(), two),
            "The speech decoder does not make 1.encoder.key"
        );
        // One that was arranged already.
        let (_, arranged) = arrange(&encoder, &decoder_model(), TINY).unwrap();
        assert_eq!(
            error(&arranged, TINY),
            "The speech decoder does not make 0.encoder.key"
        );
        assert!(arrange(&[], &decoder_model(), TINY).is_err());
    }
}

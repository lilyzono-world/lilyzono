//! Minimal protobuf reading and writing for the ONNX graph edits the engine
//! makes before loading a model (see lama_dml.rs and highres_ov.rs).

/// One field of a protobuf message: its number, wire type and the byte range
/// of the whole field (tag included) and of its payload.
#[derive(Clone, Copy)]
pub(crate) struct Raw {
    pub number: u64,
    pub wire: u64,
    pub whole: (usize, usize),
    pub body: (usize, usize),
}

pub(crate) fn varint(bytes: &[u8], cursor: &mut usize) -> Result<u64, String> {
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

pub(crate) fn parse(bytes: &[u8]) -> Result<Vec<Raw>, String> {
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

pub(crate) fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 128 {
        out.push((value as u8 & 127) | 128);
        value >>= 7;
    }
    out.push(value as u8);
}

pub(crate) fn put_bytes(out: &mut Vec<u8>, number: u64, body: &[u8]) {
    put_varint(out, number << 3 | 2);
    put_varint(out, body.len() as u64);
    out.extend_from_slice(body);
}

pub(crate) fn put_int(out: &mut Vec<u8>, number: u64, value: u64) {
    put_varint(out, number << 3);
    put_varint(out, value);
}

pub(crate) struct Node<'a> {
    pub inputs: Vec<&'a str>,
    pub outputs: Vec<&'a str>,
    pub name: &'a str,
    pub op: &'a str,
}

pub(crate) fn node(bytes: &[u8]) -> Result<Node<'_>, String> {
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

/// The bytes of the model's GraphProto, and the model's top-level fields.
pub(crate) fn graph(model: &[u8]) -> Result<(Vec<Raw>, Raw), String> {
    let fields = parse(model)?;
    let graph = *fields
        .iter()
        .find(|f| f.number == 7 && f.wire == 2)
        .ok_or("ONNX model has no graph")?;
    Ok((fields, graph))
}

/// The model with its graph replaced by `graph_bytes`.
pub(crate) fn with_graph(model: &[u8], fields: &[Raw], graph: Raw, graph_bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(model.len() + graph_bytes.len());
    for field in fields {
        if field.whole == graph.whole {
            put_bytes(&mut out, 7, graph_bytes);
        } else {
            out.extend_from_slice(&model[field.whole.0..field.whole.1]);
        }
    }
    out
}

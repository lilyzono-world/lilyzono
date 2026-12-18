//! The published LaMa Manga graph declares 512 x 512 inputs, but every layer
//! derives its spatial size from the tensors it receives. Studio feeds windows
//! of other sizes, so the input height and width become named dimensions. Each
//! edit keeps the protobuf byte length, the same as `allowLamaWindows` in
//! frontend/local-typeset/lama-shape.ts.

#[derive(Clone, Copy)]
struct Field {
    number: u64,
    start: usize,
    end: usize,
}

fn varint(bytes: &[u8], cursor: &mut usize, last: usize) -> Result<u64, String> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        if *cursor >= last {
            break;
        }
        let byte = bytes[*cursor];
        *cursor += 1;
        value |= u64::from(byte & 127) << shift;
        if byte < 128 {
            return Ok(value);
        }
    }
    Err("Invalid ONNX field".into())
}

/// Length-delimited fields directly inside `bytes[first..last]`.
fn fields(bytes: &[u8], first: usize, last: usize) -> Result<Vec<Field>, String> {
    let mut entries = Vec::new();
    let mut cursor = first;
    while cursor < last {
        let tag = varint(bytes, &mut cursor, last)?;
        match tag % 8 {
            0 => {
                varint(bytes, &mut cursor, last)?;
            }
            1 => cursor += 8,
            5 => cursor += 4,
            2 => {
                let count = usize::try_from(varint(bytes, &mut cursor, last)?)
                    .map_err(|_| "Truncated ONNX model")?;
                let start = cursor;
                cursor = cursor.checked_add(count).ok_or("Truncated ONNX model")?;
                if cursor > last {
                    return Err("Truncated ONNX model".into());
                }
                entries.push(Field {
                    number: tag / 8,
                    start,
                    end: cursor,
                });
            }
            _ => return Err("Unsupported ONNX field".into()),
        }
    }
    if cursor > last {
        return Err("Truncated ONNX model".into());
    }
    Ok(entries)
}

fn members(bytes: &[u8], part: Field, number: u64) -> Result<Vec<Field>, String> {
    Ok(fields(bytes, part.start, part.end)?
        .into_iter()
        .filter(|f| f.number == number)
        .collect())
}

fn first(bytes: &[u8], part: Field, number: u64) -> Result<Field, String> {
    members(bytes, part, number)?
        .into_iter()
        .next()
        .ok_or_else(|| "Unexpected LaMa graph".to_string())
}

/// ValueInfoProto.type.tensor_type.shape.dim
fn dims(bytes: &[u8], value: Field) -> Result<Vec<Field>, String> {
    let kind = first(bytes, value, 2)?;
    let tensor = first(bytes, kind, 1)?;
    let shape = first(bytes, tensor, 2)?;
    members(bytes, shape, 1)
}

pub fn allow_lama_windows(bytes: &mut [u8]) -> Result<(), String> {
    let whole = Field {
        number: 0,
        start: 0,
        end: bytes.len(),
    };
    let graph = first(bytes, whole, 7)?;
    let inputs = members(bytes, graph, 11)?;
    let outputs = members(bytes, graph, 12)?;
    if inputs.len() != 2 || outputs.len() != 1 {
        return Err("Unexpected LaMa input/output".into());
    }
    let mut edits: Vec<(usize, Vec<u8>)> = Vec::new();
    for input in inputs {
        let axes = dims(bytes, input)?;
        if axes.len() != 4 {
            return Err("Unexpected LaMa input rank".into());
        }
        for (offset, axis) in axes[2..].iter().enumerate() {
            if bytes[axis.start..axis.end] != [8, 128, 4] {
                return Err("Unexpected LaMa input dimensions".into());
            }
            edits.push((
                axis.start,
                vec![18, 1, if offset == 0 { b'H' } else { b'W' }],
            ));
        }
    }
    let height = dims(bytes, outputs[0])?
        .get(2)
        .copied()
        .ok_or("Unexpected LaMa output dimensions")?;
    if bytes[height.start..height.end] != *b"\x12\x05batch" {
        return Err("Unexpected LaMa output dimensions".into());
    }
    edits.push((height.start + 2, b"img_h".to_vec()));
    for (start, value) in edits {
        bytes[start..start + value.len()].copy_from_slice(&value);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(number: u64, body: &[u8]) -> Vec<u8> {
        let mut out = vec![(number << 3 | 2) as u8, body.len() as u8];
        out.extend_from_slice(body);
        out
    }

    fn dim_value(value: &[u8]) -> Vec<u8> {
        message(1, value)
    }

    /// ValueInfoProto with name and a rank-4 float tensor of the given dims.
    fn value_info(name: &str, dims: &[Vec<u8>]) -> Vec<u8> {
        let shape: Vec<u8> = dims.iter().flatten().copied().collect();
        let tensor = [vec![8, 1], message(2, &shape)].concat();
        let kind = message(1, &tensor);
        [message(1, name.as_bytes()), message(2, &kind)].concat()
    }

    fn graph() -> Vec<u8> {
        let batch = dim_value(b"\x12\x05batch");
        let three = dim_value(&[8, 3]);
        let one = dim_value(&[8, 1]);
        let side = dim_value(&[8, 128, 4]);
        let image = value_info(
            "image",
            &[batch.clone(), three.clone(), side.clone(), side.clone()],
        );
        let mask = value_info("mask", &[batch.clone(), one, side.clone(), side.clone()]);
        let output = value_info("output", &[batch.clone(), three, batch.clone(), side]);
        let body = [
            message(11, &image),
            message(11, &mask),
            message(12, &output),
        ]
        .concat();
        [vec![8, 7], message(7, &body)].concat()
    }

    #[test]
    fn input_sides_become_named_and_length_is_kept() {
        let mut bytes = graph();
        let before = bytes.len();
        allow_lama_windows(&mut bytes).unwrap();
        assert_eq!(bytes.len(), before);
        let text = String::from_utf8_lossy(&bytes);
        assert_eq!(text.matches("img_h").count(), 1);
        assert_eq!(bytes.windows(3).filter(|w| *w == [18, 1, b'H']).count(), 2);
        assert_eq!(bytes.windows(3).filter(|w| *w == [18, 1, b'W']).count(), 2);
        // A second pass refuses: the graph is no longer the pinned one.
        assert!(allow_lama_windows(&mut bytes).is_err());
    }

    #[test]
    fn other_graphs_are_refused() {
        assert!(allow_lama_windows(&mut [0x3a, 0x02, 0x5a, 0x00]).is_err());
        assert!(allow_lama_windows(&mut []).is_err());
    }
}

//! OpenVINO's CPU plugin computes HighRes wrongly: when it fuses the first
//! decoder layer's self-attention (MatMul -> Softmax -> MatMul, Q/K/V of
//! [1, 8, 300, 32]) the output becomes garbage (values near 1e16) and every
//! detection after it is wrong (IoU 0.08 against ONNX Runtime's CPU kernels).
//! Declaring that Softmax's output as a graph output keeps OpenVINO from
//! fusing it; the graph and weights are otherwise unchanged and the extra
//! output (2.9 MB) is ignored. Measured on an i7-13650HX: 18.8 s per page,
//! IoU 0.9997-1.0 against the CPU reference on three pages.

use crate::onnx_edit::{graph, node, parse, put_bytes, put_int, with_graph};

pub const ATTENTION_SOFTMAX: &str = "/transformer/decoder/layers.0/self_attn/Softmax_output_0";
const SHAPE: [u64; 4] = [1, 8, 300, 300];

/// Adds `tensor` (float, `dims`) to the graph outputs. Fails when no node
/// produces it.
pub fn expose(model: &[u8], tensor: &str, dims: &[u64]) -> Result<Vec<u8>, String> {
    let (fields, graph_field) = graph(model)?;
    let body = &model[graph_field.body.0..graph_field.body.1];
    let produced = parse(body)?
        .iter()
        .filter(|f| f.number == 1 && f.wire == 2)
        .try_fold(false, |found, f| {
            Ok::<_, String>(found || node(&body[f.body.0..f.body.1])?.outputs.contains(&tensor))
        })?;
    if !produced {
        return Err(format!("{tensor} is not in this graph"));
    }
    // ValueInfoProto { name, type: TypeProto { tensor_type: { elem_type: FLOAT, shape } } }
    let mut shape = Vec::new();
    for &d in dims {
        let mut dim = Vec::new();
        put_int(&mut dim, 1, d);
        put_bytes(&mut shape, 1, &dim);
    }
    let mut tensor_type = Vec::new();
    put_int(&mut tensor_type, 1, 1);
    put_bytes(&mut tensor_type, 2, &shape);
    let mut kind = Vec::new();
    put_bytes(&mut kind, 1, &tensor_type);
    let mut value = Vec::new();
    put_bytes(&mut value, 1, tensor.as_bytes());
    put_bytes(&mut value, 2, &kind);
    let mut new_graph = body.to_vec();
    put_bytes(&mut new_graph, 12, &value);
    Ok(with_graph(model, &fields, graph_field, &new_graph))
}

/// The HighRes model prepared for OpenVINO.
pub fn for_openvino(model: &[u8]) -> Result<Vec<u8>, String> {
    expose(model, ATTENTION_SOFTMAX, &SHAPE)
}

#[cfg(test)]
mod tests {
    use super::*;

    const STANDIN: &[u8] = include_bytes!("../tests/fixtures/matmul5d-standin.onnx");

    #[test]
    fn an_inner_tensor_becomes_an_output() {
        let out = expose(STANDIN, "cos_out", &[4, 4]).unwrap();
        let (_, g) = graph(&out).unwrap();
        let body = &out[g.body.0..g.body.1];
        let outputs = parse(body)
            .unwrap()
            .into_iter()
            .filter(|f| f.number == 12)
            .count();
        assert_eq!(outputs, 3);
        assert!(expose(STANDIN, "nothing", &[1]).is_err());
        assert!(for_openvino(STANDIN).is_err());
    }
}

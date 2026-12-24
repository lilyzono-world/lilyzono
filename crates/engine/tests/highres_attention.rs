//! MultiHeadAttention in place of the exported blocks must not change any
//! value. The stand-in has the names and the shape of two backbone layers, with
//! 2 heads of 4 numbers: one layer on 4 windows of 10 tokens, one on all 40.
//! Runs the graphs on the CPU when LILYZONO_TEST_ORT points to an ONNX Runtime
//! library.

use lilyzono_engine::highres_attention::{Backbone, HIGHRES, Layer, rewrite};
use ort::{session::Session, value::TensorRef};

const STANDIN: &[u8] = include_bytes!("fixtures/attention-standin.onnx");

fn standin(tokens: usize) -> Backbone<'static> {
    let kinds = vec![
        Layer {
            exported_blocks: 4,
            batch: 4,
            tokens: 10,
        },
        Layer {
            exported_blocks: 14,
            batch: 1,
            tokens,
        },
    ];
    Backbone {
        layers: 2,
        heads: 2,
        head_size: 4,
        kinds: kinds.leak(),
        ..HIGHRES
    }
}

fn run(env: &ort::environment::Environment, model: &[u8], x: &[f32]) -> Vec<f32> {
    let mut session = Session::builder(env)
        .unwrap()
        .commit_from_memory(model)
        .unwrap();
    let x = TensorRef::from_array_view(([4usize, 10, 8], x)).unwrap();
    let outputs = session.run(ort::inputs!["x" => x]).unwrap();
    outputs["y"].try_extract_tensor::<f32>().unwrap().1.to_vec()
}

fn count(model: &[u8], op: &str) -> usize {
    // An op type is written once for each node, after its length.
    let written = [&[0x22, op.len() as u8], op.as_bytes()].concat();
    model
        .windows(written.len())
        .filter(|bytes| *bytes == written)
        .count()
}

#[test]
fn blocks_become_attention_nodes_with_the_same_output() {
    let whole = rewrite(STANDIN, &standin(40), usize::MAX).unwrap();
    let blocks = rewrite(STANDIN, &standin(40), 6).unwrap();
    assert_eq!(count(STANDIN, "Softmax"), 18);
    assert_eq!(count(&whole, "MultiHeadAttention"), 2);
    // 10 tokens are two blocks of up to 6, 40 are seven.
    assert_eq!(count(&blocks, "MultiHeadAttention"), 9);
    for model in [&whole, &blocks] {
        assert_eq!(count(model, "Softmax") + count(model, "MatMul"), 0);
    }
    assert!(rewrite(STANDIN, &HIGHRES, 512).is_err());

    let Some(runtime) = std::env::var_os("LILYZONO_TEST_ORT") else {
        eprintln!("LILYZONO_TEST_ORT is not set; skipping the runtime comparison");
        return;
    };
    let env = ort::init_from(runtime)
        .unwrap()
        .with_name("test")
        .build()
        .unwrap();
    let x: Vec<f32> = (0..320).map(|i| (i as f32 * 0.73).sin() * 2.0).collect();
    let before = run(&env, STANDIN, &x);
    assert_eq!(before.len(), 320);
    for model in [&whole, &blocks] {
        for (a, b) in before.iter().zip(run(&env, model, &x)) {
            assert!((a - b).abs() < 1e-5, "{a} vs {b}");
        }
    }
}

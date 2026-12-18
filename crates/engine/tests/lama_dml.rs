//! The DirectML rewrite of LaMa's DFT MatMuls must not change any value.
//! Runs both graphs on the CPU when LILYZONO_TEST_ORT points to an ONNX
//! Runtime library.

use lilyzono_engine::lama_dml::rewrite_dft_matmuls;
use ort::{session::Session, value::TensorRef};

const STANDIN: &[u8] = include_bytes!("fixtures/matmul5d-standin.onnx");

fn run(env: &ort::environment::Environment, model: &[u8], a: &[f32], b: &[f32]) -> Vec<Vec<f32>> {
    let mut session = Session::builder(env)
        .unwrap()
        .commit_from_memory(model)
        .unwrap();
    let a = TensorRef::from_array_view(([4usize, 4], a)).unwrap();
    let b = TensorRef::from_array_view(([1usize, 2, 3, 4], b)).unwrap();
    let outputs = session.run(ort::inputs!["a" => a, "b" => b]).unwrap();
    ["y", "m0"]
        .iter()
        .map(|name| {
            outputs[*name]
                .try_extract_tensor::<f32>()
                .unwrap()
                .1
                .to_vec()
        })
        .collect()
}

#[test]
fn rewritten_graph_gives_the_same_output() {
    let (rewritten, count) = rewrite_dft_matmuls(STANDIN).unwrap();
    assert_eq!(count, 2);
    let Some(runtime) = std::env::var_os("LILYZONO_TEST_ORT") else {
        eprintln!("LILYZONO_TEST_ORT is not set; skipping the runtime comparison");
        return;
    };
    let env = ort::init_from(runtime)
        .unwrap()
        .with_name("test")
        .build()
        .unwrap();
    let a: Vec<f32> = (0..16).map(|i| i as f32 * 0.37).collect();
    let b: Vec<f32> = (0..24).map(|i| (i as f32 * 0.11).sin()).collect();
    let before = run(&env, STANDIN, &a, &b);
    let after = run(&env, &rewritten, &a, &b);
    assert_eq!(before[0].len(), 24);
    for (x, y) in before.iter().flatten().zip(after.iter().flatten()) {
        assert!((x - y).abs() < 1e-5, "{x} vs {y}");
    }
}

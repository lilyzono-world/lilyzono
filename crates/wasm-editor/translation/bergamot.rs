use super::glossary;
use serde_json::{Value, json};
use std::collections::HashMap;

// Mozilla Remote Settings release attachments. File hashes and sizes are pinned with the models.
pub fn models() -> Value {
    json!([
        { "from": "ja", "to": "en", "folder": "models/ja-en/cjk_retrain_base-memory_NLRJLD_pQFyrvgKtbie2nA/exported/", "files": {
            "model": ["model.jaen.intgemm.alphas.bin.gz", "3a603e20bfe1be86071913f9e23ab5129075bc0a8490151020ac4821e4f17302", 43977787],
            "shortlist": ["lex.50.50.jaen.s2t.bin.gz", "525f412f0d210536c2933c78ae395fa0bf2b5ee6cc5dda61ebc2e79410ebaee4", 9348172],
            "vocab": ["vocab.jaen.spm.gz", "5cb217758bae05877bb3f0c2f612e4e7c1e4cb03c10db11f4a47098d7ae62919", 1443222]
        } },
        { "from": "en", "to": "vi", "folder": "models/en-vi/test_prompsit_Ep8JhBQ3QRizDT91JVy8KQ/exported/", "files": {
            "model": ["model.envi.intgemm.alphas.bin.gz", "04fa6044593a404c2aa02b3096f203880852df6f8f41e5eb966ed9f2b4366737", 31561787],
            "shortlist": ["lex.50.50.envi.s2t.bin.gz", "18116817fcd3d24dcdfd97cb57e9e60472800dae3b8a007f6f36d61d645f699c", 4597684],
            "vocab": ["vocab.envi.spm.gz", "76daa9a49e393e50c865c889290e4dc36e9453e5e1ec9df7b9f3bc39ea782537", 785200]
        } }
    ])
}

pub fn plan(input: &Value) -> Option<Value> {
    let target = input["language"].as_str()?;
    if !matches!(target, "en" | "vi") {
        return None;
    }
    let terms = glossary::terms(input["instructions"].as_str().unwrap_or_default());
    let mut texts = Vec::new();
    let mut indexes = HashMap::new();
    let rows: Option<Vec<_>> = input["texts"]
        .as_array()?
        .iter()
        .map(|source| {
            let text = source.as_str()?;
            Some(
                glossary::segments(text, &terms)
                    .into_iter()
                    .map(|(value, fixed)| {
                        if fixed || !value.chars().any(|ch| ch.is_alphanumeric()) {
                            json!(value)
                        } else {
                            let index = *indexes.entry(value).or_insert_with(|| {
                                texts.push(value);
                                texts.len() - 1
                            });
                            json!(index)
                        }
                    })
                    .collect::<Vec<_>>(),
            )
        })
        .collect();
    Some(json!({"from": "ja", "to": target, "texts": texts, "rows": rows?}))
}

pub fn finish(input: &Value) -> Option<Value> {
    let translated = input["translated"].as_array()?;
    let rows: Option<Vec<_>> = input["rows"]
        .as_array()?
        .iter()
        .map(|row| {
            let mut result = String::new();
            for piece in row.as_array()? {
                let text = if let Some(fixed) = piece.as_str() {
                    fixed
                } else {
                    let index = usize::try_from(piece.as_u64()?).ok()?;
                    translated.get(index)?.as_str()?.trim()
                };
                if text.is_empty() {
                    return None;
                }
                if !result.is_empty()
                    && !text.starts_with(|c: char| ",.!?;:。！？、)]…".contains(c))
                    && !result.ends_with(|c: char| "([/-".contains(c))
                {
                    result.push(' ');
                }
                result.push_str(text);
            }
            Some(result)
        })
        .collect();
    Some(json!(rows?))
}

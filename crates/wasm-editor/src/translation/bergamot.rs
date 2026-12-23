use serde_json::{Value, json};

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

# tinyasr

Speech recognition for LilyDive, by dkaraush: <https://github.com/dkaraush/tinyasr>, Apache License 2.0 ([LICENSE](LICENSE)).

`src/` and `LICENSE` are unchanged copies from commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` of 29 December 2026. `Cargo.toml` is shortened.

It is copied here because version 0.1.0 on crates.io is older and under GPL-3.0, and because a Cargo git dependency would download the whole repository with its models, about 2 GB. Replace this folder with the crate once a newer version under Apache-2.0 is published.

The models are not stored here. `desktop/speech/files.json` pins those that come with the app, and `crates/engine/src/speech/models.rs` the others.

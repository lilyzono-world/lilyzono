# Contributing to Lilyzono Core

Use a feature branch and keep pull requests focused on the image engine or its standalone example. For problems with the full Studio, please identify whether the problem also occurs in the local demo.

1. Follow the [build instructions](README.md#try-it-locally). Run `npm run typecheck`, `npm run build`, `npm test` and `cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml`.
2. Include a small regression test for behavior changes. Prefer generated masks and synthetic geometry over scans. Never commit user images, credentials, font files, model weights, dependency directories or build artifacts.
3. For a GPU regression, report the browser version, OS, adapter and image dimensions. Compare **CPU only** and automatic mode. Distinguish first download, cache hits and actual inference. Do not assume that a requested adapter was granted.
4. Preserve upstream notices. Code contributions must be compatible with the project's MIT license. Any new model must have a pinned source, license information and a documented download path.

Technical invariants: keep detector coordinates in the original page's reference frame, mask edits confined to the selection, and the CPU path functional without WebGPU. Use full line bands (not just baseline width) when changing lettering.

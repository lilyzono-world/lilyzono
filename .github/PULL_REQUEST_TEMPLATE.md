## Summary

<!-- What does this change and why? Link the issue it closes, e.g. "Closes #12". -->

## Checks

- [ ] `npm run typecheck`
- [ ] `npm run build` and `npm test`
- [ ] `cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml` (Rust/WASM changes)
- [ ] `cargo test --locked --manifest-path desktop/Cargo.toml --release` (desktop changes)
- [ ] Added or updated a regression test for behavior changes
- [ ] Updated `CHANGELOG.md` under **Unreleased** for user-visible changes
- [ ] No fonts, model weights, user images, credentials or build output committed

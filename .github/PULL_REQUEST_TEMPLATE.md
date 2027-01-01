## Summary

<!-- What does this change and why? Link the issue it closes, e.g. "Closes #12". -->

## Checks

- [ ] `npm run typecheck`
- [ ] `npm run build` and `npm test`
- [ ] `cargo test --locked --workspace`, or `-p <crate>` (Rust changes)
- [ ] `cargo test --locked --release -p lilyzono-desktop` (Windows app changes)
- [ ] Added or updated a regression test for behavior changes
- [ ] For user-visible changes, added a unique `changes/<topic>.<kind>.md` and ran `npm run notes`. Only release PRs edit `CHANGELOG.md`.
- [ ] No fonts, model weights, user images, credentials or build output committed

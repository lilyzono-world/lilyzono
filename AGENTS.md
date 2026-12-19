# Working on Lilyzono

Rules that hold however the code is arranged. Where files live, commands and crate names are in [CONTRIBUTING.md](CONTRIBUTING.md), [docs/architecture/repository-layout.md](docs/architecture/repository-layout.md) and each crate's README.

## Where code goes

- Rust does the work; TypeScript shows it. Image processing, detection and OCR post-processing, cleanup, lettering, project state and file formats belong in Rust crates. TypeScript in `frontend/` draws the interface, handles input and moves data to and from the core.
- Processing that both the web Studio and the Windows app need goes in `crates/pipeline`, as plain functions over pixels and model outputs: no browser, file system or model runtime in it. `crates/wasm-editor` and `crates/engine` only carry data across their boundaries.
- Do not add processing in TypeScript. When a change touches processing still written in TypeScript, move that part to Rust in the same change or in the one before it.
- The web Studio is served from the website and updates on every push to `main`; the Windows app carries its own copy of Studio (`studio.pack`) and updates when it is released. Apps up to v0.8.0 open the website, so Studio there must keep working with their engine. Check what the engine reports in `/status` before using a new route, and keep the older route until releases no longer need it.

## Moving code to Rust

- A port gives the same results as the code it replaces. Before deleting the old code, compare both on the same inputs (boxes, scores, order and every mask pixel) and say in the pull request what was compared and how much.
- Keep the arithmetic: if the old code worked in f64, so does the port. Where results depend on an algorithm's details, such as JavaScript's sort with an inconsistent comparison, reproduce them and say why next to the code.
- Ports of upstream models and algorithms keep their names and order traceable to a pinned upstream commit. Note each deliberate difference beside the code it affects.
- Port the old tests with the code. Keep a TypeScript test only for what still happens in TypeScript, such as the values crossing the WASM boundary.

## Changes

- One topic per pull request. Do not mix a feature with unrelated cleanup.
- Remove what a change replaces: no aliases, stubs or flags kept for code that no longer calls them. The engine routes older apps still use are the exception above.
- Invalid model output or input fails with an error the user can act on; it is not patched over with defaults.
- Prefer a well-known crate to hand-written code. Keep `unsafe` and FFI at the WASM and engine boundaries.

## Interface and text

- Text a user sees goes through `frontend/i18n.ts`, in Vietnamese and English.
- Write documentation, changelog entries, commit messages and pull requests plainly: what changed, why, and how it was checked, with numbers where there are any. No marketing tone, no emoji, no promises nobody made.

## Checking

- Run the checks for what you changed, not everything. Commands are in CONTRIBUTING.md.
- Speed claims name the device, the page size, the time before and after, and whether the output changed.
- A change to the interface needs a screenshot of the changed state.
- A green CI run is not proof the change is right; say what else was checked.

## Commits and releases

- Commits and pull requests are signed by the people who made them. Do not add an AI assistant as an author or co-author.
- Never commit model weights, fonts without an open license, user images, credentials or build output.
- Merge into `main` only with green CI. A `vX.Y.Z` tag releases the Windows app; tag only what has been tested in the app.

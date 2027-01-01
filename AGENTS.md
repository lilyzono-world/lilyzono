# Working on Lilyzono

This repository develops and releases **only the Lilyzono Windows app**. The website link in the README is for reference. Do not develop or deploy the website from this repository.

Rules that hold however the code is arranged. Where files live, commands and crate names are in [CONTRIBUTING.md](CONTRIBUTING.md), [docs/architecture/repository-layout.en.md](docs/architecture/repository-layout.en.md) and each crate's README.

## Where code goes

- Rust does the work; TypeScript shows it. Image processing, detection and OCR post-processing, cleanup, lettering, project state and file formats belong in Rust crates. TypeScript in `frontend/` draws the interface, handles input and moves data to and from the core.
- Processing shared by Studio's WASM code and the native Windows engine goes in `crates/pipeline`, as plain functions over pixels and model outputs: no browser, file system or model runtime in it. `crates/wasm-editor` and `crates/engine` only carry data across their boundaries.
- Do not add processing in TypeScript. When a change touches processing still written in TypeScript, move that part to Rust in the same change or in the one before it.
- WebView2 loads Studio from the bundled `studio.pack`. TypeScript, CSS, WASM, `build:web` and browser tests support that embedded interface. A merge to `main` does not update installed apps.
- Check what the engine reports in `/status` before using a new route, and keep the older route until supported releases no longer need it.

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
- Verify interface changes in the Windows app and capture a screenshot of the changed state. Browser tests complement this check. If you could not run the app, say so.
- A green CI run is not proof the change is right; say what else was checked.

## Commits and releases

- For user-visible changes add a unique `changes/<topic>.<kind>.md` per PR and run `npm run notes`. See [changes/README.md](changes/README.md). Only release preparation edits `CHANGELOG.md`, using `npm run notes:release` after the version bump.
- Never commit model weights, fonts without an open license, user images, credentials or build output.
- Merge into `main` only with green CI. A `vX.Y.Z` tag releases the Windows app; tag only what has been tested in the app.

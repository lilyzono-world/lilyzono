# Release history

## Unreleased

- Project health files: issue and pull request templates, security policy, code of conduct and monthly Dependabot updates. `package.json` now reports the same version as the desktop release (0.4.0).

## [v0.4.0](https://github.com/lilyzono-world/lilyzono/tree/v0.4.0) — Lilyzono Desktop

- Windows x64 application written in Rust, using WebView2 to open the live Studio with a dedicated user profile. The Studio UI and model downloads require network access.
- Windows builds, tests and GitHub Releases for version tags, including a SHA-256 checksum. The accompanying Studio update was deployed at revision `3e81183`; the hosted UI can change independently.

## [v0.3.0](https://github.com/lilyzono-world/lilyzono/tree/v0.3.0) — Display lettering

- Detect large freestanding effects and titles independently of the dialogue preset. Prefer 000 ObelixPro TB and scale the white outline to the final size. Preserve explicit edits and balloon dialogue.

## [v0.2.0](https://github.com/lilyzono-world/lilyzono/tree/v0.2.0) — Canvas typesetting

- Studio glyph painting, local font loading, Vietnamese balloon fitting, PNG export, synthetic sample page and bilingual usage guides.

## [v0.1.0](https://github.com/lilyzono-world/lilyzono/tree/v0.1.0) — Open-source core

- Browser-based HighRes detection, mask inspection, WebGPU/CPU restoration and Rust/WASM layout.

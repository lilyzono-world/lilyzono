# Lilyzono

Một repo (MIT) cho cả Studio web (lilyzono.pages.dev), app Windows, backend Native và engine dùng chung. Quy tắc đóng góp và bất biến kỹ thuật: `CONTRIBUTING.md`. Bản đồ thư mục: `docs/architecture/repository-layout.md`.

## Sửa ở đâu
- `frontend/`: Studio + trình đọc (TS). `frontend/core/`: API engine công khai (detect/restore/typeset) cho `demo/`.
- `frontend/translation/`: HighRes (ONNX, WebGPU/CPU), OCR, các bộ dịch. `frontend/local-typeset/`: xóa chữ, LaMa, dàn chữ.
- `crates/pipeline/`: lõi xử lý dùng chung cho web và app; xử lý mới viết ở đây, không viết bằng TS. `crates/wasm-editor/`: lõi WASM của Studio, bọc `crates/pipeline` và giữ phần chưa chuyển. `crates/psd`, `crates/script-core`: PSD, đọc TXT/DOCX/XLSX.
- `server/src/`: máy chủ Rust, chế độ desktop, công cụ CLI. `desktop/`: app Windows tao+wry WebView2. `native/`: backend model, workspace riêng.
- `site/`: tệp tĩnh viết tay của website. `functions/`: Cloudflare Pages Functions. `docs/`: tài liệu, không phải website.
- Đầu ra build (`dist/`, `target/`, `build/`) bị gitignore; đừng đọc, đừng commit.

## Kiểm tra (chỉ chạy phần liên quan tới thay đổi)
```sh
npm run typecheck
npm run build                      # build:editor (WASM) + build:web → dist/site; cần trước npm test
npm test                           # node --test tests/*.test.cts; một file: node --test tests/<tên>.test.cts
cargo test --locked --manifest-path crates/pipeline/Cargo.toml
cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml
cargo test --locked --bin lilyzono-web
cargo test --locked --manifest-path desktop/Cargo.toml --release   # chỉ khi đổi desktop/
```

## Lưu ý
- Push lên `main` tự deploy website (`.github/workflows/deploy-web.yml`); tag `vX.Y.Z` phát hành app Windows.
- Repo `lilyzono-world/lilyzono-web` là bản lưu trữ cũ; không sửa ở đó.
- Không commit font không có giấy phép mở, model, ảnh người dùng hay file build.

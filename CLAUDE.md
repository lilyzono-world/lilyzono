# Lilyzono Core

Engine mã nguồn mở (MIT): phát hiện chữ HighRes, xóa chữ/khôi phục, dàn chữ, cộng vỏ desktop Windows. Studio đầy đủ, OCR và dịch nằm ở repo `lilyzono-world/lilyzono-web`, không ở đây. Quy tắc đóng góp và bất biến kỹ thuật: `CONTRIBUTING.md`.

## Sửa ở đâu
- `frontend/translation/`: phát hiện HighRes (ONNX, WebGPU/CPU) và worker layout.
- `frontend/local-typeset/`: xóa chữ, LaMa, dàn chữ (`manga-vi.ts`, `lettering*.ts`, `display-lettering.ts`).
- `crates/wasm-editor/`: lõi Rust→WASM (highres, balloon, lettering, cleanup_ops).
- `desktop/`: cửa sổ Rust tao+wry WebView2 mở Studio online. `demo/`: trang thử cục bộ.
- Đầu ra build (`dist/`, `target/`, `*.wasm`) bị gitignore; đừng đọc.

## Kiểm tra (chỉ chạy phần liên quan tới thay đổi)
```sh
npm run typecheck
npm run build                      # cần trước npm test khi đổi Rust/WASM
npm test                           # node --test tests/*.test.cjs; một file: node --test tests/<tên>.test.cjs
cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml
cargo test --locked --manifest-path desktop/Cargo.toml --release   # chỉ khi đổi desktop/
```

## Lưu ý
- Code ở đây là bản chép tay một phần của lilyzono-web và hai bên đã lệch nhau. Khi sửa một file có ở cả hai repo, so với bản bên kia trước.
- Không commit font, model, ảnh người dùng hay file build.

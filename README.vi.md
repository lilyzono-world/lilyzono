# Lilyzono

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

[English](README.md) · **Tiếng Việt**

[![Mở Lilyzono Web](docs/lilyzono-web.svg)](https://lilyzono.pages.dev/)

Lilyzono giúp đọc, dịch, xóa chữ và dàn chữ trên trang truyện bạn có quyền xử lý. Phát hiện chữ, phục hồi nền và dàn chữ chạy ngay trên máy bằng WebGPU hoặc WebAssembly; ảnh không bị gửi đi trừ khi bạn chọn bộ dịch trực tuyến.

| Dùng | Bạn có |
| --- | --- |
| **[Lilyzono Web](https://lilyzono.pages.dev/)** | Studio đầy đủ trên trình duyệt: đọc truyện, quét chương, OCR, dịch (Google, API Key riêng, Index-Translate 9B / Hy-MT3 trên máy, JVR Nhật → Việt), xóa chữ, dàn chữ, xuất PNG/PSD/ZIP. |
| **[App Windows](https://github.com/lilyzono-world/lilyzono/releases/latest)** | Cửa sổ Rust + WebView2 mở Studio với hồ sơ riêng và thông báo bản mới. Giải nén ZIP rồi chạy `Lilyzono.exe`. Xem [desktop/](desktop/README.md). |
| **[Engine](docs/engine.md)** | Các module phát hiện chữ, phục hồi nền và dàn chữ dưới dạng API trình duyệt, kèm trang demo. |

Bắt đầu với [hướng dẫn sử dụng](docs/guides/huong-dan-su-dung.md).

## Dựng từ mã nguồn

Cài Node.js 22.14 trở lên và Rust stable qua rustup. Trên Windows có thể dùng `npm.cmd`.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # engine WASM + website vào dist/site/
npm start            # http://127.0.0.1:4173/
```

`cargo run --release -- desktop` chạy bản build qua máy chủ Rust kèm cầu nối Photoshop. App Windows dựng bằng `cargo build --release --manifest-path desktop/Cargo.toml`.

Xem [bản đồ thư mục](docs/architecture/repository-layout.md) và [hướng dẫn đóng góp](CONTRIBUTING.md).

## Đóng góp

Báo lỗi hoặc góp ý qua [issue](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Lỗ hổng bảo mật xin báo riêng theo [chính sách bảo mật](SECURITY.md). Mọi người tham gia tuân theo [quy tắc ứng xử](CODE_OF_CONDUCT.md).

## Giấy phép

Mã do Lilyzono viết phát hành theo [MIT](LICENSE). Mã, model, font và nhãn hiệu bên thứ ba giữ điều khoản riêng: xem [NOTICE.md](NOTICE.md) và [site/licenses](site/licenses/). Dự án độc lập, không do NVIDIA hay nhà xuất bản nào bảo trợ. Chỉ xử lý tác phẩm bạn có quyền sử dụng.

# Lilyzono

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

**Tiếng Việt** · [English](README.en.md)

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Linux x64: [**.deb**](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.deb), [**.tar.gz**](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.tar.gz) · macOS 14 trở lên, chip Apple: [**.zip**](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-macOS-arm64.zip)

Lilyzono dùng để đọc, dịch, xóa chữ và dàn chữ trang manga. Tìm chữ, xóa chữ và dàn chữ chạy ngay trên máy bạn. Ảnh hoặc lời thoại chỉ rời khỏi máy khi bạn chọn bộ dịch trực tuyến.

**Máy yếu hay không có NVIDIA vẫn dùng được.** Khi quét, xóa và dàn chữ, máy yếu chỉ chạy chậm hơn, chất lượng không thay đổi vì app dùng cùng mô hình. Card NVIDIA chỉ góp phần tăng tốc; xem [thời gian đo](#ví-dụ-và-tốc-độ). Riêng [model dịch chạy trên máy](#bộ-dịch) cần đủ RAM; máy ít RAM thì chọn model nhẹ hơn hoặc dịch trực tuyến.

App mở được khi không có mạng. Trên Windows, tìm chữ và xóa chữ chạy bằng GPU (DirectML, hoặc CUDA với card NVIDIA) hoặc CPU; trên Linux và macOS hai bước này chạy bằng CPU. Có bản mới thì app báo: bản Windows tự tải và cài khi bấm **Cập nhật**, bản Linux và macOS mở trang tải. Cách cài ở [bên dưới](#cài-app).

## Ví dụ và tốc độ

| Ảnh gốc | Xóa chữ | Dàn chữ |
| --- | --- | --- |
| ![Trang gốc có lời thoại tiếng Nhật](docs/images/example-raw.webp) | ![Cùng trang sau khi xóa chữ](docs/images/example-clean.webp) | ![Cùng trang với lời thoại tiếng Việt](docs/images/example-lettered.webp) |

Ba ảnh lấy từ app 0.9.4, chọn **Xóa SFX** nên chữ hiệu ứng cũng được xóa; lời Việt nhập tay. Trang truyện được đăng với sự cho phép và không thuộc giấy phép của repo này.

Thời gian xử lý chính trang này (1411 × 2000, 7 câu thoại, giữ chữ hiệu ứng):

| Bước | Có NVIDIA | Không có NVIDIA |
| --- | --- | --- |
| Quét thoại (tìm và đọc chữ) | 7,4 giây | 26,5 giây |
| Xóa chữ | 2,1 giây | 8,7 giây |
| Dàn chữ | 0,2 giây | 0,2 giây |
| **Cả ba bước** | **9,8 giây** | **35,3 giây** |
| Trang đầu sau khi mở app | 12,0 giây | 47,2 giây |

Dịch bằng API Key không tính trong bảng: thời gian đó tùy nhà cung cấp, model và mạng.

Đo trên app Windows 0.9.3, laptop RTX 4060 8 GB, Core i7-13650HX, RAM 24 GB. Số trong bảng là trung vị của ba trang sau trang đầu. Cột NVIDIA chạy bằng DirectML, chưa cài gói CUDA. Cột không có NVIDIA đo trên cùng máy, chọn **Không có NVIDIA** và tắt GPU, chưa cài gói tăng tốc CPU.

## Làm được gì

1. **Mở** ảnh, CBZ, ZIP, PDF, PSD/PSB hoặc dự án Lilyzono (LZP).
2. **Quét thoại**: tìm bóng thoại, chữ ngoài bóng và chữ hiệu ứng, rồi đọc chữ gốc.
3. **Xóa chữ** gốc và phục hồi nét vẽ phía sau.
4. **Dịch**, hoặc tự gõ, dán bản dịch có sẵn (TXT, DOCX, XLSX).
5. **Dàn chữ** bản dịch vào trang rồi chỉnh lại.
6. **Xuất** PNG, PSD tách lớp, CBZ, PDF hoặc ZIP, hay lưu dự án LZP để làm tiếp.

**Dịch và dàn chữ** chạy liền các bước, cho một trang hoặc mọi trang.

Trong Studio:

- Tab **Lời thoại** liệt kê từng câu với số thứ tự, chữ gốc và bản dịch. Sửa ngay tại chỗ, số khớp với khung trên trang.
- Chọn một câu thì thanh chỉnh chữ hiện trên trang: font, cỡ, màu, viền, hướng chữ, căn lề và khoảng cách.
- Kéo và đổi cỡ khung ngay trên trang. Chữ đi theo khung trong lúc kéo.
- Tab **Lớp** giữ các lớp ảnh, có cọ, tẩy và đóng dấu sao chép.
- Chọn model dịch ở phía trên cửa sổ. Tab **Cấu hình** có hai mục: **API Key** để gắn nhà cung cấp và key, và **Chế độ xóa chữ**.

## Bộ dịch

| Bộ dịch | Chạy ở đâu | Cần gì |
| --- | --- | --- |
| Google Dịch | Trực tuyến | Không cần key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc máy chủ tương thích OpenAI | Trực tuyến | API Key của bạn |
| JVR 7 Lite, JVR 9 Quality, JVR 7 (Nhật → Việt) | Trên máy | Tải 4,2, 6,7 hoặc 15,8 GB; RAM 8, 12 hoặc 24 GB |
| Hy-MT3 1.8B (Nhật → Việt hoặc Anh) | Trên máy | Tải khoảng 1,4 GB, RAM 8 GB |
| Index-Translate 9B | Trên máy | Tải 5,8 GB, RAM 16 GB |

Model tải một lần khi dùng lần đầu và không nằm trong repo này.

## Cài app

Các bản cũ và tệp SHA-256 để đối chiếu ở [trang phát hành](https://github.com/lilyzono-world/lilyzono/releases/latest). Xem thêm [desktop/README.md](desktop/README.md).

### Windows

1. Tải [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip).
2. Giải nén toàn bộ rồi mở `Lilyzono.exe`.

App cần Windows 10 hoặc 11 x64 và [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Bản phát hành chưa ký số nên Windows có thể cảnh báo ở lần mở đầu.

### Linux

Cần máy x64 và WebKitGTK 4.1, có sẵn từ Ubuntu 22.04 và Debian 12. Tải [`Lilyzono-Linux-x64.deb`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.deb) rồi cài:

```sh
sudo apt install ./Lilyzono-Linux-x64.deb
```

Với bản phân phối khác, cài gói WebKitGTK 4.1, giải nén [`Lilyzono-Linux-x64.tar.gz`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.tar.gz) và chạy `lilyzono/Lilyzono`. Nếu cửa sổ trắng trơn trên máy dùng driver NVIDIA, chạy với biến môi trường `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

### macOS

Cần macOS 14 trở lên và chip Apple (M1 trở đi). Không có bản cho Mac dùng chip Intel.

1. Tải [`Lilyzono-macOS-arm64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-macOS-arm64.zip), mở ra rồi kéo Lilyzono vào thư mục Ứng dụng.
2. App chưa được Apple xác thực nên macOS chặn ở lần mở đầu. Vào **Cài đặt hệ thống → Quyền riêng tư & Bảo mật**, kéo xuống và bấm **Vẫn mở**. Chỉ cần làm một lần cho mỗi bản.

Hướng dẫn sử dụng: [docs/guides/huong-dan-su-dung.md](docs/guides/huong-dan-su-dung.md). Thay đổi của từng bản: [CHANGELOG.md](CHANGELOG.md).

## Dựng từ mã nguồn

Cài Node.js 22.18 trở lên và Rust stable qua rustup. Trên Windows có thể dùng `npm.cmd`.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # Rust sang WASM, rồi website vào dist/site/
npm start            # http://127.0.0.1:4173/
```

Sau `npm run build`, dựng app bằng:

```sh
node tools/build_desktop.ts   # chương trình và studio.pack trong target/release/
desktop/package.sh            # Linux và macOS: gói cài đặt
```

## Mã nguồn

Rust làm phần xử lý; TypeScript vẽ giao diện và chuyển dữ liệu. Studio trên web và app dùng chung mã Rust.

| Thư mục | Nội dung |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Xử lý trang: kết quả tìm chữ, OCR, xóa chữ, dàn chữ, PDF và dự án |
| [crates/wasm-editor](crates/wasm-editor/), [crates/wasm-reader](crates/wasm-reader/) | Mã Rust biên dịch sang WebAssembly cho Studio và trình đọc |
| [crates/engine](crates/engine/) | Chạy model tìm chữ và xóa chữ trong app bằng ONNX Runtime |
| [crates/](crates/) | Thư viện khác: trình đọc, quy tắc dịch, PSD, tệp lời thoại, lệnh build |
| [desktop/](desktop/) | App cho Windows, Linux và macOS |
| [frontend/](frontend/), [site/](site/) | Giao diện viết bằng TypeScript và tệp tĩnh của website |
| [tests/](tests/), [tools/](tools/) | Test và script build |

Xem đầy đủ ở [bản đồ thư mục](docs/architecture/repository-layout.md); tài liệu kỹ thuật khác nằm trong [docs/](docs/README.md). Phần tìm chữ, xóa chữ và dàn chữ cũng dùng được trong trang web của bạn: xem [API engine](docs/engine.md).

## Đóng góp

Báo lỗi, góp ý và pull request đều được chào đón, bằng tiếng Việt hoặc tiếng Anh. Bắt đầu từ [CONTRIBUTING.md](CONTRIBUTING.md) và [mẫu issue](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Lỗ hổng bảo mật xin báo riêng theo [chính sách bảo mật](SECURITY.md). Mọi người tham gia tuân theo [quy tắc ứng xử](CODE_OF_CONDUCT.md).

## Giấy phép

Mã do Lilyzono viết phát hành theo [Apache License 2.0](LICENSE). Mã, model, font và nhãn hiệu bên thứ ba giữ điều khoản riêng: xem [NOTICE.md](NOTICE.md) và [site/licenses](site/licenses/). Dự án độc lập, không do NVIDIA hay nhà xuất bản nào bảo trợ. Chỉ xử lý tác phẩm bạn có quyền sử dụng.

## Bản web

Cùng Studio đó và trình đọc chương, chạy trong trình duyệt bằng WebGPU hoặc WebAssembly, không cần cài: [lilyzono.pages.dev](https://lilyzono.pages.dev/).

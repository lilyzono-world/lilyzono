# Bản đồ repository

## Nguyên tắc

- Tách mã giao diện, máy chủ và thư viện; giữ module bên trong theo tính năng.
- Phân biệt tài liệu phát triển với website xuất bản.
- Không đổi URL, định tuyến triển khai, tên binary hoặc cấu trúc gói phát hành chỉ vì chuyển mã nguồn.
- Thêm mã mới vào thư mục có trách nhiệm tương ứng; không tạo lại thư mục `web/` gom nhiều loại ứng dụng.

## Các thư mục chính

| Thư mục | Trách nhiệm |
| --- | --- |
| [frontend](../../frontend/) | TypeScript, trang HTML và worker của giao diện web; [frontend/core](../../frontend/core/) là API engine công khai |
| [server/src](../../server/src/) | HTTP server Rust, chế độ desktop và công cụ CLI |
| [crates/psd](../../crates/psd/) | Đọc/ghi PSD và thông tin lớp chữ |
| [crates/script-core](../../crates/script-core/) | Đọc bản dịch TXT, DOCX, XLSX |
| [crates/pipeline](../../crates/pipeline/) | Lõi xử lý trang dùng chung cho web (qua WASM) và app Windows (chạy thẳng): đầu vào/hậu xử lý HighRes, xóa chữ/cleanup, tiền xử lý và giải mã OCR, dàn chữ/hình học bóng thoại/hợp âm tiết tiếng Việt, đóng gói dự án/PDF và kiểm tra chất lượng |
| [crates/translation-core](../../crates/translation-core/) | Logic dịch thuật thuần Rust: từ điển/quy tắc JVR, đánh giá văn bản tiếng Nhật, trích xuất thuật ngữ, bộ nhớ đại từ/series, chuẩn hóa prompt và phản hồi LLM |
| [crates/reader-core](../../crates/reader-core/) | Logic thuần Rust cho trình đọc (`/read`) và chỉnh lớp ảnh: cải thiện ảnh, cắt khung/viền video, mã QR, khớp/ghép ảnh chương, tìm kiếm, hàng đợi và bộ sưu tập |
| [crates/unicode-js](../../crates/unicode-js/) | Crate không phụ thuộc ngoài dùng chung cho chuẩn hóa Unicode NFC/NFKC, thuộc tính ký tự ECMAScript `/u`, khoảng trắng/UTF-16 và `js_round` |
| [crates/wasm-editor](../../crates/wasm-editor/) | Lõi WebAssembly của Studio (`koharu-page.wasm`): bọc `crates/pipeline`, `crates/translation-core`, `crates/psd` và `crates/script-core` cho trình duyệt |
| [crates/wasm-reader](../../crates/wasm-reader/) | Lõi WebAssembly của trình đọc và chỉnh lớp (`reader-core.wasm`): bọc `crates/reader-core` cho `/read` |
| [crates/xtask](../../crates/xtask/) | Công cụ phát triển nội bộ (thuần std): báo cáo tỷ lệ ngôn ngữ (`lang-report`) và kiểm tra ngân sách kích thước WASM (`wasm-budget`) |
| [crates/engine](../../crates/engine/) | Engine của app Windows: chạy HighRes và LaMa bằng ONNX Runtime (CUDA, DirectML hoặc CPU) cho Studio qua `https://lilyzono-engine.localhost` |
| [native](../../native/) | Backend LibTorch chạy model trên máy, sẽ thành thành phần tuỳ chọn của app Windows; workspace riêng |
| [functions](../../functions/) | Cloudflare Pages Functions; tên file quyết định route |
| [site](../../site/) | Tệp tĩnh viết tay của website (HTML, CSS, icon, font, giấy phép, `_headers`) |
| `dist/` | Đầu ra build, không commit: `dist/site` (website triển khai), `dist/demo`, `dist/downloads` |
| [desktop](../../desktop/) | App Windows (Rust, tao + wry WebView2) |
| [demo](../../demo/) | Trang demo engine độc lập |
| [tools](../../tools/) | Build, đóng gói và chuẩn bị phát hành |
| [tests](../../tests/) | Unit test, browser test, helper và fixture |
| [deploy](../../deploy/) | Google Apps Script cho OCR và chế độ bảo trì Cloudflare |
| [docs](../README.md) | Kiến trúc, hướng dẫn, nghiên cứu và tài liệu lịch sử |

Các manifest và cấu hình tích hợp chuẩn vẫn ở gốc: [Cargo](../../Cargo.toml), [npm](../../package.json), [TypeScript](../../tsconfig.json), [Docker](../../Dockerfile) và [Cloudflare](../../wrangler.toml).

## Tìm mã giao diện theo tính năng

| Thư mục | Nội dung |
| --- | --- |
| [pages](../../frontend/pages/) | Khung HTML và các phần ghép của trang chính |
| [editor](../../frontend/editor/) | Điều phối trình chỉnh sửa, form và trạng thái |
| [local-typeset](../../frontend/local-typeset/) | Xử lý trang, xóa chữ, dàn chữ, dự án và xuất file |
| [translation](../../frontend/translation/) | OCR, dịch trên thiết bị/API, model và worker |
| [raw](../../frontend/raw/) | Trình đọc, thư viện và quản lý chương |
| [layer-editor](../../frontend/layer-editor/) | Chỉnh lớp ảnh |
| [types](../../frontend/types/) | Kiểu miền dữ liệu và khai báo chung |

Tên `raw` được giữ lại để hạn chế thay đổi ngoài việc sắp xếp cấu trúc. Tìm theo tính năng trong thư mục này thay vì tạo thêm hệ thống trình đọc song song.

## Mã nguồn và đầu ra build

`npm run build` chạy `build:editor` rồi `build:web`. Mọi đầu ra nằm trong `dist/` và không được commit.

| Nguồn hoặc công cụ | Đầu ra |
| --- | --- |
| [site](../../site/) | Chép nguyên vào `dist/site/`; build gắn hash `?v=` vào HTML và manifest trong bản chép |
| [frontend/pages](../../frontend/pages/) + [build_frontend.ts](../../tools/build_frontend.ts) | `dist/site/index.html` |
| TypeScript trong [frontend](../../frontend/) | Bundle/chunk, worker và `sw.js` trong `dist/site/` |
| CSS nguồn trong [site](../../site/) | CSS gộp có hash trong `dist/site/assets/bundles/` |
| [crates/wasm-editor](../../crates/wasm-editor/) + [build_wasm_editor.ts](../../tools/build_wasm_editor.ts) | `dist/site/assets/koharu-page.wasm` |
| [crates/wasm-reader](../../crates/wasm-reader/) + [build_wasm_editor.ts](../../tools/build_wasm_editor.ts) | `dist/site/assets/reader-core.wasm` |
| [frontend/core](../../frontend/core/) + [demo](../../demo/) + [build_demo.ts](../../tools/build_demo.ts) | `dist/demo/` |
| [package_native.py](../../tools/package_native.py) | `dist/downloads/Lilyzono-Native-Windows.zip` |

Native không còn được phát hành riêng cho người dùng web; nó sẽ thành thành phần cài tuỳ chọn trong app Windows. Build WASM trước build web khi có thay đổi Rust, vì HTML/worker và service worker dùng hash của tài nguyên.

## Ranh giới Cargo

- `Cargo.toml` ở gốc vừa là package `lilyzono-web` (binary máy chủ, thư viện `lilyzono_core`) vừa là workspace gồm mọi crate trong `crates/` và `desktop/`. Một `Cargo.lock`, một thư mục `target/`; `cargo test --workspace` chạy hết, `-p <crate>` chạy một crate.
- Profile chỉ đặt ở gốc: `release` cho máy chủ và app, `wasm` (kế thừa `release`, tối ưu kích thước) cho lõi WASM của Studio.
- Native giữ workspace, lockfile và profile tối ưu tốc độ riêng vì build LibTorch.

## Kiểm thử và dữ liệu cục bộ

Test viết bằng TypeScript dạng CommonJS (`.cts`), Node 22.18+ chạy trực tiếp không cần biên dịch. Unit test (`*.test.cts`, tên snake_case) và test trình duyệt (`*.browser.cts`) nằm trực tiếp trong [tests](../../tests/). Helper bundle nằm trong [tests/helpers](../../tests/helpers/); test frontend dùng chung môi trường giả lập trong [helpers/frontend-harness.cts](../../tests/helpers/frontend-harness.cts); test trình duyệt còn dùng [helpers/browser-support.cts](../../tests/helpers/browser-support.cts). Ảnh mẫu nằm trong [tests/fixtures](../../tests/fixtures/). Test cấu trúc kiểm tra đường dẫn manifest và các hợp đồng triển khai quan trọng.

Các thư mục build, cache dependency, model và output không phải mã nguồn. Không di chuyển hay xóa chúng khi tổ chức lại repository. Font, ảnh và dữ liệu người dùng chưa được theo dõi cần được xử lý riêng, không dùng `git add .` một cách tự động.

Xem [CONTRIBUTING](../../CONTRIBUTING.md) để biết lệnh build/test.

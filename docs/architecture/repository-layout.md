# Bản đồ repository

## Nguyên tắc

- Tách mã giao diện, máy chủ và thư viện; giữ module bên trong theo tính năng.
- Repo chỉ phát triển ứng dụng Windows. Studio là giao diện nhúng trong WebView2, được đóng gói cùng app trong `studio.pack`.
- Không đổi URL, định tuyến triển khai, tên binary hoặc cấu trúc gói phát hành chỉ vì chuyển mã nguồn.
- Thêm mã mới vào thư mục có trách nhiệm tương ứng; không tạo lại thư mục `web/` gom nhiều loại ứng dụng.

## Các thư mục chính

| Thư mục | Trách nhiệm |
| --- | --- |
| [frontend](../../frontend/) | TypeScript, HTML và worker của Studio; [frontend/core](../../frontend/core/) là API engine công khai |
| [server/src](../../server/src/) | HTTP server Rust, chế độ desktop và công cụ CLI |
| [crates/psd](../../crates/psd/) | Đọc/ghi PSD và thông tin lớp chữ |
| [crates/script-core](../../crates/script-core/) | Đọc bản dịch TXT, DOCX, XLSX |
| [crates/pipeline](../../crates/pipeline/) | Lõi xử lý trang dùng chung cho Studio (qua WASM) và engine Windows (chạy trực tiếp): đầu vào/hậu xử lý HighRes, xóa chữ (`cleanup`: mask, lấy mẫu giấy, nối nét, LaMa patch/tone), OCR/phát hiện khung chữ và gán chữ do trình duyệt đọc, tên font (`font_names`), dàn chữ (`lettering`: bố cục, vẽ chữ ngang/dọc/cong, mở rộng SFX), nhập/xuất PDF (`pdf`), kiểm tra chất lượng (`quality`), và manifest/lọc archive/vùng cũ LZP + ma trận lớp PSD (`project`) |
| [crates/wasm-editor](../../crates/wasm-editor/) | Lõi WebAssembly của Studio (`koharu-page.wasm`): bọc `crates/pipeline`, `crates/translation-core`, `crates/psd`, `crates/script-core` cho trình duyệt |
| [crates/reader-core](../../crates/reader-core/) | Phần xử lý của trình đọc: phục hồi ảnh, cắt viền trang và video, quét chương (`scan`: chụp tab, tách khung video, cắt khung dịch trực tiếp, ghép ảnh chụp chương; `scan_review`: soát trang quét và hồ sơ quét), tìm tên truyện, tủ truyện, hàng đợi, sao lưu và mã QR |
| [crates/wasm-reader](../../crates/wasm-reader/) | Lõi WebAssembly của trình đọc (`reader-core.wasm`): bọc `crates/reader-core` cho trình duyệt |
| [crates/translation-core](../../crates/translation-core/) | Quy tắc dịch: lời nhắc và kiểm tra câu trả lời của API, Vision và JVR, gợi ý sổ tay từ, bộ nhớ bộ truyện, nhân vật và xưng hô. Trình duyệt gọi qua `crates/wasm-editor` |
| [crates/js-text](../../crates/js-text/) | Các quy tắc chuỗi và số của JavaScript mà mã chuyển sang Rust phải giữ đúng |
| [crates/engine](../../crates/engine/) | Engine của app Windows: chạy HighRes và LaMa bằng ONNX Runtime (CUDA, DirectML hoặc CPU) cho Studio qua `https://lilyzono-engine.localhost` |
| [crates/xtask](../../crates/xtask/) | Lệnh cho người phát triển: kiểm tra dung lượng hai tệp WASM (`wasm-budget`), đếm dòng Rust/TypeScript (`lang-report`) và gói Studio cho app Windows (`studio-pack`) |
| [native](../../native/) | Backend LibTorch chạy model trên máy, sẽ thành thành phần tuỳ chọn của app Windows; workspace riêng |
| [functions](../../functions/) | Cloudflare Pages Functions cũ, không thuộc quy trình phát hành app |
| [site](../../site/) | Tệp tĩnh nguồn của Studio (HTML, CSS, icon, font, giấy phép, `_headers`) |
| `dist/` | Đầu ra build, không commit: `dist/site` (đầu vào để đóng gói `studio.pack`), `dist/demo`, `dist/downloads` |
| [desktop](../../desktop/) | App Windows (Rust, tao + wry WebView2); `desktop/pages/` là script TypeScript của màn hình mở app và thông báo cập nhật; `desktop/offline/` ghim font web đi kèm Studio trong `studio.pack` |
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
| [Code.ts](../../deploy/google-translate/Code.ts) + [build_script.ts](../../tools/build_script.ts) (`npm run build:apps-script`) | `dist/google-translate/Code.gs`, dán vào Google Apps Script |
| [desktop/pages](../../desktop/pages/) + [desktop/build.rs](../../desktop/build.rs) | Script nhúng trong `Lilyzono.exe` (cần Node.js khi build) |
| [package_native.py](../../tools/package_native.py) | `dist/downloads/Lilyzono-Native-Windows.zip` |

Native không còn được phát hành riêng cho người dùng web; nó sẽ thành thành phần cài tuỳ chọn trong app Windows. Build WASM trước build web khi có thay đổi Rust, vì HTML/worker và service worker dùng hash của tài nguyên.

## Ranh giới Cargo

- `Cargo.toml` ở gốc vừa là package `lilyzono-web` (binary máy chủ, thư viện `lilyzono_core`) vừa là workspace gồm mọi crate trong `crates/` và `desktop/`. Một `Cargo.lock`, một thư mục `target/`; `cargo test --workspace` chạy hết, `-p <crate>` chạy một crate.
- Profile chỉ đặt ở gốc: `release` cho máy chủ và app, `wasm` (kế thừa `release`, tối ưu kích thước) cho lõi WASM của Studio và trình đọc.
- Native giữ workspace, lockfile và profile tối ưu tốc độ riêng vì build LibTorch.

## Kiểm thử và dữ liệu cục bộ

Test viết bằng TypeScript dạng CommonJS (`.cts`), Node 22.18+ chạy trực tiếp không cần biên dịch. Unit test (`*.test.cts`, tên snake_case) và test trình duyệt (`*.browser.cts`) nằm trực tiếp trong [tests](../../tests/). Helper bundle nằm trong [tests/helpers](../../tests/helpers/); test frontend dùng chung môi trường giả lập trong [helpers/frontend-harness.cts](../../tests/helpers/frontend-harness.cts); test trình duyệt còn dùng [helpers/browser-support.cts](../../tests/helpers/browser-support.cts). Ảnh mẫu nằm trong [tests/fixtures](../../tests/fixtures/). Test cấu trúc kiểm tra đường dẫn manifest và các hợp đồng triển khai quan trọng.

Các thư mục build, cache dependency, model và output không phải mã nguồn. Không di chuyển hay xóa chúng khi tổ chức lại repository. Font, ảnh và dữ liệu người dùng chưa được theo dõi cần được xử lý riêng, không dùng `git add .` một cách tự động.

Xem [CONTRIBUTING](../../CONTRIBUTING.md) để biết lệnh build/test.

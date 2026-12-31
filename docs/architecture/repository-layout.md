# Bản đồ repository

[English](repository-layout.en.md) | **Tiếng Việt**

## Nguyên tắc

- Tách mã giao diện và thư viện; giữ module bên trong theo tính năng.
- Repo chỉ phát triển ứng dụng Windows. Studio là giao diện nhúng trong WebView2, được đóng gói cùng app trong `studio.pack`.
- Không đổi địa chỉ Studio, tên binary hoặc cấu trúc gói phát hành chỉ vì chuyển mã nguồn.
- Thêm mã mới vào thư mục có trách nhiệm tương ứng; không tạo lại thư mục `web/` gom nhiều loại ứng dụng.

## Các thư mục chính

| Thư mục | Trách nhiệm |
| --- | --- |
| [frontend](../../frontend/) | TypeScript, HTML và worker của Studio |
| [crates/psd](../../crates/psd/) | Đọc/ghi PSD và thông tin lớp chữ |
| [crates/script-core](../../crates/script-core/) | Đọc bản dịch TXT, DOCX, XLSX |
| [crates/pipeline](../../crates/pipeline/) | Lõi xử lý trang dùng chung cho Studio (qua WASM) và engine Windows (chạy trực tiếp): đầu vào/hậu xử lý HighRes, xóa chữ (`cleanup`: mask, lấy mẫu giấy, vẽ lại vệt tốc độ, LaMa patch/tone), OCR/phát hiện khung chữ và gán chữ do trình duyệt đọc, tên font (`font_names`), dàn chữ (`lettering`: bố cục, vẽ chữ ngang/dọc/cong, mở rộng SFX), nhập/xuất PDF (`pdf`), kiểm tra chất lượng (`quality`), tìm và thay trong lời thoại (`find`), hiểu yêu cầu gõ hoặc nói với LilyDive mà không cần model (`request`), và manifest/lọc archive/vùng cũ LZP + ma trận lớp PSD (`project`) |
| [crates/wasm-editor](../../crates/wasm-editor/) | Lõi WebAssembly của Studio (`koharu-page.wasm`): bọc `crates/pipeline`, `crates/translation-core`, `crates/psd`, `crates/script-core` cho trình duyệt |
| [crates/translation-core](../../crates/translation-core/) | Quy tắc dịch: lời nhắc và kiểm tra câu trả lời của API, Vision và JVR, nhân vật và xưng hô, câu đã dịch của bộ truyện. Trình duyệt gọi qua `crates/wasm-editor` |
| [crates/js-text](../../crates/js-text/) | Các quy tắc chuỗi và số của JavaScript mà mã chuyển sang Rust phải giữ đúng |
| [crates/engine](../../crates/engine/) | Engine của app Windows: chạy HighRes, LaMa, bộ dò chữ nhẹ và MangaOCR bằng ONNX Runtime (CUDA, DirectML hoặc CPU) cho Studio qua `https://lilyzono-engine.localhost` |
| [crates/xtask](../../crates/xtask/) | Lệnh cho người phát triển: kiểm tra dung lượng tệp WASM (`wasm-budget`), đếm dòng Rust/TypeScript (`lang-report`) và gói Studio cho app Windows (`studio-pack`) |
| [vendor/tinyasr](../../vendor/tinyasr/) | Nhận giọng nói cho engine, chép nguyên từ dự án gốc |
| [site](../../site/) | Tệp tĩnh nguồn của Studio (CSS, icon, font, giấy phép, `_headers`) |
| `dist/` | Đầu ra build, không commit: `dist/site` (đầu vào để đóng gói `studio.pack`), `dist/app-fonts` |
| [desktop](../../desktop/) | App Windows (Rust, tao + wry WebView2); `desktop/pages/` là script TypeScript của màn hình mở app và thông báo cập nhật; `desktop/offline/` ghim font web và model đọc chữ Anh đi kèm Studio trong `studio.pack` |
| [tools](../../tools/) | Build, đóng gói và chuẩn bị phát hành |
| [tests](../../tests/) | Unit test, test trình duyệt, helper và fixture |
| [docs](../README.md) | Kiến trúc, hướng dẫn, nghiên cứu và tài liệu lịch sử |

Cấu hình chung ở gốc: [Cargo](../../Cargo.toml), [npm](../../package.json) và [TypeScript](../../tsconfig.json). [tools](../../tools/tsconfig.json) và [desktop/pages](../../desktop/pages/tsconfig.json) có `tsconfig.json` riêng, kế thừa tệp ở gốc.

## Tìm mã giao diện theo tính năng

Mỗi thư mục trong [frontend](../../frontend/) là một tính năng, gồm cả phần giao diện và phần gọi lõi Rust của nó.

| Thư mục | Nội dung |
| --- | --- |
| [lily-dive](../../frontend/lily-dive/) | LilyDive: thanh lệnh, đọc màn hình Studio, quy tắc được phép bấm, thu tiếng nói |
| [agent](../../frontend/agent/) | Thẻ Agent và lệnh gửi cho ChatGPT, Ollama, LM Studio, Claude Code, Gemini CLI qua app |
| [editor](../../frontend/editor/) | Khung làm việc: trạng thái, form, chạy từng bước, phiên dàn chữ (`session`), sửa thoại, khung chữ, mask, so sánh, tìm và thay |
| [batch](../../frontend/batch/) | Theo lô: hàng đợi và xuất nhiều chương |
| [library](../../frontend/library/) | Tab Tủ truyện: truyện trong một thư mục trên máy và truyện tìm được ở các nguồn trên mạng |
| [companion](../../frontend/companion/) | Đồng hành: dịch trên cửa sổ khác và quét chương |
| [page-worker](../../frontend/page-worker/) | Worker xử lý trọn một trang và nơi gọi nó: tìm chữ, đọc chữ, xóa chữ |
| [detection](../../frontend/detection/) | Tìm khung thoại và chữ: HighRes, bố cục trang, chữ ngoài khung thoại |
| [ocr](../../frontend/ocr/) | Đọc chữ: MangaOCR, chữ Hàn/Trung/Anh theo từng dòng, nhận ngôn ngữ của trang, chữ ngoài khung thoại, bộ đọc chữ có sẵn trong trình duyệt |
| [cleanup](../../frontend/cleanup/) | Xóa chữ: mask, giấy nền, vệt tốc độ, LaMa |
| [lettering](../../frontend/lettering/) | Dàn chữ và font |
| [translation](../../frontend/translation/) | Dịch bằng API, Google, model trên máy; tên và thuật ngữ, xưng hô, câu đã dịch của bộ truyện |
| [quality](../../frontend/quality/) | Kiểm tra chất lượng và mẫu kiểu chữ |
| [project](../../frontend/project/) | Dự án LZP, bản nháp, PSD, PDF, CBZ, lưu thư mục, cắt dải truyện dài |
| [layer-editor](../../frontend/layer-editor/) | Chỉnh lớp ảnh |
| [models](../../frontend/models/) | Tải và nạp model, chọn GPU, gọi engine của app Windows |
| [core](../../frontend/core/) | Nạp lõi WASM và chuyển ảnh, tọa độ sang Rust |
| [pages](../../frontend/pages/) | Khung HTML và các phần ghép của trang chính |
| [types](../../frontend/types/) | Kiểu miền dữ liệu và khai báo chung |

Ở gốc `frontend/` chỉ có phần dùng cho cả Studio: `app.ts` (điểm vào), `app-shell.ts` (khi chạy trong app Windows), `app-mode.ts` (Đọc/Chỉnh sửa), `onboarding.ts`, `theme.ts`, `status.ts`, `thinking-progress.ts` và chữ hai ngôn ngữ (`i18n.ts`, `messages-en.ts`).

## Mã nguồn và đầu ra build

`npm run build` chạy `build:editor` rồi `build:web`. Mọi đầu ra nằm trong `dist/` và không được commit.

| Nguồn hoặc công cụ | Đầu ra |
| --- | --- |
| [site](../../site/) | Chép nguyên vào `dist/site/`; build gắn hash `?v=` vào HTML trong bản chép |
| [frontend/pages](../../frontend/pages/) + [build_frontend.ts](../../tools/build_frontend.ts) | `dist/site/index.html` |
| TypeScript trong [frontend](../../frontend/) | Bundle/chunk, worker và `sw.js` trong `dist/site/` |
| CSS nguồn trong [site](../../site/) | CSS gộp có hash trong `dist/site/assets/bundles/` |
| [crates/wasm-editor](../../crates/wasm-editor/) + [build_wasm_editor.ts](../../tools/build_wasm_editor.ts) | `dist/site/assets/koharu-page.wasm` |
| [desktop/pages](../../desktop/pages/) + [desktop/build.rs](../../desktop/build.rs) | Script nhúng trong `Lilyzono.exe` (cần Node.js khi build) |

Build WASM trước build web khi có thay đổi Rust, vì HTML/worker và service worker dùng hash của tài nguyên.

## Ranh giới Cargo

- `Cargo.toml` ở gốc là workspace gồm mọi crate trong `crates/` và `desktop/`. Một `Cargo.lock`, một thư mục `target/`; `cargo test --workspace` chạy hết, `-p <crate>` chạy một crate.
- Profile chỉ đặt ở gốc: `release` cho app, `wasm` (kế thừa `release`, tối ưu kích thước) cho lõi WASM của Studio.

## Kiểm thử và dữ liệu cục bộ

Test viết bằng TypeScript dạng CommonJS (`.cts`), Node 22.18+ chạy trực tiếp không cần biên dịch. Unit test (`*.test.cts`, tên snake_case) nằm trong [tests/unit](../../tests/unit/), test trình duyệt (`*.browser.cts`) trong [tests/browser](../../tests/browser/), trang vẽ sẵn để đo chất lượng trong [tests/page-quality](../../tests/page-quality/). Helper bundle nằm trong [tests/helpers](../../tests/helpers/); test frontend dùng chung môi trường giả lập trong [helpers/frontend-harness.cts](../../tests/helpers/frontend-harness.cts); test trình duyệt còn dùng [helpers/browser-support.cts](../../tests/helpers/browser-support.cts). Ảnh mẫu nằm trong [tests/fixtures](../../tests/fixtures/). Test cấu trúc kiểm tra đường dẫn manifest.

Các thư mục build, cache dependency, model và output không phải mã nguồn. Không di chuyển hay xóa chúng khi tổ chức lại repository. Font, ảnh và dữ liệu người dùng chưa được theo dõi cần được xử lý riêng, không dùng `git add .` một cách tự động.

Xem [CONTRIBUTING](../../CONTRIBUTING.md) để biết lệnh build/test.

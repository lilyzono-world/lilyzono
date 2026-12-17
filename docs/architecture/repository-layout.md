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
| [server/src](../../server/src/) | HTTP server Rust, chế độ desktop, bridge Photoshop và đóng gói |
| [crates/psd](../../crates/psd/) | Đọc/ghi PSD và thông tin lớp chữ |
| [crates/script-core](../../crates/script-core/) | Đọc bản dịch TXT, DOCX, XLSX |
| [crates/wasm-editor](../../crates/wasm-editor/) | Xử lý ảnh, OCR/layout và dàn chữ trong WebAssembly |
| [native](../../native/) | Ứng dụng Native chạy các model trên máy; workspace riêng |
| [photoshop](../../photoshop/) | ExtendScript và giao diện dùng trong Photoshop |
| [functions](../../functions/) | Cloudflare Pages Functions; tên file quyết định route |
| [site](../../site/) | Tệp tĩnh viết tay của website (HTML, CSS, icon, font, giấy phép, `_headers`) |
| `dist/` | Đầu ra build, không commit: `dist/site` (website triển khai), `dist/demo`, `dist/downloads` |
| [desktop](../../desktop/) | App Windows (Rust, tao + wry WebView2) |
| [demo](../../demo/) | Trang demo engine độc lập |
| [tools](../../tools/) | Build, đóng gói và chuẩn bị phát hành |
| [tests](../../tests/) | Unit test, browser test, helper và fixture |
| [deploy](../../deploy/) | Tích hợp Vercel, Google Apps Script và chế độ bảo trì |
| [assets](../../assets/) | Tài nguyên dùng chung, chẳng hạn biểu tượng ứng dụng |
| [docs](../README.md) | Kiến trúc, hướng dẫn, nghiên cứu và tài liệu lịch sử |

Các manifest và cấu hình tích hợp chuẩn vẫn ở gốc: [Cargo](../../Cargo.toml), [npm](../../package.json), [TypeScript](../../tsconfig.json), [Docker](../../Dockerfile), [Cloudflare](../../wrangler.toml) và [Render](../../render.yaml).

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
| [frontend/core](../../frontend/core/) + [demo](../../demo/) + [build_demo.mjs](../../tools/build_demo.mjs) | `dist/demo/` |
| [build_photoshop.ts](../../tools/build_photoshop.ts) | Worker trong `build/photoshop-runtime/` |
| [package_native.py](../../tools/package_native.py) | `dist/downloads/Lilyzono-Native-Windows.zip` |

Gói tải về (Native, Photoshop) được đính kèm GitHub Release; [site/_redirects](../../site/_redirects) chuyển các đường dẫn `/downloads/...` tới đó. Build WASM trước build web khi có thay đổi Rust, vì HTML/worker và service worker dùng hash của tài nguyên.

## Ranh giới Cargo

- Package gốc giữ nguyên binary `lilyzono-web`, thư viện `lilyzono_core`, lockfile và profile.
- Các crate PSD/script được tham chiếu bằng dependency đường dẫn.
- Crate WASM giữ lockfile và profile tối ưu kích thước riêng; hai dependency thư mục anh em vẫn được dùng.
- Native giữ workspace, lockfile và profile tối ưu tốc độ riêng.

Lần sắp xếp này không thay đổi ranh giới package hoặc phiên bản dependency.

## Kiểm thử và dữ liệu cục bộ

Unit test vẫn nằm trực tiếp trong [tests](../../tests/) để tương thích với lệnh npm hiện tại. Helper bundle nằm trong [tests/helpers](../../tests/helpers/); test trình duyệt còn dùng [browser_support.cjs](../../tests/browser_support.cjs). Ảnh mẫu nằm trong [tests/fixtures](../../tests/fixtures/). Test cấu trúc kiểm tra đường dẫn manifest và các hợp đồng triển khai quan trọng.

Các thư mục build, cache dependency, model và output không phải mã nguồn. Không di chuyển hay xóa chúng khi tổ chức lại repository. Font, ảnh và dữ liệu người dùng chưa được theo dõi cần được xử lý riêng, không dùng `git add .` một cách tự động.

Xem [CONTRIBUTING](../../CONTRIBUTING.md) để biết lệnh build/test.

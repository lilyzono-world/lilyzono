# Lilyzono · Desktop & Core

[![Core checks](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

[English](README.md) · **Tiếng Việt** · [Chạy thử](#chạy-thử) · [Tích hợp](#tích-hợp)

[![Mở Lilyzono Web — dịch và dàn chữ manga ngay trên trình duyệt](docs/lilyzono-web.svg)](https://lilyzono.pages.dev/)

**[Mở Lilyzono Web →](https://lilyzono.pages.dev/)** Muốn dịch cả chương truyện mà không cần cài môi trường lập trình? Dùng OCR để đọc lời thoại, dịch Nhật–Việt với **JVR 9**, rồi chỉnh font, ngắt dòng và vị trí từng bóng thoại trong Studio trước khi xuất ảnh.

**[Tải bản Windows x64](https://github.com/lilyzono-world/lilyzono/releases)** · [Tự build ứng dụng Rust](desktop/README.md) · [Lịch sử phiên bản](CHANGELOG.md)

Lilyzono Desktop dùng Rust và WebView2 để mở thẳng Studio trong cửa sổ riêng. Giải nén gói Windows rồi mở `Lilyzono.exe`. Ứng dụng cần mạng để tải giao diện Studio và có bộ nhớ đệm riêng nên có thể cần tải lại model, kể cả khi trình duyệt đã có sẵn.

## Lilyzono Core

Đây là **lõi xử lý ảnh và dàn chữ mã nguồn mở của Lilyzono x NVIDIA**. Dự án dùng Rust/WASM, TypeScript và ONNX Runtime Web để phát hiện chữ trong manga, tách mặt nạ từng vùng, phục hồi nền, dàn lời thoại bạn cung cấp và xuất PNG ở độ phân giải gốc.

WebGPU ưu tiên GPU NVIDIA nếu trình duyệt cho phép, hỗ trợ GPU khác và có thể chuyển sang CPU. Đây không phải bản CUDA, không phải sản phẩm do NVIDIA phát hành. Dự án không chứa model OCR, JVR, tài khoản, dịch vụ dịch hoặc toàn bộ giao diện web.

## Chạy thử

Cài Node.js 22.14 trở lên, npm và Rust stable qua rustup. Trên Windows có thể dùng `npm.cmd` thay cho `npm`.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build
npm start
```

Truy cập **http://127.0.0.1:4173/** bằng Chrome hoặc Edge mới.

- **Thử dàn chữ ngay:** sửa lời thoại trong hai ô mẫu → **Render lettering** → **Save lettered PNG**. Có thể đổi giữa tiếng Việt và tiếng Anh hoặc chọn font trên máy. Trang mẫu **không cần tải model**.
- **Dùng ảnh của bạn:** chọn **Choose page** → **Detect text** → kiểm tra vùng tô màu → **Restore background**. Nhập lời thoại theo số trên ảnh rồi dàn chữ. Ô bỏ trống sẽ giữ nguyên phần nền đã phục hồi. Có thể lưu riêng mặt nạ hoặc ảnh sạch. Chọn **Include sound effects** nếu muốn xử lý cả SFX, **CPU only** để chạy trên CPU.

Lần đầu phát hiện chữ, trình duyệt tải model HighRes khoảng 175 MB từ Hugging Face và có thể tải thêm LaMa khi gặp nền phức tạp. Ảnh và văn bản không được gửi lên máy chủ. Bộ nhớ đệm của trình duyệt có thể lưu model, vị trí chữ và mặt nạ. Xóa dữ liệu trang web để xóa bộ nhớ đệm.

## Tích hợp

- `detect` trả về các khối thoại, hiệu ứng, tọa độ và mặt nạ nếu có. Hãy kiểm tra để tránh xóa nhầm nét vẽ.
- `makeMask` ghép những vùng bạn chọn thành PNG bằng kích thước trang. `restore` chỉ xử lý vùng có alpha khác 0. Không dùng ảnh trắng đen đục hoàn toàn làm mặt nạ.
- `layout` nhận bản dịch và hàm đo chữ do bạn cung cấp, chỉ trả về bố cục. Dùng `language: 'vi'` và `style: { mangaVi: true, align: 'center' }` để cân dòng theo cụm từ tiếng Việt.
- `typeset` tự đo font, tìm đường viền bóng thoại trên ảnh gốc, dàn chữ và vẽ lên ảnh. `background` là **toàn bộ trang đã phục hồi** cùng kích thước với ảnh gốc, không phải mặt nạ. Bỏ qua tùy chọn này nếu ảnh đã sạch.

```js
import { typeset } from '/assets/lilyzono.js';

// blocks là các vùng đã chọn, lines là lời thoại theo cùng thứ tự.
export async function danChu(anhGoc, anhSach, blocks, lines) {
  const entries = blocks.map((block, i) => ({ ...block, translation: lines[i] ?? '' }));
  const { png, overflow } = await typeset(anhGoc, entries, {
    background: anhSach, language: 'vi',
  });
  if (overflow.length) throw new Error(`Cần rút gọn lời thoại ở vùng: ${overflow.join(', ')}`);
  return png;
}
```

`positions[].index` đếm từ 0. `overflow` liệt kê các vùng **đếm từ 1** không đủ chỗ nên **chưa được vẽ chữ**. Hãy kiểm tra trước khi lưu.

### Dàn chữ tiếng Việt

Lời thoại tự động được căn giữa, viết hoa, giãn dòng 1,31 lần và ngắt theo cụm từ trong chiều rộng cho phép của từng dòng. Bộ dàn chữ ưu tiên **000 WildWords2 TB Roman** có sẵn trên máy. Nếu trình duyệt không tìm thấy font, nó sẽ dùng font thay thế. Chọn **Choose font** để nạp bản font bạn được phép sử dụng. Repo không phân phối file font và demo không tải font của bạn lên máy chủ.

[Chữ lớn ngoài bóng thoại](frontend/local-typeset/display-lettering.ts) như tên chiêu thức và hiệu ứng được ưu tiên dùng **000 ObelixPro TB**, viền trắng bằng 16% cỡ chữ sau khi dàn (2–12 px). Nếu thiếu font, bộ dàn dùng Arial đậm. Bạn cũng có thể nạp font riêng rồi truyền `displayFont: face.family` mà không đổi font lời thoại.

Có thể ngắt dòng thủ công hoặc tùy chỉnh `style` để đổi cỡ chữ, căn lề, màu, viền, đổ bóng, khoảng cách ký tự, xoay, uốn cong và viết dọc. Xem [mã dàn chữ](frontend/local-typeset/lettering.ts), [phần vẽ lên Canvas](frontend/local-typeset/lettering-paint.ts) và [ví dụ nạp font](README.md#letter-a-page).

Xem [ví dụ API](README.md#use-the-browser-api), [cách kiểm thử](README.md#development), [quy định đóng góp](CONTRIBUTING.md) và [nguồn gốc thành phần](NOTICE.md). Mã do Lilyzono phát triển được phát hành theo [MIT](LICENSE); model và thành phần bên thứ ba giữ điều khoản riêng.

Báo lỗi hoặc góp ý qua [issue](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Lỗ hổng bảo mật xin báo riêng theo [chính sách bảo mật](SECURITY.md). Mọi người tham gia tuân theo [quy tắc ứng xử](CODE_OF_CONDUCT.md).

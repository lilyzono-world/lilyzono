# Lilyzono Core

[English](README.md) · **Tiếng Việt** · [Dùng Lilyzono Web](https://lilyzono.pages.dev/)

Lõi xử lý ảnh của **Lilyzono x NVIDIA**, tách khỏi giao diện Studio. Dự án dùng Rust/WASM, TypeScript và ONNX Runtime Web để phát hiện chữ trong manga, tách mặt nạ từng vùng, phục hồi nền và tính bố cục lời thoại.

WebGPU ưu tiên GPU NVIDIA nếu trình duyệt cho phép, hỗ trợ GPU khác và có thể chuyển sang CPU. Đây không phải bản CUDA, không phải sản phẩm do NVIDIA phát hành. Dự án không chứa model OCR, JVR, tài khoản, dịch vụ dịch hoặc toàn bộ giao diện web.

## Chạy thử

Cài Node.js 22.14 trở lên, npm và Rust stable qua rustup. Trên Windows có thể dùng `npm.cmd` thay cho `npm`.

```sh
git clone https://github.com/lilyzono-rs/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build
npm start
```

Truy cập **http://127.0.0.1:4173/** bằng Chrome hoặc Edge mới. Chọn một ảnh được phép sử dụng → **Detect text** → kiểm tra vùng tô màu → **Restore background**. Có thể lưu mặt nạ (**Save mask**) hoặc ảnh đã phục hồi (**Save PNG**). Chọn **Include sound effects** nếu muốn xử lý cả SFX. **CPU only** buộc chạy trên CPU.

Lần đầu, trình duyệt tải model HighRes khoảng 175 MB từ Hugging Face và có thể tải thêm LaMa khi gặp nền phức tạp. Ảnh và văn bản không được gửi lên máy chủ. Bộ nhớ đệm của trình duyệt có thể lưu model, vị trí chữ và mặt nạ. Xóa dữ liệu trang web để xóa bộ nhớ đệm.

## Tích hợp

- `detect` trả về các khối thoại, hiệu ứng, tọa độ và mặt nạ nếu có. Hãy kiểm tra để tránh xóa nhầm nét vẽ.
- `makeMask` ghép những vùng bạn chọn thành PNG bằng kích thước trang. `restore` chỉ xử lý vùng có alpha khác 0. Không dùng ảnh trắng đen đục hoàn toàn làm mặt nạ.
- `layout` nhận bản dịch và hàm đo chữ do bạn cung cấp. Đặt `language: 'vi'` và `style: { mangaVi: true, align: 'center' }` cho thoại tiếng Việt. Không kèm font thương mại.

Xem [ví dụ API và cách kiểm thử](README.md#use-the-browser-api), [quy định đóng góp](CONTRIBUTING.md) và [nguồn gốc thành phần](NOTICE.md). Mã do Lilyzono phát triển được phát hành theo [MIT](LICENSE); model và thành phần bên thứ ba giữ điều khoản riêng.

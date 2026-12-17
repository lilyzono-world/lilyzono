# Kiểm thử Lilyzono Native — 11/12/2026

Ảnh người dùng cung cấp: 1411 × 2000 pixel, 5 vùng thoại và 4 vùng chữ cảnh/SFX. Ảnh và model không đưa vào repository. Pipeline gồm HighRes, OCR, lưu mask từng khối và xóa chữ/phục hồi nền; **không gồm dịch hoặc dàn bản dịch**.

| Pipeline | Nhận diện + OCR | Phục hồi | Tổng |
| --- | ---: | ---: | ---: |
| Web mặc định trước tích hợp, CPU/WASM 8 luồng | 104,5 s | 70,1 s | 175,5 s |
| Native LibTorch CPU, lượt đầu của tiến trình | 34,4 s | 15,3 s | 50,2 s |

Giảm khoảng 71% thời gian trong phép đo mẫu này. Đây là các lượt đo trên cùng máy/ảnh, không phải trung bình nhiều thiết bị. Runtime/model native đã có trên đĩa; lượt đầu tính khởi tạo runtime và nạp model. Thời gian tải ban đầu từ Internet không nằm trong phép so sánh. Hồ sơ Chrome kiểm thử mới vẫn có thể chịu chênh lệch thời gian tải OCR. Raw HighRes khi đã nạp model chạy khoảng 16–17 giây ở các lượt đo bổ sung; không tính OCR hoặc phục hồi.

Máy có RTX 4060 Laptop 8 GB, driver NVIDIA **560.94** (`cuDriverGetVersion=12060`). Koharu runtime được ghim yêu cầu `13030` (CUDA 13.3), nên loại CUDA khỏi danh sách. Runtime nhận diện GPU qua Vulkan, nhưng **LibTorch chạy CPU**, được ghi riêng ở trường `runtime.compute`. Không dùng tên GPU trong `runtime.device` để gọi phép đo này là CUDA. **Chưa đo được CUDA trên máy hiện tại.** Cần driver đáp ứng yêu cầu rồi chạy lại cùng fixture.

## Chất lượng và chỉnh khối

- Cùng 9 khối; mask web/native trùng từng pixel: IoU 1,0, 374.758 pixel trong mask, 0 pixel mask khác nhau.
- 0 pixel ảnh thay đổi ngoài mask được lưu.
- Ghép patch theo khối khớp từng pixel với cách ghép độc lập. Cache qua khởi động lại worker giữ nguyên PNG mask.
- Kết quả LaMa trong mask khác nhẹ: sai khác tuyệt đối RGB trung bình 2,17/255 so với web. Đây là sai khác giữa hai kết quả, **không phải điểm chất lượng so với tranh gốc không có chữ**.
- Quan sát ảnh: thoại được xóa sạch; các cột chữ và SFX giữa trang được xử lý. Vùng SFX góc trên phải vẫn có nét nền mờ/không liên tục; native runtime không tự giải quyết mọi giới hạn tái dựng của LaMa.
- Test ảnh thật kiểm tra chọn riêng một khối SFX chỉ trả patch của khối đó; khóa khối thì không tạo patch. Bộ test Studio kiểm tra undo/redo, LZP, PNG/PSD và thao tác trang hiện tại/tất cả.

HighRes dùng đúng checkpoint/1920 px và hậu xử lý nét ảnh của upstream Koharu; ngưỡng giữ giống bản ONNX (.25/.3/.5/.4), dilation 10 px. Native CUDA sẽ dùng BF16 theo chính sách Koharu nên cần kiểm lại mask trên thiết bị CUDA, không suy rộng pixel-identical từ phép đo CPU này.

## Chạy lại

Mở backend release, rồi trong PowerShell:

```powershell
$env:SCENE_FIXTURE = 'C:/path/to/user-page.png'
$env:SCENE_NATIVE = '1'
node tests/highres_fixture.browser.cjs
node tests/helpers/native-backend-api.cjs
```

Kết quả nằm ở `output/native-highres-fixture.json`, `native-highres-extra.png`, `native-highres-mask.png`. Script không đăng ảnh lên mạng. Đóng backend và bỏ `SCENE_NATIVE` để chạy đối chiếu ONNX. Native API test kiểm tra Origin, preflight, header bắt buộc, ảnh hỏng và mask thiếu; unit test không tải model.

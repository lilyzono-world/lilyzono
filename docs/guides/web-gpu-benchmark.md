# WebGPU, không cần Native — 11/12/2026

Luồng xử lý Studio chạy hoàn toàn trong trình duyệt. HighRes và LaMa không dò localhost hoặc tự chọn backend Native. Bản Native cũ vẫn là công cụ riêng; không cần tải hoặc mở nó để dùng web.

## Tiền xử lý HighRes bằng Rust/WASM — 12/12/2026

Đo khi bản TypeScript còn trong mã nguồn; bản đó và lệnh đo đã được bỏ ngày 19/12/2026 (Node 24.21.0, bản WASM release 1.867.633 byte). Mỗi kích thước dùng cùng ảnh RGBA tổng hợp, khởi động một cặp rồi đo 7 cặp xen kẽ thứ tự, lấy trung vị từng nhánh. Cả hai nhánh đều chuẩn bị tensor, đưa RGB vào lõi để xử lý mask và giải phóng trạng thái trang. So từng byte của 11.059.200 số FP32 sau **mỗi cặp** bên ngoài khoảng đo; tất cả đều khớp.

| Ảnh đầu vào | TypeScript | Rust/WASM | Tỷ lệ |
| --- | ---: | ---: | ---: |
| 1411 × 2000 | 238,2 ms | 63,4 ms | 3,76× |
| 960 × 1280 | 261,8 ms | 58,5 ms | 4,48× |
| 800 × 8000 | 233,6 ms | 52,1 ms | 4,48× |
| 2800 × 1520 | 308,2 ms | 62,0 ms | 4,97× |

Đo lại sau khi thêm CRC theo khối cho ZIP (WASM 1.868.050 byte), cùng quy trình và thứ tự ảnh: 499,4 → 124,0 ms (4,03×), 582,8 → 99,8 ms (5,84×), 457,5 → 102,1 ms (4,48×), 624,8 → 127,9 ms (4,88×). Đầu vào vẫn khớp từng bit. Thời gian tuyệt đối dao động đáng kể giữa hai lần chạy; chỉ so sánh hai nhánh trong cùng một lần đo.

Ví dụ 1411 × 2000: mảng trung gian TypeScript trước đây cần 1411 × 1920 × 3 × 4 = 32.509.440 byte. Lõi mới chỉ cần một hàng trung gian (16.932 byte), dải xuất tối đa 32 × 1920 × 3 × 4 = 737.280 byte và các bảng trọng số. RGB ghi thẳng vào bộ nhớ WASM thay vì tạo thêm một bản JS. Tensor cuối vẫn là 44.236.800 byte, không hạ độ phân giải hoặc độ chính xác. Đây là kích thước các mảng, **không phải** số đo RAM toàn tiến trình.

Đây không phải phép đo tốc độ dịch trang. Không bao gồm tải model, giải mã ảnh, suy luận, hậu xử lý, OCR hay dàn chữ. Số đo GPU dưới đây là của phiên bản trước. Để đo trên trình duyệt, worker ghi riêng `decodeMs`, `modelMs`, `inputMs`, `inferenceMs`, `postprocessMs` và `totalMs` vào console cục bộ khi có suy luận mới.

## Thay đổi WebGPU — 11/12/2026

- Yêu cầu adapter hiệu năng cao; nếu adapter mặc định khác và là NVIDIA, ưu tiên NVIDIA. WebGPU không có API liệt kê/chọn GPU theo hãng, nên web không thể ép Windows dùng card rời.
- Giữ trọng số FP32, đầu vào HighRes 1920 × 1920, ngưỡng chọn vùng, thuật toán khớp nét chữ và dilation 10 px.
- Giữ tensor mask trên GPU và chỉ sao chép các query còn lại sau bước lọc. Sao chép buffer giữ nguyên từng bit FP32, không lượng tử hóa hoặc giảm độ phân giải.
- Dùng lại worker và phiên HighRes cho tác vụ liên tiếp; xếp hàng để không chạy chồng. Giải phóng khi lỗi hoặc sau 90 giây không dùng trên GPU (150 giây trên CPU).
- Giữ mask/patch theo khối, khóa khối, phạm vi chọn, hoàn tác, LZP và dàn chữ. Tiến trình vẫn hiển thị `Thinking …%`.

## Đo trên trang người dùng gửi

Ảnh 1411 × 2000 px, 9 khối. Chrome trong hồ sơ kiểm thử riêng, RTX 4060 Laptop; dùng cờ `--force_high_performance_gpu` cho **cả trước và sau**, không thay đổi thiết lập trình duyệt thường dùng. Metrics của worker xác nhận `vendor=nvidia`, `architecture=lovelace`.

Lượt web trước thay đổi: nhận diện/OCR 35,9 s, phục hồi 48,4 s, tổng 85,5 s. Bản thử chỉ giảm readback, trước khi thêm dùng lại phiên: 50,5 / 56,0 / 107,9 s. Lượt kiểm tra đầy đủ của bản dùng lại phiên: 59,2 / 60,7 / 121,3 s; mask và ảnh phục hồi vẫn trùng từng pixel với bản trước, sửa riêng/khóa khối SFX đều qua. Các lượt lạnh có tải/khởi tạo model và shader khác nhau; **chưa chứng minh tăng tốc toàn bộ trang ở lượt đầu**.

Đo riêng HighRes ở bản có dùng lại phiên, chạy lại suy luận thật ba lần trên cùng ảnh (không lấy kết quả từ cache):

| Lượt | Suy luận | Tổng HighRes | Mask GPU → CPU |
| --- | ---: | ---: | ---: |
| Khởi tạo | 11,41 s | 43,05 s | 21,20 MB |
| Dùng lại phiên 1 | 6,28 s | 13,46 s | 21,20 MB |
| Dùng lại phiên 2 | 6,09 s | 14,81 s | 21,20 MB |

Đối chiếu bổ sung với worker bản cũ, trọng số đã có trong cache nhưng phiên model được tạo lại mỗi lượt: 17,73 và 26,62 s/lượt HighRes, so với 13,46 và 14,81 s ở bản mới dùng lại phiên. Chỉ hai lượt mỗi cấu hình, không đủ để coi là mức tăng tốc ổn định; mask của cả 9 khối trùng nhau giữa hai bản.

Trước tối ưu, mỗi lần phải chuyển 276,48 MB mask. Bản mới chuyển 23 query tương đương 21,20 MB, giảm 92,3% dữ liệu readback trên mẫu này. Số query thay đổi theo ảnh. Thời gian HighRes ở bảng **không gồm OCR, dịch, phục hồi hoặc dàn chữ**. Đây là số đo mẫu, không phải cam kết cho mọi trang/máy.

Đối chiếu bản thử với bản trước: mask **và ảnh phục hồi trùng từng pixel**, 0 pixel đổi ngoài mask. Ba lượt HighRes trong phép đo dùng lại phiên cũng có PNG mask trùng nhau. Các vết mờ trong vùng phục hồi SFX vẫn là giới hạn của model; tối ưu runtime không được coi là cải thiện chất lượng tranh.

## Chọn NVIDIA

Nếu Chrome/Edge vẫn dùng Intel, mở **Thiết lập Windows → Hệ thống → Màn hình → Đồ họa**, chọn Chrome/Edge, đặt **Hiệu năng cao (NVIDIA)** rồi đóng và mở lại trình duyệt. Khi không có GPU phù hợp, web dùng cùng model trên CPU. Không cần cài Native hoặc CUDA Toolkit cho WebGPU.

Chạy lại với `SCENE_FIXTURE=<ảnh>`, `SCENE_DISCRETE=1`, `SCENE_VERIFY_BLOCKS=1`, rồi `node tests/highres_fixture.browser.cts`. Fixture kiểm tra ghép patch độc lập, pixel ngoài mask, cache, sửa riêng khối SFX và khóa khối. Ảnh và model không được đưa vào Git.

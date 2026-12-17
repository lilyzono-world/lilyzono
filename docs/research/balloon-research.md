# Bóng thoại dính/chồng nhau: nguồn tham khảo và bổ sung bước 2

Đọc mã nguồn ngày 2026-11-04. Các bản nguồn để đối chiếu nằm ở `build/research-balloons/` (không đưa vào bản phân phối).
File dưới đây ghi lại thuật toán tham khảo, phiên bản và phạm vi áp dụng để có thể kiểm tra lại.

| Nguồn | Commit đã đọc | Giấy phép trong repo | Phần hữu ích |
|---|---|---|---|
| [meangrinch/MangaTranslator](https://github.com/meangrinch/MangaTranslator) | `e347a09e024d11702441dd3637f044fdd8990ccb` | Apache-2.0 | `core/image/detection.py`: parent/child mask, seed theo vùng chữ, chia phần chồng theo cách bố trí và chọn đường cắt không đi qua chữ |
| [Ashu11-A/Manga-Segment](https://github.com/Ashu11-A/Manga-Segment) | `2c9776722f071949c7454fa54197dc32a94b25e5` | AGPL-3.0 | `src/algorithms/yolo/segmenter.py`: giữ mask từng instance cùng nhãn, thay vì coi mọi điểm trắng là một bóng; tài liệu có lớp speech/thought/caption/text |
| [igun997/manga-translator](https://github.com/igun997/manga-translator) | `1397af38e3464cdf4931c705857b8bef015030dc` | MIT; model được ghi Apache-2.0 | `balloon_detector.py`: kết hợp hình học với phân đoạn; mask mỗi bóng được thu vào để tránh đọc lẫn chữ hàng xóm |

Đây là ba hướng bổ sung nhau. Mask phân đoạn giúp tìm lòng bóng nhưng vẫn có thể gộp các bóng dính nhau:
[issue #40 của MangaTranslator](https://github.com/meangrinch/MangaTranslator/issues/40) mô tả đúng lỗi YOLO + SAM2
gộp mask rồi OCR đọc lẫn hai bóng. Chỉ thay model không bảo đảm giải quyết được bóng đôi.

## Áp dụng trong Lilyzono

Phần triển khai riêng nằm ở `app/core/balloons.py`, dùng OpenCV/NumPy đã có trong dự án. Các repo trên là tài liệu
đối chiếu; mã nguồn và các model của chúng không được nhúng vào ứng dụng.

1. Giữ riêng **khung chữ** và **lòng bóng**. Chỉ bỏ các pixel được mask nhận là chữ khi dò viền; không tô trắng cả
   khung chữ lớn vì khung đó có thể đi qua đường viền giữa hai bóng.
2. Khi có viền trong, hai phần lòng bóng là hai thành phần liên thông riêng. Khi viền đã nối thành một cụm,
   dùng distance transform để tìm lõi dày, kiểm tra đường nối giữa chúng có chỗ thắt thực sự.
3. Các cực đại của cùng một ôvan phải vẫn nối nhau ở ngưỡng kiểm tra. Một chỗ thắt sâu của bóng đôi không phải
   nhiều răng cưa quanh bóng suy nghĩ. Chỉ tính đầu nhọn lồi khi nhận dạng bóng có tia; không tính chỗ lõm.
4. Dùng nét chữ để xác nhận có thoại trong các thùy. Đuôi rộng hoặc thùy trống không đủ để thay loại bóng.
   Kiểm tra độ lồi và độ ngoằn ngoèo của đường viền để loại nền trắng của ô tranh luồn quanh nhân vật/đồ vật.
   Độ trắng tham chiếu theo giấy của trang, loại nền lưới chấm bị nhầm là lòng bóng.
5. Khung model gộp nhiều thùy chỉ được tách khi có đủ nét chữ ở mỗi phần, phần lớn nét được giữ lại và đường
   chia không cắt một thành phần nét chữ. Một ôvan chứa nhiều cột tiếng Nhật được giữ nguyên.
6. Vùng sửa tay không bị tự chia. Các khung con đã nhận ra được ghép lại với ID cũ khi nhận diện lại, giữ bản dịch,
   loại bóng và các chỉnh sửa tay. Bằng chứng nhóm/thùy nằm trong trường `balloon` của mỗi vùng.
7. Bước 2 có AI nhận thêm nhóm, số thùy, loại đường viền cục bộ và đường viền minh hoạ trên ảnh đánh ID. Các gợi ý
   này là bằng chứng hình học; AI vẫn phải xét đường viền gốc và báo không chắc khi viền hở/che khuất.

## Kiểm tra

- `tests/test_balloons.py`: bóng đôi ngang/dọc/chéo, ba bóng, thùy không đều, bóng chồng có viền trong,
  ôvan nhiều cột, chữ đi qua chỗ nối, đuôi/thùy trống, SFX, nền trắng hở, giữ ID và sửa tay khi chạy lại,
  kiểm tra gợi ý gửi vào bước phân loại. Ảnh kiểm thử tự vẽ, không kèm trang manga của bên thứ ba.
- `tools/evaluate_balloons.py`: chạy detector hiện có và ghi ảnh đối chiếu trước/sau cùng báo cáo JSON.
  Đọc ảnh đầu vào; các kết quả chỉ ghi trong thư mục output được chỉ định.

```powershell
.venv\Scripts\python -m unittest discover -s tests -p test_balloons.py -v
.venv\Scripts\python tools/evaluate_balloons.py input/001.png --output output/balloon-check
```

`--cache <thư mục>` lưu mask và khung detector để đối chiếu nhiều phiên bản hình học trên cùng một đầu ra detector.
Cache kiểm tra thời gian sửa và kích thước ảnh trước khi dùng lại.

## Bổ sung cho bóng đôi hở viền (R02)

Khi chữ SFX ngắt viền ngoài, lòng bóng có thể thông ra nền trắng của cả ô tranh và khiến mask bóng mất hiệu lực.
Bước 2 thử nối khe hở theo bốn hướng trong
vùng nhỏ quanh khung chữ. Độ dài thử phụ thuộc kích thước khung chữ và có giới hạn; bóng đã kín không cần bước này.
Đường viền đề xuất được đưa về các nét viền gốc gần nhất để giữ độ cong, thay vì dùng nguyên mask bị co bởi phép đóng.
Chỉ nhận khi phần lớn viền có nét gốc hỗ trợ, đoạn suy ra ngắn, lòng bóng đủ trắng/gọn, giữ ít nhất 90% nét chữ và có
ít nhất hai lõi mang chữ. Kiểm tra không cắt nét chữ và khóa sửa tay vẫn áp dụng khi chia. Chỉ thêm đường đóng vào
mask phân tích; ảnh gốc, mask chữ và các nét SFX không bị sửa.

- Test tự vẽ bổ sung: khe hở lớn hơn 3px, bốn góc xoay, ôvan đơn hở, mất quá nhiều viền, vùng khóa sửa tay,
  tích hợp workflow giữ SFX và ID khi nhận diện lại.

## Khung gộp cả trong/ngoài bóng, phân loại viền và ứng viên SFX

- Một khung detector có thể ôm hai thùy **và** chữ trên thẻ/phần tranh ngoài bóng. Không chỉ nới ngưỡng 10%:
  phân hoạch trên toàn khung chữ, gán nguyên thành phần nét cho từng thùy, rồi gom phần ngoài thành vùng `free` riêng.
  Kiểm tra không cắt nét, giữ phần ngoài nằm xa hơn cả bounding box của lòng bóng và giữ khóa sửa tay. Mask chữ được
  dùng cho cả chữ đen và chữ trắng; không bỏ pixel chữ chỉ vì màu sáng. Vùng ngoài quá nhỏ được đánh dấu cần kiểm tra.
- Loại bóng là hình học, khác loại font/độ đậm. Bước 2 không còn lấy nhãn chữ đậm để suy ra `ray`; bằng chứng viền của
  bóng đơn cũng được dùng như bóng đôi. Ô chữ nhật cần các cạnh thẳng đối diện theo cả hai trục; hai cạnh ô tranh cắt ngang
  một bóng ôvan không đủ biến nó thành ô vuông. Bóng mây có nhiều chỗ lõm vẫn được nhận là mây khi có một chỗ lõm sâu.
- `app/core/text_candidates.py` chỉ lọc ứng viên `sfx` chưa có khung chắc chắn, giữ nguyên khung thoại model và vùng sửa
  tay. Đối chiếu nét với đoạn viền tranh đã quan sát, kiểm tra góc vuông, chấm nền lặp thành lưới và cụm sao rỗng nhỏ.
  Không loại một ứng viên chỉ vì các nét của nó nhỏ/thưa; giữ dấu ba chấm trên giấy trắng, SFX nét mảnh/viền trắng và
  chữ trắng trên nhãn đen. Khi một nét chữ thật dính vào tranh, chỉ sự liên thông không đủ để loại cả vùng lớn.

- Test tự vẽ thêm khung trộn trong/ngoài (chữ đen/trắng), khóa vùng trộn, mây có một chỗ lõm sâu, chữ đậm trong ô
  vuông, ôvan bị cắt bởi hai cạnh, lưới chấm, góc viền, sao rỗng, dấu ba chấm, SFX thật và nhãn đen có chữ trắng.

## Bảo toàn các nét chữ khi chia thùy

- Chỉ thử ngưỡng cổ nối rộng hơn khi contour có chỗ lõm đủ sâu; không chia ôvan đơn chỉ vì có nhiều cột chữ.
  Bỏ điều kiện mỗi phần phải chiếm 15% tổng chữ, giữ ngưỡng nét tối thiểu và kiểm tra lòng bóng.
- Gom các nét gần nhau trước khi bỏ phiếu gán thùy. Cụm chữ thuộc rõ một phía được chuyển nguyên vẹn;
  cụm thực sự đi ngang hai thùy và không có phía chiếm ưu thế giữ nguyên khung, đánh dấu kiểm tra.
- Kiểm tra lòng bóng kín trên toàn trang trước khi cắt ROI để không nối giả viền của một bóng cao đã kín.
  Một ô tranh kín có nhân vật bên trong không đủ để bỏ qua phục hồi viền của bóng hở bên trong nó.
- Phân tích các vòng đuôi suy nghĩ trên ảnh gốc; kiểm tra hướng tia rời quanh chữ; xác minh viền đen quanh
  chữ trắng trước khi coi nó là ô lời dẫn. Những vùng không chứng minh được viền giữ chữ và gán `free`/cần kiểm tra.
  Với ôvan hở ngắn, chỉ chấp nhận ellipse có phần lớn chu vi được nét gốc hỗ trợ.
- Nhị phân hóa mask chữ trước khi thu nhỏ rồi giữ pixel có đóng góp vào ảnh thu nhỏ. Cách này tránh làm mất
  nét nhỏ có xác suất vừa trên ngưỡng khi thay một khung gộp bằng các khung con. Không sửa ảnh gốc hay mask gốc.

Công cụ benchmark nhận mốc tùy chọn qua `--annotations`. JSON chứa khóa `pages` với tên file ảnh, kích thước
`size` theo thứ tự rộng và cao, cùng các nhóm `pairs` cần tách và `single` cần giữ chung. Mỗi nhóm có `name`
và danh sách `points` theo tọa độ pixel. Công cụ trả mã lỗi khác 0 khi kết quả sai mốc, mất nét hoặc thiếu ảnh.

## Giới hạn còn lại

Thuật toán này ưu tiên bóng sáng và chỗ thắt/viền có đủ bằng chứng. Viền hở lớn, bóng tối, bóng chồng sâu mà
mất đường phân cách, hoặc nét chữ chạm viền vẫn cần AI hoặc người dùng xác nhận. Nó không tự suy ra hai câu độc lập
chỉ từ khoảng cách giữa các cột chữ. Chưa đánh giá một model instance segmentation mới trên toàn bộ dữ liệu có nhãn;
nếu bổ sung model sau này, cần giữ lớp chia thùy và kiểm tra đường tách, thay vì chỉ thay detector.

Vẫn có SFX lớn/nét xám/chữ trắng bị bỏ sót, sao/hoa/cá bị nhận nhầm
là SFX, bóng sát cạnh tranh chưa chắc loại và loại của hai phần trong một số bóng suy nghĩ chưa đồng nhất.
Thử nghiệm dùng OCR để loại ứng viên chưa được đưa vào pipeline vì vẫn đọc hình trang trí thành chữ và nghi ngờ
cả SFX thật. Bản này không thêm model, không tự xóa ứng viên bằng độ tin cậy OCR và chưa xác minh lại việc tạo layer
trong Photoshop. Cần bộ nhãn toàn trang độc lập để đo precision/recall và phân loại, không suy ra độ chính xác 100%
từ các mốc tách bóng.

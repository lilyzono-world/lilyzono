# Hướng dẫn sử dụng Lilyzono

**Lilyzono** giúp bạn đọc, dịch, xóa chữ và dàn chữ trên tệp truyện cá nhân ngay trong trình duyệt. Ứng dụng không còn tích hợp AniList hay cung cấp danh mục truyện công khai.

[Mở Lilyzono](https://lilyzono.pages.dev/) · [Trang dự án](../../README.vi.md) · [Góp ý và báo lỗi](https://github.com/lilyzono-world/lilyzono/issues/new/choose)

## Dùng trên web

Chưa có tệp? Mở [Hướng dẫn nhanh](https://lilyzono.pages.dev/#guide) để thử dịch một trang, sửa lời thoại và sắp xếp Tủ truyện bằng truyện mẫu. Hướng dẫn tự mở lần đầu trên trang chủ. Bấm **Bỏ qua** hoặc `Esc` để đóng, rồi mở lại bằng **Hướng dẫn** trên thanh đầu trang hoặc **Trợ giúp → Hướng dẫn** trong Studio.

### Đọc và dịch

1. Vào [Đọc → Mở từ máy](https://lilyzono.pages.dev/#local), chọn ảnh, CBZ, ZIP hoặc thư mục chương. Bạn cũng có thể kéo thả tệp hoặc dán ảnh bằng `Ctrl+V`.
2. Chọn cách dịch phù hợp: **Google Dịch**, **API Key riêng** (hỗ trợ Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc tùy chỉnh, có tùy chọn chỉ nhớ trong phiên), **AI trên máy** (**Index-Translate 9B** / **Hy-MT3 1.8B**), hoặc **JVR 7** / **JVR 7 Lite** (chuyên Nhật → Việt).
3. Chọn **Đọc gốc** để xem ngay hoặc dịch thử từng trang trước khi xử lý cả chương.

### Quét chương

Mở [Quét chương](https://lilyzono.pages.dev/#scan) và tích ô xác nhận bạn có quyền xử lý nội dung. Xác nhận chỉ áp dụng cho một lượt quét hoặc nhập, không lưu cho lần sau. Nếu hủy chọn tab, hãy xác nhận lại trước khi thử tiếp.

| Nguồn | Thao tác |
| --- | --- |
| Tab trình duyệt | Bấm **Chia sẻ tab & quét**, chọn tab, rồi bấm **Xong · Xem chương** để kiểm tra kết quả. Nếu trình duyệt không hỗ trợ, dùng ảnh chụp. |
| Ảnh chụp màn hình | Bấm **Chọn ảnh chụp** rồi kiểm tra thứ tự trang trước khi đọc hoặc dịch. |
| Bản quay màn hình | Chọn **Quét video → Chọn video** (tối đa 10 phút và 512 MB). Dùng **Chỉnh khung** để sửa phần cắt tự động hoặc **Tải ảnh** để lưu trang mà không cần dịch. |

### Tủ truyện và sao lưu

Vào [Đọc → Tủ truyện](https://lilyzono.pages.dev/#library) để lọc theo tên, đánh dấu yêu thích và đọc tiếp. Các bộ từng theo dõi vẫn giữ tiến độ và ghi chú. Ứng dụng dùng chữ viết tắt thay ảnh bìa ngoài và không khôi phục liên kết nhà xuất bản từ bản sao lưu cũ.

Dùng **Sao lưu → Khôi phục** hoặc **Mã đồng bộ** để chuyển tiến độ, các mục trong tủ và sổ tay giữa các trình duyệt. **Bản sao lưu không chứa ảnh trang truyện.** Giữ riêng tệp gốc và dự án LZP. Không đăng bản sao lưu, mã đồng bộ hay API Key trong báo lỗi công khai.

### Chỉnh sửa và xuất tệp

1. Dùng tab **Chỉnh sửa** để mở Studio: **Xóa chữ** tìm vùng chữ và phục hồi nền; **Dàn chữ** đặt lời thoại từ bản dịch tự động hoặc tệp lời thoại trong tab **Chọn Model xử lý ảnh** (`.txt`, `.docx`, `.xlsx`); xuất một trang PNG/PSD hoặc cả bộ ZIP.

   Thanh công cụ nổi áp dụng cho trang đang chọn. Dùng **Chỉnh khung thoại** để kéo vùng chữ trên ảnh, **Cọ vẽ** để vẽ lên lớp riêng, **Tẩy nét vẽ** để bỏ nét trên lớp đó và các nút **+ / −** để thu phóng. PNG, PSD và LZP lưu nét vẽ, còn PSD giữ lớp **Nét vẽ** riêng.

   Lilyzono tự tách nét chữ ở các vùng đã có bản dịch. Comic Text Detector tạo mặt nạ và LaMa Manga phục hồi nền phức tạp ngay trong trình duyệt. Vùng chữ cảnh hoặc SFX còn thiếu mặt nạ giữ nguyên chữ gốc. Dùng **Khoanh chữ gốc** để chỉnh vùng có sẵn hoặc **Khoanh chữ cần xóa** để tạo vùng mới. Chọn **SFX** trong **Kiểu chữ** để dùng font hiệu ứng của bộ Typeset Gái Băng. PSD tách lớp xóa chữ và lớp chữ dịch. LZP lưu vùng khoanh để chỉnh tiếp. [Model Comic Text Detector](https://huggingface.co/mayocream/comic-text-detector-onnx) · [Mã nguồn và giấy phép upstream](https://github.com/dmMaze/comic-text-detector)
2. Dùng **Lưu dự án LZP** để lưu ảnh, vùng chữ và bản dịch. **Mở dự án LZP** đọc được cả định dạng mới và dự án Qt cũ. Khi mở dự án Qt cũ, các lớp ảnh nhìn thấy được ghép vào lớp nền đã sửa, còn thoại tiếp tục chỉnh được trong trình dàn chữ.
3. Dùng **Mở PSD / PSB** hoặc **Chỉnh lớp ảnh** trên trang kết quả. Có thể đổi tên, ẩn, đổi thứ tự, di chuyển, xoay, chỉnh cỡ lớp, thêm chữ, dùng cọ, tẩy, sao chép vùng ảnh hoặc tô vùng chọn tự do. Trình chỉnh sửa đọc PSD/PSB RGB và xám, chuyển về 8 bit mỗi kênh khi chỉnh sửa và xuất PNG hoặc PSD. Mặt nạ ảnh được gộp vào lớp khi nhập. Một số hiệu ứng và lớp cắt có thể hiển thị khác. [Bộ mẫu PSD/PSB của Webtoon](https://github.com/webtoon/psd)

### Quyền sử dụng và dữ liệu

Chỉ mở, quét, dịch hoặc chỉnh sửa nội dung bạn có quyền sử dụng cho mục đích đó và tuân thủ điều khoản của nguồn. Việc tích ô xác nhận không cấp quyền phát hành bản dịch hay chia sẻ tác phẩm. [Miễn trừ trách nhiệm và bản quyền](https://lilyzono.pages.dev/disclaimer.html)

Khi dùng **Google Dịch**, văn bản được gửi tới Google. Với **API Key** riêng, nhà cung cấp có thể nhận văn bản hoặc ảnh tùy thiết lập. Nếu không muốn gửi nội dung cho dịch vụ dịch trực tuyến, hãy chọn bộ dịch chạy trên máy. Lần đầu bạn vẫn cần mạng để tải mô hình.

### Tính năng nâng cao

**Smart Reader:** Mở chương từ máy, rồi chọn **Dịch trang** hoặc bật **Tự dịch trước** (2–3 trang) nếu muốn. Tự dịch trước mặc định tắt. Reader chỉ gắn ảnh gốc vào các trang đang xem và vùng lân cận, thu hẹp vùng này khi đọc chương dài hoặc dùng thiết bị ít RAM. Việc này không xóa tệp gốc hay bản dịch. **Dịch bóng thoại** nhận dạng vùng bạn chọn trước; chỉ khi bấm nút dịch, bộ dịch mới xử lý đoạn văn bản đó. Chọn bố cục **Tự động** theo ảnh hoặc lưu chương ngoại tuyến để giữ các trang gốc trong trình duyệt. Có thể đọc khi mất mạng nếu trang web và chương đã được lưu; bộ dịch trực tuyến vẫn cần mạng. Giới hạn ghim ngoại tuyến: 12 chương, tối đa 256 MiB, tùy dung lượng trình duyệt.

**Ngữ cảnh bản dịch:** Có thể lưu văn phong, tên nhân vật, xưng hô và thuật ngữ theo bộ truyện. Khả năng áp dụng tùy bộ dịch; các API hỗ trợ ngữ cảnh dùng các mục đã bật làm tham chiếu khi dịch.

**Studio nhiều chương:** Mở **Theo lô** để thêm CBZ/ZIP hoặc thư mục chương, xử lý lần lượt, tạm dừng/thử lại và xuất PNG, CBZ, PDF hoặc PSD theo chương. Trên trình duyệt hỗ trợ, **Lưu trực tiếp vào ổ đĩa…** ghi dần PNG/PSD trong ZIP hoặc CBZ vào tệp bạn chọn (nhiều CBZ đóng chung trong ZIP, tạo lần lượt từng chương). PDF và trình duyệt khác vẫn dùng nút tải thông thường. Lõi Rust tính CRC theo khối tối đa 4 MiB mà không cần nạp cả tệp vào WASM. Giới hạn dữ liệu đóng ZIP là 512 MiB; nếu vượt, xuất riêng từng chương. Hàng đợi giữ trong tab, nên lưu kết quả trước khi đóng; bản nháp tự lưu dùng cho dự án đang chỉnh. Dùng **Kiểm tra bản dịch** để rà soát toàn bộ trang của dự án trước khi xuất. Cảnh báo giúp tìm chữ chưa dịch, vùng thiếu hoặc tràn khung và thuật ngữ không nhất quán, không thay việc đọc soát.

Rust/WASM xử lý thứ tự đọc, ghép kết quả OCR với bóng thoại, dàn chữ, PSD và ZIP. Trình duyệt gọi TextDetector, Canvas và ONNX Runtime Web. [Kiến trúc OCR tại trình duyệt](https://github.com/qduc/ocr) · [Pipeline Koharu](https://github.com/koharu-rs/koharu/blob/34db92e/crates/koharu-pipeline/README.md)

[Cách Lilyzono áp dụng lõi redraw và dịch của Koharu](koharu-pipeline.md)

**Xử lý trên web:** HighRes và LaMa chạy trực tiếp bằng ONNX/WebGPU, không cần Native hoặc kết nối localhost. Ưu tiên NVIDIA khi trình duyệt cung cấp adapter đó; giữ nguyên FP32, đầu vào 1920 px và chỉnh từng khối. Rust/WASM chuẩn bị đầu vào HighRes theo dải 32 hàng; bản TypeScript dự phòng vẫn chạy được khi trình duyệt còn giữ lõi cũ. Các yêu cầu trùng ảnh, chiều đọc và chế độ trong cùng worker dùng chung một lần nhận diện. Phiên HighRes được giải phóng sau 90 giây không dùng trên GPU hoặc 150 giây trên CPU. [Kiểm thử và hướng dẫn chọn GPU](web-gpu-benchmark.md).

## Dùng Index-Translate 9B trên web

Trong **Thiết lập → Index / Hy-MT3**, chọn **Index-Translate 9B**, ngôn ngữ đích rồi bấm **Dịch và dàn chữ**. Áp dụng cả ảnh tải lên và chương raw. Không cần cài hay bật llama-server, không kết nối máy chủ của người phát triển.

Lần đầu trình duyệt tải [Index-Translate-9B Q4_K_M](https://huggingface.co/IndexTeam/Index-Translate-9B-GGUF) khoảng 5,8 GB vào bộ nhớ đệm OPFS. Model chạy bằng [wllama 4](https://github.com/ngxson/wllama), dùng WebGPU khi có và WASM đa luồng. Nên dùng máy tính có ít nhất 16 GB RAM; bộ nhớ GPU, dung lượng trống và giới hạn của trình duyệt cũng ảnh hưởng khả năng chạy. Không đảm bảo chạy trên mọi điện thoại. Trang cần HTTPS và header COOP/COEP như `site/_headers`.

Chỉ tải model khi bắt đầu dịch; giao diện hiện tiến độ tải/nạp. Các lần sau dùng lại model đã lưu, trừ khi trình duyệt xóa bộ nhớ đệm. Chỉ giữ một model dịch trong bộ nhớ và xử lý lần lượt các yêu cầu để tránh nhân đôi tải RAM. Nội dung dịch không rời thiết bị trong hai chế độ này. Google Dịch vẫn là một chế độ riêng gửi văn bản tới Google.

Nếu trình điều khiển WebGPU dừng trong lúc dịch, Lilyzono giải phóng worker lỗi và thử lại đúng model đã lưu bằng CPU đa luồng một lần. Cách này có thể chậm hơn; không chuyển sang máy chủ dịch. Các trang tiếp theo trong cùng tab tiếp tục dùng CPU cho model đó.

## Dịch trước với Index-Translate 9B

1. Vào **Thiết lập → Chọn Model xử lý ảnh → Tải dự án OCR cho Index-Translate**. Có thể dùng dự án LZP v2 đã chứa chữ Nhật.
2. Công cụ CLI Rust tích hợp sẵn vẫn cần llama-server tại `127.0.0.1:8787`, alias `index-translate-9b` (không phải chế độ chạy trong trình duyệt). Bật server với model Index GGUF rồi chạy lệnh từ thư mục Lilyzono. Thêm `--guide thuat-ngu.txt` nếu có tệp UTF-8 chứa tên và cách xưng hô.

   ```powershell
   cargo run --release -- translate-index lilyzono-ocr.lzp lilyzono-vi.lzp
   ```

3. Dùng **Mở dự án LZP** để xem bản dịch theo đúng vùng chữ. Chọn đuôi `.txt` để xuất thoại cho tab **Chọn Model xử lý ảnh** khi các vùng cần ghép đều có bản dịch.

Mỗi trang được dịch theo thứ tự đọc và có thể dùng tối đa bốn trang trước làm ngữ cảnh. Công cụ giữ lời thoại đã có, trừ khi bật `--replace`. Vùng chưa đọc được OCR giữ chữ gốc trong LZP. [Luồng xác thực từng trang của Koharu](https://github.com/koharu-rs/koharu/blob/main/crates/koharu-pipeline/src/stages/translate/turn.rs)

## Lilyzono for Photoshop

[Tải Lilyzono for Photoshop 1.1](https://lilyzono.pages.dev/downloads/Lilyzono-for-Photoshop-1.1.zip).
Giải nén toàn bộ gói để sử dụng trên Windows. Cầu nối đã tích hợp trực tiếp trong
`lilyzono-web.exe` (không cần Node.js); chỉ cần Chrome hoặc Edge để chạy bộ xử lý ảnh ở chế độ nền.
Vào **File → Scripts → Browse…** trong Photoshop rồi chọn `Lilyzono.jsx`.
Dùng **Xóa chữ** để phục hồi nền. Sau khi tải bản dịch, **Typeset truyện**
đặt các lớp chữ Photoshop chỉnh sửa được vào khung đã nhận diện, phía trên
lớp ảnh hoặc lớp nền đã phục hồi trong nhóm **Lilyzono**.
Sau khi tải bản dịch, dùng **Font khung thoại…** để xem các khung đã nhận
diện và chọn font Photoshop cho một khung hoặc các khung cùng loại.

Để tạo gói, chạy `npm run build`, `npm run build:photoshop` và
`cargo build --release --locked --bin lilyzono-web`, rồi chạy
`target/release/lilyzono-web.exe package-photoshop dist/downloads/Lilyzono-for-Photoshop-1.1.zip`.

## Thống kê tính năng theo ngày

### Người dùng Studio và Đọc truyện

Trong GA4, mở **Báo cáo → Mức độ tương tác → Trang và màn hình**. Chọn **Tiêu đề trang và loại màn hình**, rồi xem cột **Số người dùng đang hoạt động** của hai dòng **Lilyzono – Studio** và **Lilyzono – Đọc truyện**. Lượt chỉ mở trang chủ được ghi vào **Lilyzono – Thư viện**. Một người dùng có thể xuất hiện ở cả hai dòng nếu họ mở Studio và đọc một chương trong kỳ báo cáo. [Báo cáo Trang và màn hình](https://support.google.com/analytics/answer/12926732)

Nếu cần đếm mọi người dùng đã mở từng khu vực, dùng **Explore → Free form**, đặt **Page title and screen class** vào hàng, **Total users** vào giá trị và lọc **Event name** bằng `page_view`. Khi kiểm tra trong DebugView, mỗi lần chuyển sang màn hình khác sẽ có một `page_view` với tiêu đề tương ứng. [Đo lường ứng dụng một trang](https://developers.google.com/analytics/devguides/collection/ga4/single-page-applications)

### Số lượt sử dụng theo tính năng

Trong GA4, mở **Explore → Free form**. Thêm **Date** và **Event name** vào hàng, rồi thêm **Total users** (số người dùng) và **Event count** (số lượt dùng) vào giá trị. Lọc **Event name** bắt đầu bằng `lilyzono_feature_` và **Hostname** bằng `lilyzono.pages.dev` để xem riêng bản web. [Báo cáo sự kiện GA4](https://support.google.com/analytics/answer/12926615)

| Sự kiện GA4 | Số lượt |
| --- | --- |
| `lilyzono_feature_cleanup_keep_sfx` | Xóa chữ ở chế độ giữ SFX |
| `lilyzono_feature_cleanup_remove_sfx` | Xóa chữ ở chế độ xóa cả SFX |
| `lilyzono_feature_ocr` | OCR khi dịch hoặc xuất dự án OCR |
| `lilyzono_feature_typeset` | Dàn chữ từ bản dịch tự động hoặc bản có sẵn |
| `lilyzono_feature_export_png`, `lilyzono_feature_export_psd` | Xuất một trang PNG hoặc PSD |
| `lilyzono_feature_export_png_zip`, `lilyzono_feature_export_psd_zip` | Xuất nhiều trang PNG hoặc PSD trong ZIP |

Một tác vụ có thể dùng nhiều tính năng. Xem **Event count** của từng dòng để biết số lượt của tính năng tương ứng.

### Bộ đếm tổng số lượt sử dụng (GA4 Usage Counter)

Ngoài chi tiết từng tính năng, web gửi thêm bộ đếm tổng hợp cho GA4 (không lưu tên tệp hay nội dung thoại):

| Sự kiện GA4 | Ý nghĩa & Chỉ số nên xem |
| --- | --- |
| `lilyzono_usage` | Tổng số lượt sử dụng trên toàn trang (**Event count** = số lượt, **Total users** = số người, **Event value** = tổng số trang xử lý) |
| `lilyzono_usage_<action>` | Chi tiết theo nhóm thao tác: `translate`, `cleanup`, `detect_ocr`, `typeset`, `read`, `edit`, `export`. Nhóm `search` chỉ còn trong dữ liệu lịch sử |
| `lilyzono_usage_milestone` | Cột mốc tích lũy trên thiết bị (`milestone`: 1, 5, 10, 25, 50, 100, 250, 500, 1000) |

Mỗi sự kiện đếm kèm các thông số `page_count`, `session_uses`, `total_uses`, `total_pages`, `active_days` và `is_first_use` để phân tích tần suất quay lại ngay trong GA4 Explore.

Để xem số người và số lần bấm theo từng nút, dùng bộ lọc **Event name** bắt đầu bằng `lilyzono_button_`. Lượt bấm được ghi khi người dùng kích hoạt nút, kể cả khi thao tác sau đó gặp lỗi hoặc bị hủy.

Mỗi lần chạy một tác vụ xử lý nhiều trang ghi một lượt cho mỗi tính năng đã thực sự dùng, kể cả khi dừng sau một phần kết quả. Các chỉnh sửa liên tiếp trong cùng một nhóm hoàn tác và các bước cuộn trong cùng một lần thu phóng được tính chung một lượt. Hai thao tác riêng biệt vẫn được tính đủ khi thực hiện nhanh liên tiếp.

## Chạy web trên máy

```powershell
cargo run --release -- desktop
```

Lệnh `desktop` mở Lilyzono trong trình duyệt tại `http://127.0.0.1:16342/`. Địa chỉ cố định giúp trình duyệt dùng lại cache model giữa các lần mở. Chạy `cargo run --release` để phục vụ giao diện web cục bộ (mặc định bind `127.0.0.1:8000`). Biến `PORT` và `LILYZONO_HOST` cấu hình chế độ máy chủ. Có thể triển khai bằng Docker.

Xem thông tin và cây lớp của PSD/PSB bằng `cargo run --release -- psd-info tap-tin.psb`.

## Dùng Hy-MT3 Nhật → English

Trong **Thiết lập → Index / Hy-MT3**, chọn **Hy-MT3 · Nhật → English** ở mục **Model dịch trong trình duyệt**. Chế độ này khóa đích English, áp dụng cả ảnh tải lên và chương raw. Model mặc định vẫn là Index-Translate 9B.

Bấm **Dịch và dàn chữ** để tự tải bản chính thức [Hy-MT3-1.8B Q4_K_M](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF), khoảng 1,35 GB. Model được lưu trên thiết bị và chạy bằng WebGPU/WASM ngay trong trình duyệt. Nên dùng thiết bị có ít nhất 8 GB RAM; máy yếu có thể không đủ bộ nhớ. Không cần llama-server hoặc quyền truy cập mạng cục bộ.

Lilyzono dùng OCR và dàn chữ hiện có, prompt dịch JSON với ngữ cảnh trang trước, kiểm tra mã từng khung và thử lại khi thiếu câu. Không tự chuyển sang máy chủ hay model khác khi có lỗi. Hướng dẫn prompt theo [Tencent Hy-MT3](https://github.com/Tencent-Hunyuan/Hy-MT3). Cả model lẫn WASM đều được ghim phiên bản để bộ nhớ đệm và bản triển khai nhất quán.

## Dùng JVR (Nhật → Việt chuyên manga)

Trong mục **Bản dịch**, chọn tab **JVR**, chọn phiên bản phù hợp rồi bấm **Cài đặt JVR** để tải model một lần (lưu trong OPFS của trình duyệt) hoặc bấm **Dịch và dàn chữ** / **Dịch JVR và dàn chữ chương này** để tự tải và dịch ngay:
- **JVR 9 Quality** ([Gemma 4 12B QAT, 4 phần GGUF](https://huggingface.co/surinatheworld/JVR/tree/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality), **~6,72 GB**, khuyến nghị **≥ 12 GB RAM**): dịch Nhật → Việt theo nhóm câu có đánh số, hỗ trợ từ điển tên riêng và cặp xưng hô. Giới hạn suy luận ở 768 token.
- **JVR 7 Lite** (`gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` từ [surinatheworld/JVR](https://huggingface.co/surinatheworld/JVR), **~4,2 GB**, khuyến nghị **≥ 8 GB RAM**): nhẹ, chạy ổn trên máy phổ thông.
- **JVR 7** (`gemma-4-26B-A4B-it-UD-Q4_K_M.gguf` từ [surinatheworld/JVR](https://huggingface.co/surinatheworld/JVR), **~15,8 GB**, khuyến nghị **≥ 24 GB RAM**): bản đầy đủ cho máy cấu hình mạnh.

**Đã có JVR 9 Quality trên máy?** Chọn **Nhập GGUF từ máy** và chọn cùng lúc cả 4 phần hoặc tệp GGUF gốc 6,72 GB. Lilyzono kiểm tra SHA-256 và lưu vào bộ nhớ trình duyệt, không gửi tệp lên mạng. Nếu tải từ mạng bị gián đoạn, bấm **Cài đặt JVR** lần nữa để dùng lại các phần hoàn chỉnh và tải tiếp phần dở khi máy chủ hỗ trợ.

JVR 7 và JVR 7 Lite đều khóa đích **Tiếng Việt**, áp dụng trực tiếp từ điển 105 SFX Nhật → Việt, bộ lọc chặn SFX romaji và tự động khóa cặp xưng hô qua lịch sử các trang trước theo [lilyzono-rs/JVR](https://github.com/lilyzono-rs/JVR).

## Dùng API Key

Trong mục **Bản dịch**, chọn **API Key**, chọn nhà cung cấp (**Gemini**, **OpenAI**, **OpenRouter**, **DeepSeek**, **Groq**, **Anthropic Claude** hoặc **Tùy chỉnh OpenAI-compatible**), dán khóa và nhập tên model. Bật **Chỉ nhớ API Key trong phiên này** nếu không muốn trình duyệt giữ khóa cho lần sau. Kiểm tra tùy chọn gửi ảnh và chi phí của nhà cung cấp trước khi dịch nhiều trang.

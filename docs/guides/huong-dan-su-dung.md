# Hướng dẫn sử dụng Lilyzono

**Lilyzono** giúp bạn đọc, dịch, xóa chữ và dàn chữ trên tệp truyện cá nhân ngay trên máy Windows. Ứng dụng không còn tích hợp AniList hay cung cấp danh mục truyện công khai.

[Tải app Windows](https://github.com/lilyzono-world/lilyzono/releases/latest) · [Trang dự án](../../README.md) · [Góp ý và báo lỗi](https://github.com/lilyzono-world/lilyzono/issues/new/choose)

## Dùng app

Chưa có tệp? Mở **Hướng dẫn** để thực hành trên một trang tập ngay trong Studio: quét thoại, xóa chữ, gõ bản dịch, dàn chữ, dời khung, lưu và đọc. Mỗi bước khoanh nút cần bấm và tự sang bước sau khi bạn làm xong. Trang tập được thêm vào cạnh các trang đang mở. Hướng dẫn tự mở lần đầu chạy app. Bấm **Để sau** hoặc `Esc` để đóng, rồi mở lại bằng **Hướng dẫn** trên thanh đầu trang hoặc **Trợ giúp → Hướng dẫn** trong Studio.

### Đọc và dịch

1. Vào **Đọc → Mở từ máy**, chọn ảnh, CBZ, ZIP hoặc thư mục chương. Bạn cũng có thể kéo thả tệp hoặc dán ảnh bằng `Ctrl+V`.
2. Chọn cách dịch phù hợp: **Google Dịch**, **API Key riêng** (hỗ trợ Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc tùy chỉnh, có tùy chọn chỉ nhớ trong phiên), **AI trên máy** (**Index-Translate 9B** / **Hy-MT3 1.8B**), hoặc **JVR 7** / **JVR 7 Lite** (chuyên Nhật → Việt).
3. Chọn **Đọc gốc** để xem ngay hoặc dịch thử từng trang trước khi xử lý cả chương.

### Quét chương

Mở **Quét chương** và tích ô xác nhận bạn có quyền xử lý nội dung. Xác nhận chỉ áp dụng cho một lượt quét hoặc nhập, không lưu cho lần sau. Nếu hủy chọn tab, hãy xác nhận lại trước khi thử tiếp.

| Nguồn | Thao tác |
| --- | --- |
| Tab hoặc cửa sổ | Bấm **Chia sẻ tab & quét**, chọn nguồn, rồi bấm **Xong · Xem chương** để kiểm tra kết quả. Nếu không chia sẻ được, dùng ảnh chụp. |
| Ảnh chụp màn hình | Bấm **Chọn ảnh chụp** rồi kiểm tra thứ tự trang trước khi đọc hoặc dịch. |
| Bản quay màn hình | Chọn **Quét video → Chọn video** (tối đa 10 phút và 512 MB). Dùng **Chỉnh khung** để sửa phần cắt tự động hoặc **Tải ảnh** để lưu trang mà không cần dịch. |

### Tủ truyện và sao lưu

Vào **Đọc → Tủ truyện** để lọc theo tên, đánh dấu yêu thích và đọc tiếp. Các bộ từng theo dõi vẫn giữ tiến độ và ghi chú. Ứng dụng dùng chữ viết tắt thay ảnh bìa ngoài và không khôi phục liên kết nhà xuất bản từ bản sao lưu cũ.

Dùng **Sao lưu → Khôi phục** hoặc **Mã đồng bộ** để chuyển tiến độ, các mục trong tủ và sổ tay giữa các máy. **Bản sao lưu không chứa ảnh trang truyện.** Giữ riêng tệp gốc và dự án LZP. Không đăng bản sao lưu, mã đồng bộ hay API Key trong báo lỗi công khai.

### Chỉnh sửa và xuất tệp

1. Dùng tab **Chỉnh sửa** để mở Studio: **Xóa chữ** tìm vùng chữ và phục hồi nền; **Dàn chữ** đặt lời thoại từ bản dịch tự động hoặc tệp lời thoại trong tab **Chọn Model xử lý ảnh** (`.txt`, `.docx`, `.xlsx`); xuất một trang PNG/PSD hoặc cả bộ ZIP.

   Thanh công cụ nổi áp dụng cho trang đang chọn. Dùng **Chỉnh khung thoại** để kéo vùng chữ trên ảnh, **Cọ vẽ** để vẽ lên lớp riêng, **Tẩy nét vẽ** để bỏ nét trên lớp đó và các nút **+ / −** để thu phóng. PNG, PSD và LZP lưu nét vẽ, còn PSD giữ lớp **Nét vẽ** riêng.

   Lilyzono tự tách nét chữ ở các vùng đã có bản dịch. Comic Text Detector tạo mặt nạ và LaMa Manga phục hồi nền phức tạp ngay trên máy. Vùng chữ cảnh hoặc SFX còn thiếu mặt nạ giữ nguyên chữ gốc. Dùng **Khoanh chữ gốc** để chỉnh vùng có sẵn hoặc **Khoanh chữ cần xóa** để tạo vùng mới. Chọn **SFX** trong **Kiểu chữ** để dùng font hiệu ứng của bộ Typeset Gái Băng. PSD tách lớp xóa chữ và lớp chữ dịch. LZP lưu vùng khoanh để chỉnh tiếp. [Model Comic Text Detector](https://huggingface.co/mayocream/comic-text-detector-onnx) · [Mã nguồn và giấy phép upstream](https://github.com/dmMaze/comic-text-detector)
2. Dùng **Lưu dự án LZP** để lưu ảnh, vùng chữ và bản dịch. **Mở dự án LZP** đọc được cả định dạng mới và dự án Qt cũ. Khi mở dự án Qt cũ, các lớp ảnh nhìn thấy được ghép vào lớp nền đã sửa, còn thoại tiếp tục chỉnh được trong trình dàn chữ.
3. Dùng **Mở PSD / PSB** hoặc **Chỉnh lớp ảnh** trên trang kết quả. Có thể đổi tên, ẩn, đổi thứ tự, di chuyển, xoay, chỉnh cỡ lớp, thêm chữ, dùng cọ, tẩy, sao chép vùng ảnh hoặc tô vùng chọn tự do. Trình chỉnh sửa đọc PSD/PSB RGB và xám, chuyển về 8 bit mỗi kênh khi chỉnh sửa và xuất PNG hoặc PSD. Mặt nạ ảnh được gộp vào lớp khi nhập. Một số hiệu ứng và lớp cắt có thể hiển thị khác. [Bộ mẫu PSD/PSB của Webtoon](https://github.com/webtoon/psd)

### Quyền sử dụng và dữ liệu

Chỉ mở, quét, dịch hoặc chỉnh sửa nội dung bạn có quyền sử dụng cho mục đích đó và tuân thủ điều khoản của nguồn. Việc tích ô xác nhận không cấp quyền phát hành bản dịch hay chia sẻ tác phẩm. Xem thêm mục **Miễn trừ trách nhiệm** trong app.

Khi dùng **Google Dịch**, văn bản được gửi tới Google. Với **API Key** riêng, nhà cung cấp có thể nhận văn bản hoặc ảnh tùy thiết lập. Nếu không muốn gửi nội dung cho dịch vụ dịch trực tuyến, hãy chọn bộ dịch chạy trên máy. Lần đầu bạn vẫn cần mạng để tải mô hình.

### Tính năng nâng cao

**Smart Reader:** Mở chương từ máy, rồi chọn **Dịch trang** hoặc bật **Tự dịch trước** (2–3 trang) nếu muốn. Tự dịch trước mặc định tắt. Reader chỉ gắn ảnh gốc vào các trang đang xem và vùng lân cận, thu hẹp vùng này khi đọc chương dài hoặc dùng thiết bị ít RAM. Việc này không xóa tệp gốc hay bản dịch. **Dịch bóng thoại** nhận dạng vùng bạn chọn trước; chỉ khi bấm nút dịch, bộ dịch mới xử lý đoạn văn bản đó. Chọn bố cục **Tự động** theo ảnh hoặc lưu chương ngoại tuyến để giữ các trang gốc trong app. Chương đã lưu đọc được khi mất mạng; bộ dịch trực tuyến vẫn cần mạng. Giới hạn ghim ngoại tuyến: 12 chương, tối đa 256 MiB.

**Ngữ cảnh bản dịch:** Có thể lưu văn phong, tên nhân vật, xưng hô và thuật ngữ theo bộ truyện. Khả năng áp dụng tùy bộ dịch; các API hỗ trợ ngữ cảnh dùng các mục đã bật làm tham chiếu khi dịch.

**Studio nhiều chương:** Mở **Theo lô** để thêm CBZ/ZIP hoặc thư mục chương, xử lý lần lượt, tạm dừng/thử lại và xuất PNG, CBZ, PDF hoặc PSD theo chương. **Lưu trực tiếp vào ổ đĩa…** ghi dần PNG/PSD trong ZIP hoặc CBZ vào tệp bạn chọn (nhiều CBZ đóng chung trong ZIP, tạo lần lượt từng chương). PDF vẫn dùng nút tải thông thường. Lõi Rust tính CRC theo khối tối đa 4 MiB mà không cần nạp cả tệp vào WASM. Giới hạn dữ liệu đóng ZIP là 512 MiB; nếu vượt, xuất riêng từng chương. Hàng đợi chỉ giữ khi app đang mở, nên lưu kết quả trước khi đóng; bản nháp tự lưu dùng cho dự án đang chỉnh. Dùng **Kiểm tra bản dịch** để rà soát toàn bộ trang của dự án trước khi xuất. Cảnh báo giúp tìm chữ chưa dịch, vùng thiếu hoặc tràn khung và thuật ngữ không nhất quán, không thay việc đọc soát.

Rust/WASM xử lý thứ tự đọc, ghép kết quả OCR với bóng thoại, dàn chữ, PSD và ZIP. [Pipeline Koharu](https://github.com/koharu-rs/koharu/blob/34db92e/crates/koharu-pipeline/README.md)

[Cách Lilyzono áp dụng lõi redraw và dịch của Koharu](koharu-pipeline.md)

**Tìm chữ và xóa chữ:** HighRes và LaMa chạy ngay trong app bằng ONNX Runtime: card đồ họa qua DirectML, gói CUDA tùy chọn cho NVIDIA, hoặc CPU. Đầu vào giữ 1920 px và chỉnh được từng khối. Các yêu cầu trùng ảnh, chiều đọc và chế độ dùng chung một lần nhận diện. [Chi tiết phần chạy trong app](../../desktop/README.md).

## Dùng Index-Translate 9B

Trong **Thiết lập → Index / Hy-MT3**, chọn **Index-Translate 9B**, ngôn ngữ đích rồi bấm **Dịch và dàn chữ**. Áp dụng cả ảnh tải lên và chương raw. Không cần cài hay bật llama-server, không kết nối máy chủ của người phát triển.

Lần đầu app tải [Index-Translate-9B Q4_K_M](https://huggingface.co/IndexTeam/Index-Translate-9B-GGUF) khoảng 5,8 GB vào bộ nhớ đệm OPFS. Model chạy bằng [wllama 4](https://github.com/ngxson/wllama), dùng WebGPU khi có và WASM đa luồng. Nên dùng máy tính có ít nhất 16 GB RAM; bộ nhớ GPU và dung lượng trống cũng ảnh hưởng khả năng chạy.

Chỉ tải model khi bắt đầu dịch; giao diện hiện tiến độ tải/nạp. Các lần sau dùng lại model đã lưu. Chỉ giữ một model dịch trong bộ nhớ và xử lý lần lượt các yêu cầu để tránh nhân đôi tải RAM. Nội dung dịch không rời thiết bị trong hai chế độ này. Google Dịch vẫn là một chế độ riêng gửi văn bản tới Google.

Nếu trình điều khiển WebGPU dừng trong lúc dịch, Lilyzono giải phóng worker lỗi và thử lại đúng model đã lưu bằng CPU đa luồng một lần. Cách này có thể chậm hơn; không chuyển sang máy chủ dịch. Các trang tiếp theo tiếp tục dùng CPU cho model đó.

## Dùng Hy-MT3 Nhật → English

Trong **Thiết lập → Index / Hy-MT3**, chọn **Hy-MT3 · Nhật → English** ở mục **Model dịch trong trình duyệt**. Chế độ này khóa đích English, áp dụng cả ảnh tải lên và chương raw. Model mặc định vẫn là Index-Translate 9B.

Bấm **Dịch và dàn chữ** để tự tải bản chính thức [Hy-MT3-1.8B Q4_K_M](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF), khoảng 1,35 GB. Model được lưu trên thiết bị và chạy bằng WebGPU/WASM ngay trong app. Nên dùng thiết bị có ít nhất 8 GB RAM; máy yếu có thể không đủ bộ nhớ. Không cần llama-server hoặc quyền truy cập mạng cục bộ.

Lilyzono dùng OCR và dàn chữ hiện có, prompt dịch JSON với ngữ cảnh trang trước, kiểm tra mã từng khung và thử lại khi thiếu câu. Không tự chuyển sang máy chủ hay model khác khi có lỗi. Hướng dẫn prompt theo [Tencent Hy-MT3](https://github.com/Tencent-Hunyuan/Hy-MT3). Cả model lẫn WASM đều được ghim phiên bản để bộ nhớ đệm và bản triển khai nhất quán.

## Dùng JVR (Nhật → Việt chuyên manga)

Trong mục **Bản dịch**, chọn tab **JVR**, chọn phiên bản phù hợp rồi bấm **Cài đặt JVR** để tải model một lần (lưu trong vùng dữ liệu của app) hoặc bấm **Dịch và dàn chữ** / **Dịch JVR và dàn chữ chương này** để tự tải và dịch ngay:
- **JVR 9 Quality** ([Gemma 4 12B QAT, 4 phần GGUF](https://huggingface.co/surinatheworld/JVR/tree/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality), **~6,72 GB**, khuyến nghị **≥ 12 GB RAM**): dịch Nhật → Việt theo nhóm câu có đánh số, hỗ trợ từ điển tên riêng và cặp xưng hô. Giới hạn suy luận ở 768 token.
- **JVR 7 Lite** (`gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` từ [surinatheworld/JVR](https://huggingface.co/surinatheworld/JVR), **~4,2 GB**, khuyến nghị **≥ 8 GB RAM**): nhẹ, chạy ổn trên máy phổ thông.
- **JVR 7** (`gemma-4-26B-A4B-it-UD-Q4_K_M.gguf` từ [surinatheworld/JVR](https://huggingface.co/surinatheworld/JVR), **~15,8 GB**, khuyến nghị **≥ 24 GB RAM**): bản đầy đủ cho máy cấu hình mạnh.

**Đã có JVR 9 Quality trên máy?** Chọn **Nhập GGUF từ máy** và chọn cùng lúc cả 4 phần hoặc tệp GGUF gốc 6,72 GB. Lilyzono kiểm tra SHA-256 và lưu vào vùng dữ liệu của app, không gửi tệp lên mạng. Nếu tải từ mạng bị gián đoạn, bấm **Cài đặt JVR** lần nữa để dùng lại các phần hoàn chỉnh và tải tiếp phần dở khi máy chủ hỗ trợ.

JVR 7 và JVR 7 Lite đều khóa đích **Tiếng Việt**, áp dụng trực tiếp từ điển 105 SFX Nhật → Việt, bộ lọc chặn SFX romaji và tự động khóa cặp xưng hô qua lịch sử các trang trước theo [lilyzono-rs/JVR](https://github.com/lilyzono-rs/JVR).

## Dùng API Key

Trong mục **Bản dịch**, chọn **API Key**, chọn nhà cung cấp (**Gemini**, **OpenAI**, **OpenRouter**, **DeepSeek**, **Groq**, **Anthropic Claude** hoặc **Tùy chỉnh OpenAI-compatible**), dán khóa và nhập tên model. Bật **Chỉ nhớ API Key trong phiên này** nếu không muốn app giữ khóa cho lần sau. Kiểm tra tùy chọn gửi ảnh và chi phí của nhà cung cấp trước khi dịch nhiều trang.

# Hướng dẫn sử dụng Lilyzono

**Tiếng Việt** · [English](user-guide.md)

**Lilyzono** giúp bạn dịch, xóa chữ và dàn chữ trên tệp truyện cá nhân ngay trên máy Windows. App không có danh mục truyện riêng; tab **Tủ truyện** hiện truyện của bạn và những gì các nguồn của bạn có.

[Tải app Windows](https://github.com/lilyzono-world/lilyzono/releases/latest) · [Trang dự án](../../README.md) · [Góp ý và báo lỗi](https://github.com/lilyzono-world/lilyzono/issues/new/choose)

## Dùng app

Chưa có tệp? Mở **Hướng dẫn** để thực hành trên một trang tập ngay trong Studio: quét thoại, xóa chữ, gõ bản dịch, dàn chữ, dời khung, lưu và đọc. Mỗi bước khoanh nút cần bấm và tự sang bước sau khi bạn làm xong. Trang tập được thêm vào cạnh các trang đang mở. Hướng dẫn tự mở lần đầu chạy app. Bấm **Để sau** hoặc `Esc` để đóng, rồi mở lại bằng **Hướng dẫn** trên thanh đầu trang hoặc **Trợ giúp → Hướng dẫn** trong Studio.

### Mở, dịch và đọc

1. Bấm **Chọn ảnh / CBZ**, kéo thả tệp hoặc dán ảnh bằng `Ctrl+V`. App mở ảnh, PDF, CBZ và ZIP; thêm trang nữa bằng **Thêm ảnh**.
2. Bấm tên model trên thanh đầu trang để chọn cách dịch: **Google Dịch**, **ChatGPT** (đăng nhập bằng tài khoản ChatGPT, không cần API Key; đăng nhập xong thì ChatGPT là bộ dịch, đổi lại lúc nào cũng được; nếu trang của OpenAI báo tổ chức của bạn hạn chế ứng dụng này hoặc không cho cấp quyền thì chọn tài khoản hoặc workspace cá nhân, còn với tài khoản công ty, trường học thì quản trị viên cho phép tại **Global Admin Console → External access → All Open Source Software (OSS) → Use ChatGPT plan**), **API Key riêng** (Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc tùy chỉnh, có tùy chọn chỉ nhớ trong phiên), **JVR** (chuyên Nhật → Việt), **AI trên máy** (**Index-Translate 9B** / **Hy-MT3 1.8B**) hoặc bản dịch có sẵn (`.txt`, `.docx`, `.xlsx`).
3. **Xóa chữ** tìm vùng chữ và phục hồi nền; **Dàn chữ** dịch rồi đặt lời thoại vào khung. Chạy thử một trang trước khi xử lý mọi trang.
4. Bấm **Đọc** để xem các trang toàn màn hình.

**Dải webtoon dài:** ảnh cao hơn 3.000 px và cao hơn 2,5 lần chiều rộng được tách thành trang ngay khi thêm vào. Chỗ cắt nằm ở khoảng trống giữa các khung tranh. Nếu có đoạn không có khoảng trống, Studio báo số chỗ cắt đi qua tranh để bạn xem lại. Không điểm ảnh nào bị đổi nên các trang xuất ra ghép lại được.

**Ngôn ngữ gốc:** ô **Nguồn** để sẵn **Tự động**: app đọc thử rồi tự nhận trang tiếng Nhật, Hàn, Trung hay Anh. Trang quá ít chữ có thể bị nhận nhầm; khi đó chọn thẳng ngôn ngữ rồi chạy lại trang. JVR chỉ dịch từ tiếng Nhật; Hy-MT3 dịch từ tiếng Nhật, và từ tiếng Anh khi đích là tiếng Việt.

**Ngôn ngữ đích:** Google Dịch, API Key và bản dịch có sẵn dùng được tiếng Việt, Anh, Tây Ban Nha, Bồ Đào Nha (Brazil), Indonesia, Pháp, Đức và Ý. Model trên máy chỉ dịch sang tiếng Việt hoặc tiếng Anh.

### Chỉnh sửa và xuất tệp

1. Xuất một trang PNG/PSD, hoặc cả bộ thành thư mục PNG, thư mục PSD hay một tệp PDF. Thư mục được tạo trong **Tải xuống**; bấm **Mở thư mục** ở dòng trạng thái để xem. Lần xuất trước trùng tên vẫn được giữ. Trang chưa xử lý, chẳng hạn trang không có thoại, cũng được xuất và giữ nguyên ảnh gốc.

   Thanh công cụ nổi áp dụng cho trang đang chọn. Dùng **Chỉnh khung thoại** để kéo vùng chữ trên ảnh, **Cọ vẽ** để vẽ lên lớp riêng, **Tẩy nét vẽ** để bỏ nét trên lớp đó và các nút **+ / −** để thu phóng. PNG, PSD và LZP lưu nét vẽ, còn PSD giữ lớp **Nét vẽ** riêng.

   Bấm ra ngoài ảnh để bỏ chọn; khung thoại ẩn theo. Bấm vào một bóng thoại để chọn lại, hoặc nhấn `H` để hiện mọi khung. **Hoàn tác** và **Làm lại** nằm cuối thanh công cụ bên trái, phím tắt là `Ctrl+Z` và `Ctrl+Y`. Khi đang dùng cọ hoặc xem lớp Mask, hai nút này hoàn tác nét vẽ; lúc khác thì hoàn tác chỉnh sửa thoại và khung.

   Thanh kiểu chữ nằm cố định ở đầu thẻ **Lời thoại** và áp dụng cho câu đang chọn. Nút con mắt gạch chéo trên thanh dùng để ẩn chữ. Câu đã ẩn vẫn nằm trong danh sách bên dưới; bấm **Hiện chữ** ở câu đó để bật lại.

   Lilyzono tự tách nét chữ ở các vùng đã có bản dịch. Comic Text Detector tạo mặt nạ và LaMa Manga phục hồi nền phức tạp ngay trên máy. Vùng chữ cảnh hoặc SFX còn thiếu mặt nạ giữ nguyên chữ gốc. Dùng **Khoanh chữ gốc** để chỉnh vùng có sẵn hoặc **Khoanh chữ cần xóa** để tạo vùng mới. Chọn **SFX** trong **Kiểu chữ** để dùng font hiệu ứng của bộ Typeset Gái Băng. PSD tách lớp xóa chữ và lớp chữ dịch. LZP lưu vùng khoanh để chỉnh tiếp. [Model Comic Text Detector](https://huggingface.co/mayocream/comic-text-detector-onnx) · [Mã nguồn và giấy phép upstream](https://github.com/dmMaze/comic-text-detector)
2. Dùng **Lưu dự án LZP** để lưu ảnh, vùng chữ và bản dịch của mọi trang. Bản nháp tự lưu chỉ giữ các trang đã xử lý. **Mở dự án LZP** đọc được cả định dạng mới và dự án Qt cũ. Khi mở dự án Qt cũ, các lớp ảnh nhìn thấy được ghép vào lớp nền đã sửa, còn thoại tiếp tục chỉnh được trong trình dàn chữ.
3. Dùng **Mở PSD / PSB** hoặc **Chỉnh lớp ảnh** trên trang kết quả. Có thể đổi tên, ẩn, đổi thứ tự, di chuyển, xoay, chỉnh cỡ lớp, thêm chữ, dùng cọ, tẩy, sao chép vùng ảnh hoặc tô vùng chọn tự do. Trình chỉnh sửa đọc PSD/PSB RGB và xám, chuyển về 8 bit mỗi kênh khi chỉnh sửa và xuất PNG hoặc PSD. Mặt nạ ảnh được gộp vào lớp khi nhập. Một số hiệu ứng và lớp cắt có thể hiển thị khác. [Bộ mẫu PSD/PSB của Webtoon](https://github.com/webtoon/psd)

### Gõ hoặc nói: LilyDive

Bấm **LilyDive** ở thanh trên cùng, gõ yêu cầu rồi nhấn `Enter`, hoặc nói. LilyDive chờ yêu cầu tiếp theo cho đến khi bạn bấm **LilyDive** lần nữa.

- **Không cần model** nếu yêu cầu chỉ gọi tên những thứ có trong Studio, một hoặc nhiều việc nối nhau: "mở trang 3 rồi mở lớp", "đổi sang Google Dịch rồi dịch trang 2 sang tiếng Anh", "dịch trang này bằng ChatGPT". Gõ không dấu cũng được. Chỉ cần một từ mang ý khác, như "nếu" hay "trừ", thì cả yêu cầu phải nhờ model.
- **Có model** thì làm được cả phần còn lại. Mở thẻ **Agent**, chọn ChatGPT, Ollama, LM Studio, Claude Code hoặc Gemini CLI, kết nối rồi chọn model; làm được cả khi LilyDive đang mở. Model nhận tên các nút và chữ trong các ô đang hiện, gồm cả lời thoại, nhưng không nhận ảnh và API Key.
- **Muốn nói** thì cứ nói, tiếng Việt hoặc tiếng Anh. Tiếng khác thì chọn trong danh sách cạnh nút micro, model của tiếng đó chỉ tải một lần. Micro bật cùng LilyDive, có chấm đỏ, đến khi bạn bấm **Tắt micro**. Mọi lời nghe được đều tính là yêu cầu, nên hãy tắt micro khi nói chuyện với người khác. "Dừng lại", "tạm dừng", "làm tiếp", "tắt micro" và "tắt LilyDive" dùng được bất cứ lúc nào.
- **Bấm bông hoa** để mở hoặc gấp ô nhắn, kéo để dời chỗ.
- **Cho phép** được hỏi trước khi xuất tệp, dịch bằng Google hoặc API Key và bấm nút chưa chắc vô hại. Phải bấm chuột hoặc phím; nói "đồng ý" không tính. **Auto** bỏ qua phần lớn câu hỏi này.
- **Muốn tự làm** thì bấm chuột, cuộn hoặc gõ phím. Ngừng tay 5 giây thì LilyDive làm tiếp; bấm **Tạm dừng** thì nó chờ đến khi bạn cho làm tiếp. `Esc` dừng yêu cầu, thêm lần nữa thì tắt LilyDive.

### Quyền sử dụng và dữ liệu

Chỉ mở, dịch hoặc chỉnh sửa nội dung bạn có quyền sử dụng cho mục đích đó và tuân thủ điều khoản của nguồn. Xem thêm mục **Miễn trừ trách nhiệm** trong app.

Khi dùng **Google Dịch**, văn bản được gửi tới Google. Với **ChatGPT** hoặc **API Key** riêng, nhà cung cấp có thể nhận văn bản hoặc ảnh tùy thiết lập. Nếu không muốn gửi nội dung cho dịch vụ dịch trực tuyến, hãy chọn bộ dịch chạy trên máy. Tin nhắn trong thẻ **Agent**, và yêu cầu LilyDive không tự làm được, được gửi tới model bạn đã nối. Giọng nói được nhận dạng ngay trên máy. Lần đầu bạn vẫn cần mạng để tải mô hình.

### Tính năng nâng cao

**Tên và thuật ngữ:** Mở **Lời thoại → Tên và thuật ngữ**, mỗi dòng ghi `chữ gốc = cách dịch`, ví dụ `凪 = Nagi`, tối đa 150 dòng. Hai cột chép từ Excel hoặc Google Trang tính thì dán thẳng vào được. Google Dịch, API Key và các mô hình trên máy dùng danh sách này cho những trang dịch sau đó, kể cả trong **Theo lô**; **Đồng hành** không dùng. Dòng nào chưa dùng được sẽ được báo bên dưới. **Kiểm tra bản dịch** chỉ ra những câu không theo danh sách. Danh sách nằm trong tệp LZP. Để dùng lại cho chương sau, nhập tên bộ truyện, bấm **Lưu cho bộ này**, rồi bấm **Lấy danh sách đã lưu** trong dự án khác; các danh sách đó chỉ nằm trên máy này.

**Tìm và thay:** Nhấn `Ctrl+F` hoặc mở **Lời thoại → Tìm và thay** để tìm trong lời thoại của mọi trang đang mở. Mục **Tìm trong** chọn bản dịch, chữ gốc hoặc cả hai. Mỗi chỗ khớp hiện kèm số trang và số dòng; bấm vào để tới đúng câu đó, hoặc nhấn `Enter`, `Shift+Enter` trong ô **Tìm** để đi lần lượt. **Thay** chỉ đổi một chỗ, **Thay tất cả** đổi hết rồi dàn lại chữ trên các trang. **Nguyên từ** tìm được `anh` mà không dính `Thanh`; chữ có dấu là chữ riêng nên tìm `e` không ra `ế`. **Hoàn tác** (`Ctrl+Z`) một lần là trả lại mọi trang. Trang nào đã sửa thêm sau đó thì giữ nguyên chữ mới và Studio báo có bao nhiêu trang như vậy; hãy hoàn tác riêng trên trang đó.

**Font thoại mặc định:** Mở **Cấu hình → Font thoại mặc định** để chọn font cho thoại thường khi dịch tự động và ở **Đồng hành**. **Tự động** là WildWords, máy không có thì dùng một font viết tay miễn phí. Font bạn đã nạp cũng có trong danh sách. Các trang đang mở đổi theo; `Ctrl+Z` trên từng trang để trả lại. Suy nghĩ, ô vuông và SFX giữ font riêng.

**Nền sáng, nền tối:** Bấm nút mặt trời hoặc mặt trăng ở thanh trên cùng.

**Câu đã dịch:** Câu cửa miệng và tiếng động nên giống nhau ở mọi chương. Khi dịch xong các trang đang mở, mở **Lời thoại → Câu đã dịch**, nhập tên bộ truyện rồi bấm **Giữ các câu này**. Ở chương sau, mở lại mục này và chọn đúng bộ truyện: những câu có cùng chữ gốc nhưng bản dịch khác, hoặc chưa dịch, sẽ hiện kèm bản dịch cũ. Bấm **Dùng** cho từng câu hoặc **Dùng tất cả**, và **Hoàn tác** một lần nếu đổi ý; khi chưa bấm thì không câu nào bị đổi. Chữ gốc phải giống hệt, chỉ bỏ qua dấu cách ở hai đầu. Câu không có chữ như `……` và câu đang ẩn không được giữ. Mỗi ngôn ngữ dịch có câu riêng. Mỗi câu giữ ba bản dịch gần nhất; `×` bỏ một bản, **Xóa** bỏ hết câu của bộ đó. Mỗi bộ giữ tối đa 5.000 câu, tối đa 50 bộ, chỉ nằm trên máy này và không nằm trong tệp LZP; khi đầy, câu lâu không gặp nhất bị bỏ trước.

**Tủ truyện:** Đây là tab cạnh **Đọc** và **Chỉnh sửa**, gồm hai phần: **Trong máy** và **Tìm trên mạng**.

*Trong máy.* Lần đầu bấm **Chọn thư mục truyện…** để chỉ thư mục chứa truyện. App nhớ thư mục này và đọc lại mỗi lần bạn mở tab, nên chương mới chép vào sẽ hiện ra.

- Mỗi thư mục con là một bộ; chương là thư mục ảnh hoặc tệp CBZ, ZIP, PDF, nằm trong thư mục tập cũng được. Thư mục chỉ có ảnh là truyện một tập, có bìa riêng. Nếu bạn chọn thư mục của một bộ duy nhất thì các chương hiện chung dưới tên thư mục đó.
- Bìa là ảnh tên `cover`, `folder`, `poster` hoặc `bìa` để cạnh các chương, không có thì lấy trang đầu; bộ chỉ có PDF thì hiện chữ cái đầu.
- Ô tìm nhận chữ trong tên bộ và tên chương, có dấu hay không đều được, ví dụ `anh trang 12`. Hai ô bên cạnh lọc chương đã dịch, chưa dịch và xếp theo tên hoặc mới thêm.
- **Đọc** và **Chỉnh sửa** mở chương ngay ở tab đó. Nếu đang mở trang khác có phần đã làm, app hỏi trước.
- Muốn dịch nhiều chương thì đánh dấu chọn, hoặc bấm **Chọn các chương chưa dịch**, rồi đưa vào **Theo lô**.
- Chương được ghi **Đã dịch** khi bạn xuất PNG, PSD hoặc PDF từ Studio với mọi trang đã xong, hoặc xuất từ Theo lô sau khi **Dịch và dàn chữ**; bấm vào nhãn để tự đổi.
- **Thêm tệp…**, **Thêm thư mục…** hoặc kéo thả vào tab sẽ chép truyện vào thư mục truyện. Tệp gốc giữ nguyên; chương trùng tên được thêm số, không ghi đè chương cũ.

*Tìm trên mạng.* Gõ tên truyện rồi bấm Enter.

Phần **Giới thiệu truyện** hiện trước: các bộ có tên đó, kèm tác giả, thể loại, năm và tình trạng. Bấm vào một bộ để xem tóm tắt ngắn và link tới trang mà nhà xuất bản đăng truyện, như Shonen Jump+ hoặc MANGA Plus. Nếu nhà xuất bản có đăng từng chương, app liệt kê theo ngôn ngữ. Link mở bằng trình duyệt của bạn và app không tải gì từ đó.

Với chương tiếng Nhật, Hàn, Trung hoặc Anh, bấm **Đọc và dịch**: app mở trang đó trong trình duyệt, **Đồng hành** tự nhận cửa sổ rồi dịch chữ ngay trên trang, kể cả khi bạn chuyển sang chương khác trong cùng cửa sổ. Nếu sau 30 giây chưa nhận ra, Đồng hành hiện danh sách cửa sổ để bạn chọn. Đồng hành không đọc được chữ tiếng Anh, nên các chương tiếng Anh chỉ có link.

Các trang chính thức có chương để đọc nằm trên cùng, kèm ngôn ngữ; trang chỉ bán tập hoặc giới thiệu truyện được ghi riêng bên dưới. Thông tin và link lấy từ [MangaDex](https://mangadex.org) và [AniList](https://anilist.co), tóm tắt lấy từ Wikipedia (CC BY-SA 4.0). App chỉ hiện link của những nhà xuất bản và cửa hàng app biết. Có chương phải trả phí hoặc không mở được ở một số nước, và nhiều bộ chưa có link từng chương.

**Tìm trên Google** mở kết quả Google cho tên truyện trong trình duyệt của bạn. Google hiện mọi trang nó biết; app không kiểm tra các trang đó. Chọn một trang rồi bật **Đồng hành** để dịch chữ trên cửa sổ đó.

Bên dưới, mỗi nguồn hiện các bộ tìm được; bấm vào một bộ để xem có bao nhiêu chương. Ở từng chương:

- **Đọc** hoặc **Chỉnh sửa** tải chương về tủ rồi mở luôn.
- **Tải về** chỉ tải về tủ. Đánh dấu nhiều chương, hoặc bấm **Chọn các chương chưa có**, để tải lần lượt. Danh sách ở dưới cho biết từng chương tải tới đâu và cho hủy.

Các nguồn gồm:

- [Pepper&Carrot](https://www.peppercarrot.com) của David Revoy, truyện theo giấy phép CC BY 4.0, có tiếng Nhật, Trung, Hàn và Anh. Nguồn này luôn có sẵn.
- Danh mục OPDS bạn thêm bằng **Thêm nguồn…**: máy chủ Komga, Kavita, Calibre của bạn, hoặc địa chỉ OPDS 1.2 khác. Tên và mật khẩu được Windows mã hóa trên máy này và chỉ gửi tới đúng máy chủ đó.
- **Tải từ link…** nhận link dẫn thẳng tới tệp CBZ, ZIP hoặc PDF.

App không lấy ảnh ra từ trang web, nên địa chỉ của trang đọc truyện không dùng được ở đây. Tệp CBR, RAR và EPUB chưa mở được. Mỗi tệp tối đa 384 MB. Tên bạn tìm chỉ gửi tới MangaDex, AniList và các nguồn đang tìm; khi bạn mở một bộ, app hỏi MangaDex, AniList và Wikipedia về bộ đó. App chỉ gửi khi bạn bấm Enter hoặc mở **Tìm trên mạng**. Chọn một nguồn ở ô bên cạnh để chỉ tìm trong nguồn đó. Hãy tải những truyện bạn có quyền dùng.

**Studio nhiều chương:** Mở **Theo lô** để thêm CBZ/ZIP hoặc thư mục chương, xử lý lần lượt, tạm dừng/thử lại và xuất PNG, CBZ, PDF hoặc PSD theo chương. Khi một trang bị lỗi, chương đó ghi rõ trang nào và lý do; thử lại sẽ làm tiếp từ trang ấy, còn bỏ qua chương thì các trang đã xong vẫn lưu được. PNG và PSD được lưu thành thư mục, mỗi trang một tệp; có nhiều chương thì mỗi chương một thư mục con. PDF và CBZ là một tệp cho mỗi chương. **Lưu vào Tải xuống** đặt kết quả trong Tải xuống, **Chọn nơi lưu…** đặt ở nơi bạn chọn. Mỗi chương lưu thành CBZ tối đa 512 MiB. Hàng đợi chỉ giữ khi app đang mở, nên lưu kết quả trước khi đóng; bản nháp tự lưu dùng cho dự án đang chỉnh. Dùng **Kiểm tra bản dịch** để rà soát toàn bộ trang của dự án trước khi xuất. Cảnh báo giúp tìm chữ chưa dịch, vùng thiếu hoặc tràn khung và thuật ngữ không nhất quán, không thay việc đọc soát.

Rust/WASM xử lý thứ tự đọc, ghép kết quả OCR với bóng thoại, dàn chữ, PSD và ZIP. [Pipeline Koharu](https://github.com/koharu-rs/koharu/blob/34db92e/crates/koharu-pipeline/README.md)

[Cách Lilyzono áp dụng lõi redraw và dịch của Koharu](koharu-pipeline.md)

**Chọn tốc độ:** Mục này nằm trên cùng của **Cấu hình**. App nhớ lựa chọn của bạn và dùng nó cho cả **Theo lô**.

- **Xử lý Ultra** là mặc định: tách từng nét chữ rồi vẽ lại nền phía sau. Khoảng 4 giây mỗi trang.
- **Xử lý siêu tốc** tìm chữ và phủ nền như **Đồng hành**. Một trang mất khoảng 1 giây, chạy nhiều trang liền thì khoảng 0,6 giây mỗi trang. Bóng thoại và ô lời dẫn nền trơn vẫn sạch; chữ nằm trên hình vẽ để lại vệt mờ, và chữ quanh tựa đề dễ bị sót hoặc bị phủ thừa.

Đây là số đo trên laptop RTX 4060 với trang 800 × 1149, chưa tính thời gian dịch. Khi không dùng card đồ họa, siêu tốc vẫn khoảng 1 giây, còn Ultra khoảng 20 giây. **Chế độ xóa chữ** chỉ chọn được khi dùng Ultra; SFX, chiều đọc và giữ screentone dùng được ở cả hai. Trang nào siêu tốc làm chưa đẹp thì chuyển sang Ultra rồi chạy lại trang đó; app quét lại từ đầu, nên hãy chuyển trước khi sửa lời thoại.

**Tìm chữ và xóa chữ:** HighRes và LaMa chạy ngay trong app bằng ONNX Runtime: card đồ họa qua DirectML, gói CUDA tùy chọn cho NVIDIA, hoặc CPU. Đầu vào giữ 1920 px và chỉnh được từng khối. Các yêu cầu trùng ảnh, chiều đọc và chế độ dùng chung một lần nhận diện. [Chi tiết phần chạy trong app](../../desktop/README.md).

## Dùng Index-Translate 9B

Trong **Thiết lập → Index / Hy-MT3**, chọn **Index-Translate 9B**, ngôn ngữ đích rồi bấm **Dịch và dàn chữ**. Không cần cài hay bật llama-server, không kết nối máy chủ của người phát triển.

Lần đầu app tải [Index-Translate-9B Q4_K_M](https://huggingface.co/IndexTeam/Index-Translate-9B-GGUF) khoảng 5,8 GB vào bộ nhớ đệm OPFS. Model chạy bằng [wllama 4](https://github.com/ngxson/wllama), dùng WebGPU khi có và WASM đa luồng. Nên dùng máy tính có ít nhất 16 GB RAM; bộ nhớ GPU và dung lượng trống cũng ảnh hưởng khả năng chạy.

Chỉ tải model khi bắt đầu dịch; giao diện hiện tiến độ tải/nạp. Các lần sau dùng lại model đã lưu. Chỉ giữ một model dịch trong bộ nhớ và xử lý lần lượt các yêu cầu để tránh nhân đôi tải RAM. Nội dung dịch không rời thiết bị trong hai chế độ này. Google Dịch vẫn là một chế độ riêng gửi văn bản tới Google.

Nếu trình điều khiển WebGPU dừng trong lúc dịch, Lilyzono giải phóng worker lỗi và thử lại đúng model đã lưu bằng CPU đa luồng một lần. Cách này có thể chậm hơn; không chuyển sang máy chủ dịch. Các trang tiếp theo tiếp tục dùng CPU cho model đó.

## Dùng Hy-MT3 Nhật → English

Trong **Thiết lập → Index / Hy-MT3**, chọn **Hy-MT3 · Nhật → English** ở mục **Model dịch trong trình duyệt**. Chế độ này khóa đích English. Model mặc định vẫn là Index-Translate 9B.

Bấm **Dịch và dàn chữ** để tự tải bản chính thức [Hy-MT3-1.8B Q4_K_M](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF), khoảng 1,35 GB. Model được lưu trên thiết bị và chạy bằng WebGPU/WASM ngay trong app. Nên dùng thiết bị có ít nhất 8 GB RAM; máy yếu có thể không đủ bộ nhớ. Không cần llama-server hoặc quyền truy cập mạng cục bộ.

Lilyzono dùng OCR và dàn chữ hiện có, prompt dịch JSON với ngữ cảnh trang trước, kiểm tra mã từng khung và thử lại khi thiếu câu. Không tự chuyển sang máy chủ hay model khác khi có lỗi. Hướng dẫn prompt theo [Tencent Hy-MT3](https://github.com/Tencent-Hunyuan/Hy-MT3). Cả model lẫn WASM đều được ghim phiên bản để bộ nhớ đệm và bản triển khai nhất quán.

## Dùng JVR (Nhật → Việt chuyên manga)

Trong mục **Bản dịch**, chọn tab **JVR**, chọn phiên bản phù hợp rồi bấm **Cài đặt JVR** để tải model một lần (lưu trong vùng dữ liệu của app) hoặc bấm **Dịch và dàn chữ** để tự tải và dịch ngay:
- **JVR 9 Quality** ([Gemma 4 12B QAT, 4 phần GGUF](https://huggingface.co/surinatheworld/JVR/tree/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality), **~6,72 GB**, khuyến nghị **≥ 12 GB RAM**): bản được chọn sẵn, dịch tốt hơn JVR 7 Lite rõ rệt.
- **JVR 7 Lite** (`gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` từ [surinatheworld/JVR](https://huggingface.co/surinatheworld/JVR), **~4,2 GB**, khuyến nghị **≥ 8 GB RAM**): nhẹ hơn, dành cho máy có dưới 12 GB RAM.
- **JVR 7** (`gemma-4-26B-A4B-it-UD-Q4_K_M.gguf` từ [surinatheworld/JVR](https://huggingface.co/surinatheworld/JVR), **~15,8 GB**, khuyến nghị **≥ 24 GB RAM**): bản đầy đủ cho máy cấu hình mạnh.

**Đã có JVR 9 Quality trên máy?** Chọn **Nhập GGUF từ máy** và chọn cùng lúc cả 4 phần hoặc tệp GGUF gốc 6,72 GB. Lilyzono kiểm tra SHA-256 và lưu vào vùng dữ liệu của app, không gửi tệp lên mạng. Nếu tải từ mạng bị gián đoạn, bấm **Cài đặt JVR** lần nữa để dùng lại các phần hoàn chỉnh và tải tiếp phần dở khi máy chủ hỗ trợ.

Cả ba phiên bản chỉ dịch sang **Tiếng Việt**:
- Mỗi lượt gửi tối đa 12 bóng thoại đã đánh số.
- JVR 9 Quality và JVR 7 suy luận trước khi dịch, tối đa 768 token mỗi lượt. JVR 7 Lite không suy luận dài: nó tóm tắt cảnh trong một câu và ghi ai nói với ai trước từng câu; chỉ phần lời thoại được dàn chữ.
- Kèm theo là các câu gần nhất của những trang đã dịch trước đó, để giữ cách xưng hô và tên riêng. Hãy dịch các trang theo thứ tự truyện.
- Danh sách tên và thuật ngữ của bạn được gửi kèm cho model. Chỉ những tên có trong trang mới được gửi.
- Hiệu ứng âm thanh có trong từ điển 105 SFX Nhật → Việt được gợi ý sẵn. Câu còn tiếng Anh, phiên âm romaji hoặc lặp từ được sửa hoặc dịch lại; nếu vẫn thiếu, Studio báo ô cần kiểm tra.

## Dùng API Key

Trong mục **Bản dịch**, chọn **API Key**, chọn nhà cung cấp (**Gemini**, **OpenAI**, **OpenRouter**, **DeepSeek**, **Groq**, **Anthropic Claude** hoặc **Tùy chỉnh OpenAI-compatible**), dán khóa và nhập tên model. Bật **Chỉ nhớ API Key trong phiên này** nếu không muốn app giữ khóa cho lần sau. Với model đọc được ảnh, app gửi ảnh trang kèm lời thoại cho nhà cung cấp; model chỉ đọc chữ (như DeepSeek) chỉ nhận lời thoại. Xem chi phí của nhà cung cấp trước khi dịch nhiều trang.

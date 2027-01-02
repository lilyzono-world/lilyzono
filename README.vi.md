<p align="center"><b>Tiếng Việt</b> · <a href="README.md">English</a></p>

<h1 align="center">Lilyzono</h1>

<p align="center"><b>Mở truyện trong trình duyệt, Đồng hành đặt chữ tiếng Việt lên trang trong chưa tới 1 giây.</b><br>Ứng dụng Windows miễn phí, mã nguồn mở để dịch manga, manhwa và manhua.</p>

<p align="center">
  <a href="https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml"><img src="https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/lilyzono-world/lilyzono/releases"><img src="https://img.shields.io/github/v/release/lilyzono-world/lilyzono" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache 2.0"></a>
  <img src="https://visitor-badge.laobi.icu/badge?page_id=lilyzono-world.lilyzono&amp;left_text=views" alt="Lượt xem trang">
  <a href="https://github.com/lilyzono-world/lilyzono/releases"><img src="https://img.shields.io/github/downloads/lilyzono-world/lilyzono/total?label=downloads&amp;color=blue" alt="Lượt tải"></a>
</p>

<p align="center"><a href="https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip"><img src="docs/brand/download-windows.svg" alt="Download for Windows"></a></p>

<p align="center">Khoảng 125 MB, cho Windows 10 và 11 bản 64-bit. Không có bộ cài: giải nén ZIP rồi mở app là dùng được. <a href="#cài-app">Hướng dẫn chi tiết</a></p>

![Trang tiếng Nhật và chính trang đó sau khi Studio xóa chữ rồi dàn chữ tiếng Việt](docs/images/ultra-demo-vi.webp)

<p align="center"><sub>Studio với <b>Xử lý Ultra</b>, chế độ mặc định, và chọn <b>Xóa SFX</b>: khoảng 4 giây mỗi trang trên laptop RTX 4060, chưa tính thời gian dịch.<br>Bên trái là bản gốc. Lời Việt được chuẩn bị sẵn. Hai câu trên hình vẽ được chỉnh khung, font và cỡ chữ bằng tay, đã cắt thời gian chờ.</sub></p>

<p align="center"><a href="#đồng-hành">Đồng hành</a> · <a href="#lilydive">LilyDive</a> · <a href="#studio">Studio</a> · <a href="#bộ-dịch">Bộ dịch</a> · <a href="#cài-app">Cài app</a> · <a href="#dữ-liệu-nào-rời-khỏi-máy">Dữ liệu nào rời khỏi máy</a> · <a href="#dựng-từ-mã-nguồn">Dựng từ mã nguồn</a></p>

- [**Đồng hành**](#đồng-hành) hiện bản dịch ngay trên cửa sổ đang mở truyện, không cần nhập trang nào. Có card đồ họa thì mất chưa tới 1 giây, cộng thời gian của bộ dịch.
- [**LilyDive**](#lilydive) thao tác trong app thay bạn khi bạn nói hoặc gõ điều cần làm.
- [**Studio**](#studio) xóa chữ, dịch và dàn chữ cho một trang hoặc cả chương.

App tìm chữ, xóa chữ và dàn chữ ngay trên máy bạn, không gửi ảnh đi đâu. Tải model xong thì các bước này chạy được khi không có mạng. Không bắt buộc có card NVIDIA. Truyện tiếng Nhật, Hàn, Trung hoặc Anh dịch được sang tiếng Việt, Anh, Tây Ban Nha, Bồ Đào Nha, Indonesia, Pháp, Đức hoặc Ý, tùy [bộ dịch](#bộ-dịch) bạn chọn.

Nếu thấy Lilyzono có ích, bạn tặng repo một sao để nhiều người đọc và dịch truyện tìm thấy app hơn.

## Đồng hành

<p align="center"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Nhân vật Đồng hành"><img src="docs/brand/tagline-vi.svg" width="79%" align="middle" alt="Đọc truyện dịch mọi nền tảng ngay trên máy của bạn"></p>

![Đồng hành thay chữ Nhật trong bóng thoại bằng tiếng Việt, cuộn trang thì dịch tiếp phần mới](docs/images/companion-demo-vi.webp)

<p align="center"><sub>Hai phần của một trang, chạy đúng tốc độ thật: 0,68 và 0,44 giây sau khi ngừng cuộn, trên laptop RTX 4060.<br>Lời Việt được chuẩn bị sẵn; khi dùng bộ dịch thì cộng thêm thời gian bộ dịch trả lời.</sub></p>

Đọc truyện trong trình duyệt hoặc ứng dụng đọc truyện như bình thường. Khi bạn dừng cuộn, Lilyzono dịch phần đang hiện; khi bạn cuộn tiếp, bản dịch ẩn đi.

1. Trong Studio, chọn Google Dịch, ChatGPT, API Key hoặc model trên máy, rồi bấm **Đồng hành**.
2. Chọn cửa sổ đang mở truyện. Kéo chuột trên ảnh xem trước để khoanh vùng truyện, hoặc giữ nguyên cả cửa sổ.
3. Bấm **Bắt đầu dịch**. Bạn có thể thu nhỏ Studio.

**Bấm vào nhân vật** để tạm dừng hoặc dịch tiếp, **kéo** để dời chỗ, **bấm chuột phải** để xem bản gốc, chọn lại vùng, đổi cửa sổ hoặc về Studio. Kiểu hiển thị **Nhanh** phủ màu nền lên chữ gốc; **Chất lượng** vẽ lại nền và lâu hơn.

**Nhanh đến đâu?** Tính từ lúc trang ngừng cuộn đến khi chữ hiện lên, không tính thời gian bộ dịch trả lời:

| Cửa sổ | Máy | Thời gian |
| --- | --- | --- |
| Một trang, 1233 × 986 | Laptop RTX 4060 | Trung bình 0,44 giây, lâu nhất 0,73 (14 lần) |
| Hai trang cạnh nhau, 2403 × 986 | Laptop RTX 4060 | Trung bình 0,68 giây, lâu nhất 0,82 (13 lần) |
| Hai trang cạnh nhau, 2403 × 986 | Không dùng card, i7-13650HX | Trung bình 1,9 giây, lâu nhất 2,4 (13 lần) |

Đây là truyện tiếng Nhật, kiểu hiển thị **Nhanh**, khi model đã nạp xong. Hàng đầu giữ SFX, hai hàng sau xóa SFX. Google Dịch nhận mọi câu của trang trong một lần gửi. Muốn Studio cũng nhanh như vậy, chọn **Xử lý siêu tốc** trong **Cấu hình → Chọn tốc độ**.

<sub>Đoạn hình động ở trên do Đồng hành vẽ ra với kiểu **Nhanh**: phủ màu nền lên chữ gốc, nên chữ nằm trên hình vẽ để lại vệt mờ. Font là font cài trên laptop đó. Trang truyện được đăng với sự cho phép và không thuộc giấy phép của repo này.</sub>

**Quét chương** chụp cả chương từ cửa sổ đó thành các trang để làm trong Studio, và không gọi bộ dịch nào:

1. Mở đầu chương, chọn cửa sổ, khoanh sát vùng truyện, rồi chọn **Tự cuộn**, cuộn bằng tay hoặc lật từng trang.
2. Bấm **Bắt đầu quét** và để cửa sổ hiện trên màn hình. Nếu cuộn tay, chừa lại một phần ảnh cũ để app ghép.
3. Bấm **Kết thúc** trước khi trang web sang chương khác. Xem lại các chỗ cắt được đánh dấu rồi nhập vào Studio, tối đa 120 trang mỗi bộ.

## LilyDive

![Gõ “dịch trang 2” cho LilyDive: nó mở trang 2 rồi dịch, bóng thoại đổi từ tiếng Nhật sang tiếng Việt](docs/images/lilydive-demo-vi.webp)

Bấm **LilyDive** ở thanh trên cùng. Một bông hoa hiện ở đầu cửa sổ và micro bật lên, bạn nói luôn được, bằng tiếng Việt hoặc tiếng Anh. Muốn gõ thì bấm vào bông hoa.

| Bạn nói | LilyDive |
| --- | --- |
| "dịch trang 2 sang tiếng Việt rồi mở lớp" | chọn tiếng Việt, mở trang 2, dịch trang đó, rồi mở thẻ **Lớp** |
| "đổi sang Google Dịch rồi dịch trang 2 sang tiếng Pháp" | chọn bộ dịch và ngôn ngữ, rồi dịch trang 2 |
| "dịch tất cả các trang" | chọn **Tất cả trang**, rồi dịch hết |
| "quét thoại, xóa chữ và dàn chữ" | chạy ba bước đó cho trang đang mở |
| "mở tìm và thay", "ẩn khung thoại", "chuyển sang giao diện sáng" | làm ngay |
| "tạm dừng", "làm tiếp", "dừng" | nghe theo ngay cả khi đang làm dở |

**Những yêu cầu này không cần model AI.** LilyDive hiểu chúng ngay trên máy bạn, dựa vào tên các nút, menu, trang, bộ dịch và ngôn ngữ có trong Studio. Một yêu cầu có thể gồm nhiều bước. Gõ không dấu cũng được. Ngôn ngữ bạn gọi phải là thứ tiếng mà bộ dịch đang chọn viết được: JVR 9 Quality, bộ dịch chọn sẵn, chỉ dịch sang tiếng Việt.

**Yêu cầu có thêm ý khác**, như "dịch hết trừ trang bìa", thì chuyển cho model bạn nối trong thẻ **Agent**: ChatGPT, Ollama, LM Studio, Claude Code hoặc Gemini CLI. Model chọn từng bước, Studio kiểm tra rồi mới làm.

**Bạn vẫn là người quyết định.**

- Đổi cách xem, quét thoại, xóa chữ, dàn chữ và dịch bằng ChatGPT hoặc model trên máy thì LilyDive làm luôn, không hỏi.
- Xuất tệp, dịch bằng Google hoặc API Key và mọi nút chưa chắc vô hại đều chờ bạn bấm **Cho phép**. Nói "cho phép" thì chưa đủ, vì một video đang mở trong phòng cũng có thể nói câu đó.
- **Auto** bỏ qua phần lớn câu hỏi. Xóa trang, xóa dữ liệu đã lưu, tải gói lớn và chọn tệp thì LilyDive vẫn luôn hỏi.
- Bấm chuột, cuộn hoặc gõ phím là bạn giành lại quyền ngay. Bạn ngừng tay 5 giây thì LilyDive làm tiếp.
- `Esc` dừng yêu cầu, bấm thêm lần nữa thì tắt LilyDive.

**Phần nghe giọng nói có sẵn trong app**, không phải tải thêm và không cần card đồ họa. App tự biết bạn đang nói tiếng Việt hay tiếng Anh. Nếu nói tiếng khác, hãy chọn trong danh sách cạnh nút micro: có tất cả 78 ngôn ngữ, model của mỗi tiếng chỉ tải một lần (30 đến 40 MB). Studio chỉ tự làm yêu cầu ngắn bằng tiếng Việt và tiếng Anh; tiếng khác thì cần một model đã kết nối đọc giúp. Âm thanh được xử lý trên máy bạn, không lưu lại và không gửi đi. Micro bật cho tới khi bạn bấm **Tắt micro** hoặc tắt LilyDive; lúc LilyDive rảnh, câu nào nghe được cũng tính là yêu cầu mới, nên hãy tắt micro khi nói chuyện với người khác. Trên i7-13650HX, một câu lệnh ngắn được nhận ra trong khoảng 0,1 giây, một câu dài 11 giây trong 0,3 giây. App vẫn nghe nhầm: trên 120 bản thu người đọc tiếng Việt, sai 7,5% số từ; trên 120 bản tiếng Anh, sai 8,5%.

LilyDive chỉ thao tác trong Studio, không điều khiển chương trình khác.

<sub>Đoạn hình động ở trên chạy đúng tốc độ thật, trên laptop có RTX 4060 và khi model đã nạp xong. Ở đây yêu cầu được gõ; khi bật micro, bạn chỉ cần nói câu đó. Dòng chữ dưới hình là phụ đề. **Auto** đang bật nên LilyDive không chờ bấm **Cho phép**. Quay bằng bản sau v0.10.1 với một trang mẫu có sẵn trong app và Google Dịch.</sub>

## Studio

![Một trang truyện trong Studio: tìm chữ Nhật, xóa chữ rồi dàn lời Việt](docs/images/example-demo-vi.webp)

| Ảnh gốc | Xóa chữ | Dàn chữ |
| --- | --- | --- |
| ![Trang gốc có lời thoại tiếng Nhật](docs/images/example-raw.webp) | ![Cùng trang sau khi xóa chữ](docs/images/example-clean.webp) | ![Cùng trang với lời thoại tiếng Việt](docs/images/example-lettered.webp) |

<p align="center"><sub>App tìm chữ, xóa chữ và dàn chữ. Lời Việt nhập tay.<br>Trang truyện được đăng với sự cho phép và không thuộc giấy phép của repo này.</sub></p>

1. **Mở** ảnh, CBZ, ZIP, PDF, PSD/PSB hoặc dự án Lilyzono (LZP), mỗi lần tối đa 120 trang. Dải webtoon dài được tách thành trang ở khoảng trống giữa các khung tranh.
2. **Quét thoại** tìm bóng thoại, chữ ngoài bóng và chữ hiệu ứng, rồi đọc chữ gốc.
3. **Xóa chữ** bỏ chữ gốc và vẽ lại nền phía sau.
4. **Dịch** bằng bộ dịch bạn chọn, hoặc tự gõ, hoặc nạp bản dịch có sẵn (TXT, DOCX, XLSX).
5. **Dàn chữ** đặt bản dịch vào trang để bạn chỉnh tiếp.
6. **Xuất** thư mục trang PNG hoặc PSD tách lớp, PDF hay CBZ, hoặc lưu dự án LZP để làm tiếp.

Bạn có thể bấm từng bước, hoặc để nút **Dịch trang** chạy liền cả chuỗi cho một trang hay mọi trang. **Theo lô** xếp nhiều chương chạy lần lượt. Tab **Tủ truyện** hiện các bộ truyện trong một thư mục trên máy, có ảnh bìa và dấu ở những chương đã dịch. Tab này cũng tìm chương trong Pepper&Carrot và các danh mục OPDS bạn thêm, như máy chủ Komga của bạn, rồi tải về để đọc hoặc chỉnh sửa. Với truyện khác, tab hiện phần giới thiệu ngắn và link tới chương trên trang của nhà xuất bản. Nút **Đọc và dịch** mở bản gốc ở đó, rồi **Đồng hành** dịch ngay trên màn hình.

Các công cụ chỉnh tay:

- **Lời thoại** xếp chữ gốc cạnh bản dịch, số thứ tự khớp với khung trên trang. **Tìm và thay** (`Ctrl+F`) làm trên mọi trang đang mở.
- **Tên và thuật ngữ** giữ cách viết tên thống nhất trong cả bộ. **Câu đã dịch** đưa lại bản dịch cũ khi chương sau có đúng câu gốc đó.
- Thanh chỉnh chữ dưới khung đang chọn đổi font, cỡ, màu, viền, hướng chữ, căn lề và khoảng cách. Kéo khung thì chữ đi theo.
- **Lớp** có cọ, tẩy và đóng dấu sao chép. **So sánh** đặt bản gốc cạnh thành phẩm. **Đọc** xem trang toàn màn hình.

Cách dùng từng phần có trong [hướng dẫn sử dụng](docs/guides/huong-dan-su-dung.md).

**App làm đúng đến đâu?** Trên [các trang vẽ sẵn để đo](tests/page-quality/README.md), app tìm và xóa đủ 22 dòng thoại trong bóng, đọc đúng 98% số chữ. Chữ nằm trên hình vẽ đọc đúng 82%, còn chữ hiệu ứng chỉ 33%, nên hãy xem lại phần này.

**Nhanh đến đâu?** Studio có hai tốc độ. Trên laptop RTX 4060, một trang 800 × 1149 mất khoảng 4 giây với **Xử lý Ultra** (vẽ lại nền) và khoảng 1 giây với **Xử lý siêu tốc** (phủ màu nền lên chữ). Khi tắt card đồ họa là khoảng 20 và 1 giây. Số này không tính thời gian dịch.

<sub>Đoạn hình động dùng trang truyện trong bảng, lời Việt cũng nhập tay, và đã cắt thời gian chờ. Đoạn hình động và ảnh đã xóa chữ làm bằng bản sau v0.9.9 với font đi kèm app; ảnh dàn chữ làm bằng app 0.9.4 với font cài trên máy.</sub>

## Bộ dịch

| Bộ dịch | Ngôn ngữ | Chạy ở đâu | Cần gì |
| --- | --- | --- | --- |
| Google Dịch | Nhật, Hàn, Trung, Anh → cả tám ngôn ngữ | Trực tuyến | Không cần key |
| ChatGPT | Nhật, Hàn, Trung, Anh → cả tám ngôn ngữ | Trực tuyến | Đăng nhập bằng tài khoản ChatGPT của bạn. Dùng gói của bạn, không cần API Key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc máy chủ tương thích OpenAI | Nhật, Hàn, Trung, Anh → cả tám ngôn ngữ | Trực tuyến | API Key của bạn |
| JVR 9 Quality (chọn sẵn) | Nhật → Việt | Trên máy | Tải 6,7 GB, RAM 12 GB |
| JVR 7 Lite | Nhật → Việt | Trên máy | Tải 4,2 GB, RAM 8 GB |
| JVR 7 | Nhật → Việt | Trên máy | Tải 15,8 GB, RAM 24 GB |
| Hy-MT3 1.8B | Nhật → Việt hoặc Anh | Trên máy | Tải 1,4 GB, RAM 8 GB |
| Index-Translate 9B | Nhật, Hàn, Trung, Anh → Việt hoặc Anh | Trên máy | Tải 5,8 GB, RAM 16 GB |

Tám ngôn ngữ là Việt, Anh, Tây Ban Nha, Bồ Đào Nha (Brazil), Indonesia, Pháp, Đức và Ý. Model trên máy tải một lần, khi dùng lần đầu.

## Cài app

Cần Windows 10 hoặc 11 bản 64-bit.

1. **Tải** [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip) (khoảng 125 MB).
2. **Giải nén**: bấm chuột phải vào tệp ZIP, chọn **Extract All…** (**Trích xuất Tất cả…**). Đừng mở app ngay trong tệp ZIP. Để thư mục ở **Documents** hoặc **Desktop**, không để trong `C:\Program Files`, vì ở đó app không tự cập nhật được.
3. **Mở** `Lilyzono.exe` trong thư mục vừa giải nén. Các tệp trong thư mục phải ở cùng nhau; muốn mở nhanh thì tạo lối tắt, đừng chuyển riêng `Lilyzono.exe`.
4. Bản phát hành chưa ký số nên lần đầu Windows có thể hiện khung **"Windows protected your PC"** (**"Windows đã bảo vệ PC của bạn"**). Bấm **More info** (**Thêm thông tin**), rồi **Run anyway** (**Vẫn chạy**). Muốn chắc tệp không bị sửa, đối chiếu mã SHA-256 ở [trang phát hành](https://github.com/lilyzono-world/lilyzono/releases/latest) trước khi mở.

Lần đầu mở, app hiện **Hướng dẫn** với một trang tập. Lần đầu quét thoại cần mạng để tải model; model tìm chữ và xóa chữ khoảng 380 MB, model đọc tiếng Nhật khoảng 130 MB; tiếng Hàn và tiếng Trung cần thêm model nhỏ hơn, model đọc tiếng Anh có sẵn trong app.

**App không mở được?**

- Hiện "Lilyzono could not start…": cài [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (mục **Evergreen Bootstrapper**) rồi mở lại. Windows 11 có sẵn phần này.
- Bấm đúp mà không thấy gì: kiểm tra đã giải nén chưa và `Lilyzono.exe` có nằm cạnh `studio.pack` không.
- Vẫn lỗi thì [báo lỗi](https://github.com/lilyzono-world/lilyzono/issues/new/choose), ghi phiên bản Windows và nội dung thông báo.

**Cập nhật:** khi có bản mới, app hiện thông báo; bấm **Cập nhật** để app tải, kiểm tra và cài. Muốn hỏi ngay thì chọn **Trợ giúp → Kiểm tra cập nhật**. Nếu nút là **Tải bản mới**, tải ZIP mới và giải nén đè lên thư mục cũ. Thay đổi của từng bản nằm trong [CHANGELOG.md](CHANGELOG.md).

**Gỡ app:** lưu dự án và xuất ảnh trước, rồi xóa thư mục đã giải nén. Bản nháp, cài đặt và model nằm ở `%LOCALAPPDATA%\Lilyzono`; xóa cả thư mục đó nếu muốn bỏ hết.

## Dữ liệu nào rời khỏi máy

| Khi bạn dùng | Dữ liệu gửi đi |
| --- | --- |
| Quét thoại, xóa chữ, dàn chữ, nghe giọng nói, model dịch trên máy | Không có |
| Google Dịch | Lời thoại |
| ChatGPT hoặc API Key | Lời thoại. Trong Studio, model đọc được ảnh còn nhận cả ảnh trang; trong Đồng hành thì không |
| Chat với Agent | Tin nhắn và đoạn chat gần đây, tới model bạn nối |
| **Tìm trên mạng** trong Tủ truyện | Tên truyện bạn tìm, tới MangaDex, AniList và các danh mục bạn đã thêm; tên bộ bạn mở, tới Wikipedia. **Tìm trên Google** mở trình duyệt với tên truyện |
| LilyDive, khi yêu cầu cần model | Yêu cầu của bạn, tên các nút và chữ trong các ô đang hiện, gồm cả lời thoại. Không gửi ảnh và API Key |

Với Ollama và LM Studio, dữ liệu tới chương trình đó trên máy bạn. Model được tải từ Hugging Face. App hỏi GitHub xem có bản mới không khi mở và sau mỗi sáu giờ. App không gửi thống kê sử dụng.

## Dựng từ mã nguồn

Cài Node.js 22.18 trở lên, Rust stable qua rustup và Visual Studio Build Tools với **Desktop development with C++**.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build                 # Rust sang WASM, rồi Studio vào dist/site/
node tools/build_desktop.ts   # target/release/Lilyzono.exe và studio.pack
```

Rust làm phần xử lý; TypeScript vẽ giao diện và chuyển dữ liệu.

| Thư mục | Nội dung |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Phần xử lý dùng chung: tìm chữ, OCR, xóa chữ, dàn chữ, dự án, hiểu yêu cầu cho LilyDive |
| [crates/wasm-editor](crates/wasm-editor/) | Đưa phần xử lý đó vào Studio qua WebAssembly |
| [crates/engine](crates/engine/) | Chạy model tìm chữ, xóa chữ và nghe giọng nói bằng ONNX Runtime |
| [desktop/](desktop/) | App Windows: cửa sổ, Đồng hành, Quét chương, Agent, cập nhật |
| [frontend/](frontend/), [site/](site/) | Giao diện Studio, mỗi tính năng một thư mục, như [LilyDive](frontend/lily-dive/), và các tệp tĩnh |
| [tests/](tests/), [tools/](tools/) | Test đơn vị, test trên trình duyệt và script build |

Đọc thêm: [bản đồ thư mục](docs/architecture/repository-layout.md), [cách app Windows hoạt động](desktop/README.md), [các tài liệu khác](docs/README.md).

## Đóng góp

Hỏi đáp và khoe trang đã làm tại [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) hoặc [Discord](https://discord.gg/H8TKBS5xdZ). [Báo lỗi và góp ý](https://github.com/lilyzono-world/lilyzono/issues/new/choose) bằng tiếng Việt hoặc tiếng Anh. Muốn sửa mã thì đọc [CONTRIBUTING.md](CONTRIBUTING.md) trước. Lỗ hổng bảo mật xin báo riêng theo [SECURITY.md](SECURITY.md). Mọi người tham gia tuân theo [quy tắc ứng xử](CODE_OF_CONDUCT.md).

## Dựa trên

Lilyzono có được là nhờ công sức của nhiều người, trước hết là [Koharu](https://github.com/koharu-rs/koharu) của Mayo Takanashi và những người đóng góp: model bố cục của Koharu tìm chữ và bóng thoại, một phần mã dựng bố cục, xóa chữ và PSD ở đây chuyển thể từ Koharu. Nền tranh được vẽ lại bằng [LaMa Manga](https://huggingface.co/mayocream/lama-manga-onnx); chữ Nhật được đọc bằng [Manga OCR](https://huggingface.co/kha-white/manga-ocr-base) của Maciej Budyś và [Baberu OCR](https://huggingface.co/genshiai-daichi/baberu-ocr). [NOTICE.md](NOTICE.md) liệt kê từng model và thư viện kèm giấy phép.

## Người đóng góp

Cảm ơn những người đã góp mã cho Lilyzono:

<p>
<a href="https://github.com/surinatheworld"><img src="https://avatars.githubusercontent.com/u/97045168?s=128&amp;v=4" width="64" height="64" alt="surinatheworld" title="surinatheworld"></a>
<a href="https://github.com/vishalhabib99"><img src="https://avatars.githubusercontent.com/u/265632417?s=128&amp;v=4" width="64" height="64" alt="vishalhabib99" title="vishalhabib99"></a>
<a href="https://github.com/sapeya-dev"><img src="https://avatars.githubusercontent.com/u/371130022?s=128&amp;v=4" width="64" height="64" alt="sapeya-dev" title="sapeya-dev"></a>
<a href="https://github.com/mzbgq29-ui"><img src="https://avatars.githubusercontent.com/u/318530875?s=128&amp;v=4" width="64" height="64" alt="mzbgq29-ui" title="mzbgq29-ui"></a>
<a href="https://github.com/jay23606"><img src="https://avatars.githubusercontent.com/u/4602056?s=128&amp;v=4" width="64" height="64" alt="jay23606" title="jay23606"></a>
<a href="https://github.com/Beehtrix"><img src="https://avatars.githubusercontent.com/u/26940511?s=128&amp;v=4" width="64" height="64" alt="Beehtrix" title="Beehtrix"></a>
<a href="https://github.com/MUHAMMADUSAMA64874"><img src="https://avatars.githubusercontent.com/u/141457800?s=128&amp;v=4" width="64" height="64" alt="MUHAMMADUSAMA64874" title="MUHAMMADUSAMA64874"></a>
<a href="https://github.com/S0CloseYetS0Far"><img src="https://avatars.githubusercontent.com/u/261806419?s=128&amp;v=4" width="64" height="64" alt="S0CloseYetS0Far" title="S0CloseYetS0Far"></a>
</p>

## Giấy phép

Mã do Lilyzono viết phát hành theo [Apache License 2.0](LICENSE). Mã, model, font và nhãn hiệu của bên thứ ba giữ điều khoản riêng: xem [NOTICE.md](NOTICE.md) và [site/licenses](site/licenses/). Dự án độc lập, không do NVIDIA hay nhà xuất bản nào bảo trợ. Chỉ xử lý tác phẩm bạn có quyền sử dụng.

Bản chạy trong trình duyệt ở [lilyzono.pages.dev](https://lilyzono.pages.dev/) không được phát triển trong repo này.

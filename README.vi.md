**Tiếng Việt** · [English](README.md) · [Français](README.fr.md)

<h1 align="center">Lilyzono</h1>

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

<p align="center">
  <a href="#đồng-hành"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Đồng hành"><img src="docs/brand/tagline-vi.svg" width="79%" align="middle" alt="Đọc truyện dịch mọi nền tảng ngay trên máy của bạn"></a>
</p>

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Lilyzono là ứng dụng Windows để dịch manga, manhwa và manhua:

- [**Studio**](#studio) xóa chữ, dịch và dàn chữ cho một trang hoặc cả chương.
- [**LilyDive**](#lilydive) thao tác Studio thay bạn khi bạn gõ hoặc nói điều cần làm.
- [**Đồng hành**](#đồng-hành) hiện bản dịch ngay trên cửa sổ đang mở truyện, không cần nhập trang nào.

![Một trang truyện trong Studio: tìm chữ Nhật, xóa chữ rồi dàn lời Việt](docs/images/example-demo-vi.webp)

App tìm chữ, xóa chữ và dàn chữ ngay trên máy bạn, không gửi ảnh đi đâu. Tải model xong thì các bước này chạy được khi không có mạng. Không bắt buộc có card NVIDIA. Truyện tiếng Nhật, Hàn hoặc Trung dịch được sang tiếng Việt, Anh, Tây Ban Nha, Bồ Đào Nha, Indonesia, Pháp, Đức hoặc Ý, tùy [bộ dịch](#bộ-dịch) bạn chọn.

> **Bản tải về hiện là v0.9.9.** LilyDive, thẻ Agent, **Quét chương**, **Tên và thuật ngữ**, **Câu đã dịch** và sáu ngôn ngữ ngoài tiếng Việt, tiếng Anh chỉ mới có trong mã nguồn ở đây, chưa có trong v0.9.9. Danh sách đầy đủ nằm ở mục **Unreleased** của [CHANGELOG.md](CHANGELOG.md).

## Cài app

Cần Windows 10 hoặc 11 bản 64-bit.

1. **Tải** [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip) (khoảng 46 MB).
2. **Giải nén**: bấm chuột phải vào tệp ZIP, chọn **Extract All…** (**Trích xuất Tất cả…**). Đừng mở app ngay trong tệp ZIP. Để thư mục ở **Documents** hoặc **Desktop**, không để trong `C:\Program Files`, vì ở đó app không tự cập nhật được.
3. **Mở** `Lilyzono.exe` trong thư mục vừa giải nén. Các tệp trong thư mục phải ở cùng nhau; muốn mở nhanh thì tạo lối tắt, đừng chuyển riêng `Lilyzono.exe`.
4. Bản phát hành chưa ký số nên lần đầu Windows có thể hiện khung **"Windows protected your PC"** (**"Windows đã bảo vệ PC của bạn"**). Bấm **More info** (**Thêm thông tin**), rồi **Run anyway** (**Vẫn chạy**). Muốn chắc tệp không bị sửa, đối chiếu mã SHA-256 ở [trang phát hành](https://github.com/lilyzono-world/lilyzono/releases/latest) trước khi mở.

Lần đầu mở, app hiện **Hướng dẫn** với một trang tập. Lần đầu quét thoại cần mạng để tải model; riêng model tìm chữ và xóa chữ khoảng 380 MB.

**App không mở được?**

- Hiện "Lilyzono could not start…": cài [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (mục **Evergreen Bootstrapper**) rồi mở lại. Windows 11 có sẵn phần này.
- Bấm đúp mà không thấy gì: kiểm tra đã giải nén chưa và `Lilyzono.exe` có nằm cạnh `studio.pack` không.
- Vẫn lỗi thì [báo lỗi](https://github.com/lilyzono-world/lilyzono/issues/new/choose), ghi phiên bản Windows và nội dung thông báo.

**Cập nhật:** khi có bản mới, app hiện thông báo; bấm **Cập nhật** để app tải, kiểm tra và cài. Nếu nút là **Tải bản mới**, tải ZIP mới và giải nén đè lên thư mục cũ.

**Gỡ app:** lưu dự án và xuất ảnh trước, rồi xóa thư mục đã giải nén. Bản nháp, cài đặt và model nằm ở `%LOCALAPPDATA%\Lilyzono`; xóa cả thư mục đó nếu muốn bỏ hết.

## Studio

| Ảnh gốc | Xóa chữ | Dàn chữ |
| --- | --- | --- |
| ![Trang gốc có lời thoại tiếng Nhật](docs/images/example-raw.webp) | ![Cùng trang sau khi xóa chữ](docs/images/example-clean.webp) | ![Cùng trang với lời thoại tiếng Việt](docs/images/example-lettered.webp) |

1. **Mở** ảnh, CBZ, ZIP, PDF, PSD/PSB hoặc dự án Lilyzono (LZP), mỗi lần tối đa 50 trang. Dải webtoon dài được tách thành trang ở khoảng trống giữa các khung tranh.
2. **Quét thoại** tìm bóng thoại, chữ ngoài bóng và chữ hiệu ứng, rồi đọc chữ gốc.
3. **Xóa chữ** bỏ chữ gốc và vẽ lại nền phía sau.
4. **Dịch** bằng bộ dịch bạn chọn, hoặc tự gõ, hoặc nạp bản dịch có sẵn (TXT, DOCX, XLSX).
5. **Dàn chữ** đặt bản dịch vào trang để bạn chỉnh tiếp.
6. **Xuất** PNG, PSD tách lớp, CBZ, PDF hoặc ZIP, hay lưu dự án LZP để làm tiếp.

Bạn có thể bấm từng bước, hoặc để nút **Dịch trang** chạy liền cả chuỗi cho một trang hay mọi trang. **Theo lô** xếp nhiều chương chạy lần lượt.

Các công cụ chỉnh tay:

- **Lời thoại** xếp chữ gốc cạnh bản dịch, số thứ tự khớp với khung trên trang. **Tìm và thay** (`Ctrl+F`) làm trên mọi trang đang mở.
- **Tên và thuật ngữ** giữ cách viết tên thống nhất trong cả bộ. **Câu đã dịch** đưa lại bản dịch cũ khi chương sau có đúng câu gốc đó.
- Thanh chỉnh chữ dưới khung đang chọn đổi font, cỡ, màu, viền, hướng chữ, căn lề và khoảng cách. Kéo khung thì chữ đi theo.
- **Lớp** có cọ, tẩy và đóng dấu sao chép. **So sánh** đặt bản gốc cạnh thành phẩm. **Đọc** xem trang toàn màn hình.

Cách dùng từng phần có trong [hướng dẫn sử dụng](docs/guides/huong-dan-su-dung.md).

**App làm đúng đến đâu?** Trên [các trang vẽ sẵn để đo](tests/page-quality/README.md), app tìm và xóa đủ 22 dòng thoại trong bóng, đọc đúng 98% số chữ. Chữ nằm trên hình vẽ đọc đúng 82%, còn chữ hiệu ứng chỉ 33%, nên hãy xem lại phần này.

**Nhanh đến đâu?** Trên laptop RTX 4060, quét, xóa và dàn chữ một trang như trên mất khoảng 10 giây, hoặc 35 giây khi tắt card đồ họa. Số này đo ở bản 0.9.3, không tính thời gian dịch.

<sub>Trang truyện trong bảng và trong đoạn hình động được đăng với sự cho phép và không thuộc giấy phép của repo này. Lời Việt nhập tay. Đoạn hình động đã cắt thời gian chờ. Ảnh đã xóa chữ và đoạn hình động làm bằng bản sau v0.9.9 với font đi kèm app; ảnh dàn chữ làm bằng app 0.9.4 với font cài trên máy.</sub>

## LilyDive

Bấm **LilyDive** ở thanh trên cùng rồi gõ hoặc nói điều bạn muốn, bằng tiếng Việt hoặc tiếng Anh. Một bông hoa hiện ở đầu cửa sổ, kèm việc LilyDive đang nghe hoặc đang làm và nút dừng.

![LilyDive vừa mở trang 3 rồi mở thẻ Lớp theo yêu cầu “mở trang 3 rồi mở lớp”](docs/images/lilydive-vi.webp)

- **Gọi đúng tên thứ có trong Studio thì làm ngay**, trên máy bạn, không cần model AI: "mở trang 3 rồi mở lớp", "đổi sang Google Dịch rồi dịch trang 2 sang tiếng Anh". Gõ không dấu cũng được.
- **Yêu cầu khác thì cần một model** nối trong thẻ **Agent**: ChatGPT, Ollama, LM Studio, Claude Code hoặc Gemini CLI. Model chọn từng bước, Studio kiểm tra rồi mới làm.
- **Bạn vẫn là người quyết định.** Xuất tệp, dịch qua mạng và mọi nút chưa chắc vô hại đều chờ bạn bấm **Cho phép**. **Auto** bỏ qua phần lớn câu hỏi, nhưng xóa trang, xóa dữ liệu đã lưu, tải gói lớn và chọn tệp thì luôn hỏi.
- **Bấm chuột, cuộn hoặc gõ phím là giành lại quyền** ngay. `Esc` dừng yêu cầu, bấm thêm lần nữa thì tắt LilyDive.

Phần nghe giọng nói tải riêng: 567 MB cho máy có card đồ họa app dùng được, 252 MB cho máy không có. Âm thanh được xử lý trên máy bạn, không lưu lại và không gửi đi. Trên i7-13650HX và RTX 4060 Laptop, một câu lệnh ngắn được nhận ra trong 0,31–0,45 giây; lâu hơn nếu chương trình khác đang dùng card đồ họa. App vẫn nghe nhầm: trên 25 bản thu người Việt, model lớn sai 11% số từ, model nhỏ sai 24%.

LilyDive chỉ thao tác trong Studio, không điều khiển chương trình khác.

## Đồng hành

Đọc truyện trong trình duyệt hoặc ứng dụng đọc truyện như bình thường. Khi bạn dừng cuộn, Lilyzono dịch phần đang hiện; khi bạn cuộn tiếp, bản dịch ẩn đi.

1. Trong Studio, chọn Google Dịch, API Key hoặc model trên máy, rồi bấm **Đồng hành**.
2. Chọn cửa sổ đang mở truyện. Kéo chuột trên ảnh xem trước để khoanh vùng truyện, hoặc giữ nguyên cả cửa sổ.
3. Bấm **Bắt đầu dịch**. Bạn có thể thu nhỏ Studio.

**Bấm vào nhân vật** để tạm dừng hoặc dịch tiếp, **kéo** để dời chỗ, **bấm chuột phải** để xem bản gốc, chọn lại vùng, đổi cửa sổ hoặc về Studio. Kiểu hiển thị **Nhanh** phủ màu nền lên chữ gốc; **Chất lượng** vẽ lại nền và lâu hơn.

**Quét chương** chụp cả chương từ cửa sổ đó thành các trang để làm trong Studio, và không gọi bộ dịch nào:

1. Mở đầu chương, chọn cửa sổ, khoanh sát vùng truyện, rồi chọn **Tự cuộn**, cuộn bằng tay hoặc lật từng trang.
2. Bấm **Bắt đầu quét** và để cửa sổ hiện trên màn hình. Nếu cuộn tay, chừa lại một phần ảnh cũ để app ghép.
3. Bấm **Kết thúc** trước khi trang web sang chương khác. Xem lại các chỗ cắt được đánh dấu rồi nhập vào Studio, tối đa 50 trang mỗi bộ.

## Bộ dịch

| Bộ dịch | Ngôn ngữ | Chạy ở đâu | Cần gì |
| --- | --- | --- | --- |
| Google Dịch | Nhật, Hàn, Trung → cả tám ngôn ngữ | Trực tuyến | Không cần key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc máy chủ tương thích OpenAI | Nhật, Hàn, Trung → cả tám ngôn ngữ | Trực tuyến | API Key của bạn |
| JVR 9 Quality (chọn sẵn) | Nhật → Việt | Trên máy | Tải 6,7 GB, RAM 12 GB |
| JVR 7 Lite | Nhật → Việt | Trên máy | Tải 4,2 GB, RAM 8 GB |
| JVR 7 | Nhật → Việt | Trên máy | Tải 15,8 GB, RAM 24 GB |
| Hy-MT3 1.8B | Nhật → Việt hoặc Anh | Trên máy | Tải 1,4 GB, RAM 8 GB |
| Index-Translate 9B | Nhật, Hàn, Trung → Việt hoặc Anh | Trên máy | Tải 5,8 GB, RAM 16 GB |

Tám ngôn ngữ là Việt, Anh, Tây Ban Nha, Bồ Đào Nha (Brazil), Indonesia, Pháp, Đức và Ý. Model trên máy tải một lần, khi dùng lần đầu.

## Dữ liệu nào rời khỏi máy

| Khi bạn dùng | Dữ liệu gửi đi |
| --- | --- |
| Quét thoại, xóa chữ, dàn chữ, nghe giọng nói, model dịch trên máy | Không có |
| Google Dịch | Lời thoại |
| API Key | Lời thoại. Trong Studio, model đọc được ảnh còn nhận cả ảnh trang; trong Đồng hành thì không |
| Chat với Agent | Tin nhắn và đoạn chat gần đây, tới model bạn nối |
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
| [frontend/](frontend/), [site/](site/) | Giao diện Studio và các tệp tĩnh của nó |
| [tests/](tests/), [tools/](tools/) | Test và script build |

Đọc thêm: [bản đồ thư mục](docs/architecture/repository-layout.md), [cách app Windows hoạt động](desktop/README.md), [các tài liệu khác](docs/README.md).

## Đóng góp

Hỏi đáp và khoe trang đã làm tại [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) hoặc [Discord](https://discord.gg/H8TKBS5xdZ). [Báo lỗi và góp ý](https://github.com/lilyzono-world/lilyzono/issues/new/choose) bằng tiếng Việt hoặc tiếng Anh. Muốn sửa mã thì đọc [CONTRIBUTING.md](CONTRIBUTING.md) trước. Lỗ hổng bảo mật xin báo riêng theo [SECURITY.md](SECURITY.md). Mọi người tham gia tuân theo [quy tắc ứng xử](CODE_OF_CONDUCT.md).

## Giấy phép

Mã do Lilyzono viết phát hành theo [Apache License 2.0](LICENSE). Mã, model, font và nhãn hiệu của bên thứ ba giữ điều khoản riêng: xem [NOTICE.md](NOTICE.md) và [site/licenses](site/licenses/). Dự án độc lập, không do NVIDIA hay nhà xuất bản nào bảo trợ. Chỉ xử lý tác phẩm bạn có quyền sử dụng.

Bản chạy trong trình duyệt ở [lilyzono.pages.dev](https://lilyzono.pages.dev/) không được phát triển trong repo này.

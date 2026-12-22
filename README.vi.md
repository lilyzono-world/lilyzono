**Tiếng Việt** · [English](README.md) · [Français](README.fr.md)

<h1 align="center">Lilyzono</h1>

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

<p align="center">
  <a href="#đồng-hành"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Đồng hành"><img src="docs/brand/tagline-vi.svg" width="79%" align="middle" alt="Đọc truyện dịch mọi nền tảng ngay trên máy của bạn"></a>
</p>

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Lilyzono là ứng dụng Windows để dịch manga, manhwa và manhua. Dùng **Studio** để xóa chữ, dịch và dàn chữ cho từng trang hoặc cả chương. Nếu chỉ muốn đọc, bật [**Đồng hành**](#đồng-hành) để xem bản dịch ngay trên cửa sổ đang mở truyện.

![Một trang truyện trong Studio: tìm chữ Nhật, xóa chữ rồi dàn lời Việt](docs/images/example-demo-vi.webp)

- **Chạy trên máy bạn.** Tìm chữ, xóa chữ và dàn chữ không gửi ảnh đi đâu, và dùng được khi không có mạng sau lần tải model đầu tiên.
- **Không cần card NVIDIA.** Máy yếu chỉ quét và xóa chậm hơn; chất lượng không đổi vì app dùng cùng mô hình. Xem [thời gian đo](#ví-dụ-và-tốc-độ).
- **Tự chọn cách dịch.** Google Dịch, API Key của bạn, model chạy trên máy, hoặc bản dịch bạn tự làm.
- **Từ tiếng Nhật, Hàn hoặc Trung** sang tiếng Việt, Anh, Tây Ban Nha, Bồ Đào Nha, Indonesia, Pháp, Đức hoặc Ý. [Bộ dịch nào dịch được gì](#bộ-dịch).

## Đồng hành

Từ v0.9.8, bạn có thể đọc truyện trong trình duyệt hoặc ứng dụng đọc truyện mà không cần tải từng trang vào Studio. Khi bạn cuộn, bản dịch cũ ẩn đi. Khi bạn dừng, Lilyzono dịch phần truyện đang hiện trên màn hình.

1. Trong Studio, chọn Google Dịch, API Key hoặc model trên máy rồi bấm **Đồng hành**.
2. Chọn cửa sổ đang mở truyện. Kéo chuột trên ảnh xem trước để khoanh vùng trang truyện, hoặc giữ nguyên cả cửa sổ.
3. Bấm **Bắt đầu dịch**. Bạn có thể thu nhỏ Studio và tiếp tục đọc như bình thường.

**Bấm vào nhân vật** để tạm dừng hoặc tiếp tục dịch. **Kéo** để di chuyển nhân vật nếu che mất chữ. **Bấm chuột phải** để xem bản gốc, chọn lại vùng dịch, đổi cửa sổ hoặc quay về Studio.

Khi dùng Đồng hành, Google Dịch và các dịch vụ API chỉ nhận phần chữ Lilyzono đọc được, không nhận ảnh cửa sổ.

### Dịch trực tiếp và Quét chương (bản đang phát triển)

- **Dịch trực tiếp** mặc định dùng **Nhanh**: phủ chữ gốc bằng màu nền gần đó. Chọn **Chất lượng** để phục hồi nền. Khi cuộn, app tận dụng phần ảnh trùng và các câu đã dịch trong phiên. Bấm chuột phải vào nhân vật để xem thời gian xử lý và số token nếu dịch vụ có trả về.
- **Quét chương** không cần chọn bộ dịch. Mở đầu chương, chọn cửa sổ và khoanh sát vùng truyện, bỏ thanh công cụ. Chọn **Tự cuộn**, cuộn bằng tay hoặc lật từng trang. Với trang đôi, chọn thứ tự tách trái/phải. Bấm **Bắt đầu quét** và giữ cửa sổ hiển thị. Khi cuộn tay, giữ một phần ảnh cũ để ghép và đợi số lần chụp tăng.
- Bấm **Kết thúc** trước khi sang chương khác, nhất là trên trang tự tải chương kế. Nếu không ghép được, cuộn lùi một chút rồi tiếp tục. App ghép và cắt ảnh trên máy ở độ phân giải hiển thị, lưu tạm trong lúc quét. Kiểm tra các điểm cắt được đánh dấu, tách, ghép hoặc bỏ trang trước khi nhập. Studio nhận tối đa 50 trang mỗi bộ.
- Trong cài đặt dịch, bỏ chọn tự mở nếu muốn luôn xem lại. Quét không gọi API dịch. **Dịch lần quét tiếp theo** mặc định tắt: nếu bật, các trang mới sẽ được dịch trong Studio sau khi nhập, theo bộ dịch và quy tắc gửi ảnh của Studio.

## Cài app

Cần máy Windows 10 hoặc 11 bản 64-bit. Không cần cài Node.js, Rust hay công cụ lập trình nào.

### Lần đầu cài

1. **Tải app.** Bấm vào [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip). Tệp khoảng 46 MB, thường nằm trong thư mục **Downloads** (Tải xuống).
2. **Giải nén.** Bấm chuột phải vào tệp ZIP, chọn **Extract All…** (Windows tiếng Việt: **Trích xuất Tất cả…**), rồi bấm **Extract** (**Trích xuất**). Windows tạo thư mục `Lilyzono-Windows-x64` cạnh tệp ZIP.
   - Phải giải nén ra trước. Nếu bấm đúp vào `Lilyzono.exe` ngay trong tệp ZIP, app thiếu các tệp đi kèm (`studio.pack`, `onnxruntime.dll`, `DirectML.dll`) và không chạy đúng.
   - Nên để thư mục này ở chỗ của riêng bạn, như **Documents** hoặc **Desktop**, không đặt trong `C:\Program Files`. Ở `Program Files` app không tự ghi được bản cập nhật.
3. **Mở app.** Vào thư mục vừa giải nén, bấm đúp **`Lilyzono.exe`**.
4. **Nếu Windows cảnh báo.** Bản phát hành chưa ký số nên lần mở đầu Windows có thể hiện khung xanh **"Windows protected your PC"** (**"Windows đã bảo vệ PC của bạn"**). Bấm **More info** (**Thêm thông tin**), rồi **Run anyway** (**Vẫn chạy**). Muốn chắc tệp không bị sửa, đối chiếu mã SHA-256 ở [trang phát hành](https://github.com/lilyzono-world/lilyzono/releases/latest) trước khi mở.
5. **Lần đầu dùng.** App tự mở phần **Hướng dẫn** với một trang tập. Lần đầu quét thoại, app tải các model tìm, đọc và xóa chữ; riêng model tìm và xóa chữ khoảng 380 MB, nên cần mạng ở lần này. Sau đó các bước này chạy được khi không có mạng.

### Tạo lối tắt để mở nhanh

Bấm chuột phải vào `Lilyzono.exe`, chọn **Send to → Desktop (create shortcut)** (**Gửi tới → Màn hình nền (tạo lối tắt)**). Trên Windows 11, chọn **Show more options** (**Hiển thị thêm tùy chọn**) trước để thấy mục này. Từ đó mở app bằng biểu tượng trên màn hình nền. Đừng chuyển riêng `Lilyzono.exe` ra chỗ khác: tệp phải ở cùng thư mục với các tệp đi kèm.

### App không mở được

- **Hiện thông báo "Lilyzono could not start…"**: máy thiếu [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Windows 11 có sẵn; Windows 10 thường có sẵn nếu đã cập nhật Edge. Nếu thiếu, vào trang đó, tải **Evergreen Bootstrapper**, cài rồi mở lại app.
- **Bấm đúp mà không thấy gì**: kiểm tra đã giải nén chưa (bước 2) và `Lilyzono.exe` có nằm cạnh `studio.pack` không.
- Vẫn lỗi thì [báo lỗi](https://github.com/lilyzono-world/lilyzono/issues/new/choose), ghi phiên bản Windows và nội dung thông báo.

### Cập nhật và gỡ app

- **Cập nhật**: khi có bản mới, app hiện thông báo. Bấm **Cập nhật** là app tự tải, kiểm tra và cài, rồi mời mở lại. Nếu nút là **Tải bản mới** (thư mục app không ghi được), tải ZIP mới và giải nén đè lên thư mục cũ.
- **Gỡ app**: đóng app rồi xóa thư mục đã giải nén. Bản nháp, cài đặt và model đã tải nằm ở `%LOCALAPPDATA%\Lilyzono`; xóa cả thư mục đó nếu muốn bỏ hết. Lưu dự án hoặc xuất ảnh trước khi xóa.

Cách dùng từng bước: [hướng dẫn sử dụng](docs/guides/huong-dan-su-dung.md). Thay đổi của từng bản: [CHANGELOG.md](CHANGELOG.md).

## Ví dụ và tốc độ

| Ảnh gốc | Xóa chữ | Dàn chữ |
| --- | --- | --- |
| ![Trang gốc có lời thoại tiếng Nhật](docs/images/example-raw.webp) | ![Cùng trang sau khi xóa chữ](docs/images/example-clean.webp) | ![Cùng trang với lời thoại tiếng Việt](docs/images/example-lettered.webp) |

Trang này chọn **Xóa SFX** nên chữ hiệu ứng cũng được xóa. Ảnh đã xóa chữ và đoạn hình động ở đầu trang làm bằng bản Studio đang phát triển sau v0.9.9, chạy trong trình duyệt: lời Việt nhập tay, vị trí và cỡ chữ do Studio tự chọn, chữ vẽ bằng font đi kèm app. Ảnh đã dàn chữ lấy từ app 0.9.4, dùng font cài sẵn trên máy, nên nền phía sau chữ là kết quả của bản cũ. Đoạn quay đã cắt thời gian chờ, khoảng 4 phút để quét thoại và khoảng 1 phút để xóa chữ, trên 4 nhân CPU, không có bộ xử lý riêng của app. Trang truyện được đăng với sự cho phép và không thuộc giấy phép của repo này.

Thời gian xử lý chính trang này (1411 × 2000, 7 câu thoại, giữ chữ hiệu ứng):

| Bước | Có NVIDIA | Không có NVIDIA |
| --- | --- | --- |
| Quét thoại (tìm và đọc chữ) | 7,4 giây | 26,5 giây |
| Xóa chữ | 2,1 giây | 8,7 giây |
| Dàn chữ | 0,2 giây | 0,2 giây |
| **Cả ba bước** | **9,8 giây** | **35,3 giây** |
| Trang đầu sau khi mở app | 12,0 giây | 47,2 giây |

Dịch bằng API Key không tính trong bảng: thời gian đó tùy nhà cung cấp, model và mạng.

Đo trên app Windows 0.9.3, laptop RTX 4060 8 GB, Core i7-13650HX, RAM 24 GB. Số trong bảng là trung vị của ba trang sau trang đầu. Cột NVIDIA chạy bằng DirectML, chưa cài gói CUDA. Cột không có NVIDIA đo trên cùng máy, chọn **Không có NVIDIA** và tắt GPU, chưa cài gói tăng tốc CPU.

App tìm, đọc và xóa đúng bao nhiêu chữ được đo trên [các trang vẽ sẵn](tests/page-quality/README.md): cả 13 bóng thoại ở đó đều đọc đúng và xóa sạch, còn chữ hiệu ứng vẽ tay thường bị đọc sai.

## Làm được gì

1. **Mở** ảnh, CBZ, ZIP, PDF, PSD/PSB hoặc dự án Lilyzono (LZP). Dải webtoon dài được tách thành trang ở khoảng trống giữa các khung tranh.
2. **Quét thoại**: tìm bóng thoại, chữ ngoài bóng và chữ hiệu ứng, rồi đọc chữ gốc.
3. **Xóa chữ** gốc và phục hồi nét vẽ phía sau.
4. **Dịch**, hoặc tự gõ, dán bản dịch có sẵn (TXT, DOCX, XLSX).
5. **Dàn chữ** bản dịch vào trang rồi chỉnh lại.
6. **Xuất** PNG, PSD tách lớp, CBZ, PDF hoặc ZIP, hay lưu dự án LZP để làm tiếp.

Bấm từng bước, hoặc để nút **Dịch** chạy liền cả chuỗi cho một trang hay mọi trang. **Theo lô** xếp nhiều chương chạy lần lượt.

Chỉnh tay trong Studio:

- **Lời thoại**: chữ gốc và bản dịch của từng câu, số thứ tự khớp với khung trên trang.
- **Tên và thuật ngữ**: cách viết tên trong bộ truyện này, mỗi dòng một tên. Google Dịch, API Key và model trên máy đều dịch theo danh sách; danh sách lưu cùng dự án.
- **Tìm và thay** (Ctrl+F): liệt kê mọi chỗ khớp trên các trang đang mở, thay từng chỗ hoặc tất cả, hoàn tác một lần là xong.
- **Câu đã dịch**: giữ câu đã dịch của một bộ truyện trên máy bạn và đưa ra để chọn khi chương sau có đúng câu gốc đó.
- **Thanh chỉnh chữ** hiện ngay dưới khung đang chọn: font, cỡ, màu, viền, hướng chữ, căn lề, khoảng cách.
- **Khung chữ** kéo và đổi cỡ trên trang, chữ đi theo khung.
- **Lớp**: các lớp ảnh, kèm cọ, tẩy và đóng dấu sao chép.
- **So sánh**: bản gốc và thành phẩm trên cùng một trang, có vạch chia để kéo, và lưu được ảnh PNG gồm cả hai.
- **Đọc**: xem trang toàn màn hình trên nền đen.

## Bộ dịch

| Bộ dịch | Ngôn ngữ | Chạy ở đâu | Cần gì |
| --- | --- | --- | --- |
| Google Dịch | Nhật, Hàn, Trung → cả tám ngôn ngữ | Trực tuyến | Không cần key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude hoặc máy chủ tương thích OpenAI | Nhật, Hàn, Trung → cả tám ngôn ngữ | Trực tuyến | API Key của bạn |
| JVR 7 Lite, JVR 9 Quality, JVR 7 | Nhật → Việt | Trên máy | Tải 4,2, 6,7 hoặc 12,7 GB; RAM 8, 12 hoặc 20 GB |
| Hy-MT3 1.8B | Nhật → Việt hoặc Anh | Trên máy | Tải khoảng 1,4 GB, RAM 8 GB |
| Index-Translate 9B | Nhật, Hàn, Trung → Việt hoặc Anh | Trên máy | Tải 5,8 GB, RAM 16 GB |

Tám ngôn ngữ là Việt, Anh, Tây Ban Nha, Bồ Đào Nha (Brazil), Indonesia, Pháp, Đức và Ý. Chọn bộ dịch ở phía trên cửa sổ. Model tải một lần khi dùng lần đầu; máy ít RAM thì chọn model nhẹ hơn hoặc dịch trực tuyến.

Khi dịch trang truyện trong Studio, lời thoại được gửi tới dịch vụ trực tuyến bạn chọn. Với API Key của model đọc được ảnh, ảnh trang cũng được gửi kèm.

## Dựng từ mã nguồn

Cài Node.js 22.18 trở lên và Rust stable qua rustup.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # Rust sang WASM, rồi Studio vào dist/site/
node tools/build_desktop.ts   # target/release/Lilyzono.exe và studio.pack
```

### Mã nguồn

Rust làm phần xử lý; TypeScript vẽ giao diện và chuyển dữ liệu. Studio và engine của app dùng chung mã Rust.

| Thư mục | Nội dung |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Xử lý trang: kết quả tìm chữ, OCR, xóa chữ, dàn chữ, PDF và dự án |
| [crates/wasm-editor](crates/wasm-editor/) | Mã Rust biên dịch sang WebAssembly cho Studio |
| [crates/engine](crates/engine/) | Chạy model tìm chữ và xóa chữ trong app Windows bằng ONNX Runtime |
| [crates/](crates/) | Thư viện khác: quy tắc dịch, PSD, tệp lời thoại, lệnh build |
| [desktop/](desktop/) | App Windows |
| [frontend/](frontend/), [site/](site/) | Giao diện Studio viết bằng TypeScript và các tệp tĩnh của nó |
| [tests/](tests/), [tools/](tools/) | Test và script build |

Xem đầy đủ ở [bản đồ thư mục](docs/architecture/repository-layout.md); tài liệu kỹ thuật khác nằm trong [docs/](docs/README.md).

## Đóng góp

Hỏi đáp và khoe trang đã làm tại [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) hoặc [Discord](https://discord.gg/H8TKBS5xdZ). Báo lỗi, góp ý và pull request đều được chào đón, bằng tiếng Việt hoặc tiếng Anh. Bắt đầu từ [CONTRIBUTING.md](CONTRIBUTING.md) và [mẫu issue](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Lỗ hổng bảo mật xin báo riêng theo [chính sách bảo mật](SECURITY.md). Mọi người tham gia tuân theo [quy tắc ứng xử](CODE_OF_CONDUCT.md).

## Giấy phép

Mã do Lilyzono viết phát hành theo [Apache License 2.0](LICENSE). Mã, model, font và nhãn hiệu bên thứ ba giữ điều khoản riêng: xem [NOTICE.md](NOTICE.md) và [site/licenses](site/licenses/). Dự án độc lập, không do NVIDIA hay nhà xuất bản nào bảo trợ. Chỉ xử lý tác phẩm bạn có quyền sử dụng.

## Bản web

Bản chạy trong trình duyệt, không cần cài: [lilyzono.pages.dev](https://lilyzono.pages.dev/). Repo này chỉ phát triển app Windows.

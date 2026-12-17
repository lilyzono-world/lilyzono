# Bảo trì Lilyzono trên Cloudflare Pages

Bản bảo trì trả HTTP `503` cùng thông báo “Lilyzono đang bảo trì. Vui lòng quay lại sau.” trên trang chủ, tài nguyên tĩnh và API. Trình duyệt đã nhập mã truy cập lưu quyền qua cookie HTTPS khi đóng rồi mở lại. Cookie được gia hạn khi mở trang chủ trong đợt bảo trì. Chỉ nhập mã ở trình duyệt bạn muốn cấp quyền.

## Bật bảo trì

Ghi lại bản Production hiện tại trong **Workers & Pages → lilyzono → Deployments** và mã commit của bản đó (`$releaseRef`). Checkout commit này rồi chạy `npm ci` và `npm run build`; script tạo thư mục triển khai tạm từ `dist/site` và `functions` của bản build đó.

Tạm tắt workflow **Deploy website** trong GitHub Actions (Actions → Deploy website → Disable workflow) để push lên `main` không thay thế bản bảo trì. Trong **Settings → Runtime → Fail open / closed**, ghi lại cấu hình và chọn **Fail closed** để Pages giữ chặn truy cập nếu Functions hết hạn mức.

Trong **Settings → General → Preview access**, chọn **Restrict previews** nếu các địa chỉ triển khai cũ đang công khai. Thử mở một địa chỉ cũ trong cửa sổ ẩn danh để kiểm tra Cloudflare Access yêu cầu đăng nhập.

```powershell
$releaseRef = 'SHA-cua-ban-Production'
$maintenanceKey = node -p 'require("node:crypto").randomBytes(32).toString("hex")'
$keyHash = $maintenanceKey | node -p 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(0, "utf8").trim()).digest("hex")'
git checkout $releaseRef
npm ci
npm run build
$maintenanceFolder = node tools/prepare_maintenance.ts $keyHash
Push-Location -LiteralPath $maintenanceFolder
try {
  npx wrangler pages deploy dist/site --project-name lilyzono --branch main --commit-hash $releaseRef --commit-message 'Lilyzono maintenance'
} finally {
  Pop-Location
}
```

Sau khi deploy thành công, chạy lệnh sau trên máy bạn để cấp quyền cho trình duyệt mặc định. Trình duyệt xoá mã khỏi địa chỉ trước khi gửi và lưu quyền qua cookie. Nếu bạn xoá cookie hoặc đổi hồ sơ trình duyệt, dùng lại lệnh với `$maintenanceKey`.

```powershell
Start-Process "https://lilyzono.pages.dev/__lilyzono_maintenance/access#$maintenanceKey"
```

Để mở lại bằng mã đã lưu trên máy Windows đang dùng cho đợt bảo trì này, chạy `.\tools\open_maintenance.ps1` trong thư mục dự án.

Mở trang chủ trong cửa sổ ẩn danh để kiểm tra thông báo và trong trình duyệt vừa cấp quyền để kiểm tra trình dàn chữ. Một lần deploy thủ công mới lên Production sẽ thay thế bản bảo trì.

## Mở lại web

Trong **Deployments**, mở dấu **⋯** cạnh bản Production đã ghi lại và chọn **Rollback to this deployment**. Bật lại workflow **Deploy website** và khôi phục **Fail open / closed** về cấu hình đã ghi. Kiểm tra lại trang chủ trong cửa sổ ẩn danh.

Nếu bạn muốn trả các địa chỉ xem trước về trạng thái công khai như trước đợt bảo trì, mở **Settings → General → Preview access → Manage** và gỡ ứng dụng Cloudflare Access đã tạo cho các địa chỉ phụ của dự án.

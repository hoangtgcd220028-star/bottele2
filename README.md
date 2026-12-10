# BotTele

Bot Telegram tiếng Việt quản lý danh mục, số dư, lịch sử, hỗ trợ, giao sản phẩm và vận hành cửa hàng Canboso. Kênh thanh toán độc lập có trang `/checkout` và API, với hai cách trả tiền.

1. **Chuyển khoản từng đơn.** Kênh tạo QR riêng cho đơn. Webhook SePay đối soát tiền vào rồi mới đưa đơn vào hàng đợi.
2. **Nạp ví và dùng số dư.** Khách tự tạo QR nạp ví. Tiền vào được ghi một lần vào sổ cái. Tạo đơn dùng ví sẽ trừ số dư và xếp hàng trong cùng giao dịch cơ sở dữ liệu.

Trang checkout cho phép xem tồn kho và số lượng cửa hàng đã giao, nhập số lượng, xác nhận tổng tiền và chọn cách trả tiền. QR riêng của đơn có thời hạn năm phút. Bot Telegram hỏi số lượng ngay khi khách chọn sản phẩm. Tin nhắn số lượng hợp lệ tạo đơn chờ thanh toán với giá cửa hàng. Khách mở checkout độc lập bằng phiên của mình, chọn cách trả trên chính đơn đã ghi nhận.

Bot không chứa nút thanh toán, hoá đơn, QR hay đường dẫn checkout. Kênh độc lập được vận hành ngoài Telegram. [Chính sách thanh toán hàng số của Telegram](https://core.telegram.org/bots/payments-stars)

## Chạy trên Ubuntu

```bash
cd /var/BotTele
./scripts/setup.sh # dùng --replace nếu đã có file .env
./scripts/start.sh
```

Dùng tài khoản admin gửi `/start`, sau đó `/admin` và **Đồng bộ**. Chọn **Mở quản trị sản phẩm** để mở trang `/admin-store/` bằng mã dùng một lần do bot cấp. Trang này hỗ trợ tìm kiếm, bật/tắt bán, chỉnh tên/mô tả và chọn quy tắc giá. **Cộng lãi cố định** và **Cộng lãi theo % giá vốn** tự cập nhật giá bán sau mỗi lần đồng bộ. **Giá cố định** tạm dừng bán khi giá bán không cao hơn giá vốn. Xem **Lệnh quản trị** để đặt giá, chỉnh thông tin và bật bán. Khách phải gửi `/start` để bot biết nơi giao đơn. Nhân viên có thể cấp mã truy cập checkout thời hạn một giờ, hoặc một dịch vụ đã xác thực khách có thể tự động gọi API cấp mã.

```bash
./scripts/checkout-access.sh TELEGRAM_ID
```

| Việc cần làm | Lệnh |
|---|---|
| Dừng | `docker compose stop` |
| Khởi động lại | `docker compose restart` |
| Log ứng dụng | `docker compose logs -f app` |
| Trạng thái container | `docker compose ps --all` |
| Health | `curl -fsS http://127.0.0.1:3000/health` |
| Backup | `./scripts/backup.sh` |
| Cài lịch backup 02:15 UTC | `sudo ./scripts/install-backup-timer.sh` |
| Khôi phục kiểm tra | `./scripts/restore.sh backups/file.dump bottele_restore_20261210` |
| Cập nhật và migrate | `./scripts/update.sh` |
| Chạy kiểm thử tích hợp tách biệt | `./scripts/test.sh` |

- [Triển khai và cấu hình SePay](docs/deployment.md)
- [Kiến trúc, API và đối soát](docs/architecture.md)
- [Xử lý sự cố](docs/troubleshooting.md)

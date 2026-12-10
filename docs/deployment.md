# Triển khai Ubuntu

## Hạ tầng

Docker Engine và Compose lấy từ APT repository của Docker. PostgreSQL và Redis chỉ tham gia mạng nội bộ Compose. Ứng dụng chạy bằng tài khoản `node`, bind ra địa chỉ loopback của máy chủ, dùng long polling với Telegram và có restart policy. Compose áp dụng migration trước khi mở ứng dụng. [Docker Engine trên Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

Trước khi bật UFW, kiểm tra cổng SSH thực tế với `sudo sshd -T` và giữ quy tắc cho cổng hiện tại. Kiểm tra bằng kết nối SSH thứ hai. Nếu API dùng reverse proxy công khai, chỉ mở cổng TLS của reverse proxy. Khi dùng HTTP ACME hoặc redirect, proxy cũng cần cổng 80. UFW không tự bảo vệ mọi cổng publish của Docker. Compose chỉ publish ứng dụng trên loopback.

## Cấu hình bí mật

Chạy `./scripts/setup.sh` ở thư mục dự án. Nếu file `.env` hiện hữu, giữ bản sao quyền 0600 ở nơi hạn chế truy cập rồi chạy lệnh setup với `--replace` nếu muốn điền lại toàn bộ cấu hình. Không đưa `.env` vào Git, image hay log. Chọn BotFather token, ID admin, username hỗ trợ, buyer key Canboso và tài khoản ngân hàng SePay thực tế. Một ví nhà cung cấp nên phục vụ riêng BotTele nếu muốn phân bổ FIFO nhất quán.

Giữ khoá AES trong bản sao bảo mật riêng với file dump. Dùng lại khoá khi khôi phục để bot đọc được đơn còn đang xử lý và dữ liệu giao hàng.

## HTTPS và SePay

Trỏ DNS của một tên miền ổn định về máy chủ. Cấu hình reverse proxy TLS chuyển tiếp tới `http://127.0.0.1:3000`. Ví dụ Caddyfile sau khi đã cài Caddy. Thay `pay.example.com` bằng DNS thực tế.

```caddyfile
pay.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Đặt `PUBLIC_BASE_URL=https://pay.example.com`. Kênh ngoài Telegram dùng `https://pay.example.com/checkout`. Tunnel chỉ phù hợp cho thử nghiệm nếu chưa có DNS. [HTTPS tự động của Caddy](https://caddyserver.com/docs/automatic-https)

Trong SePay, chọn webhook cho **Có tiền vào**, đúng tài khoản nhận, định dạng JSON và **API Key**. Nhập giá trị `SEPAY_WEBHOOK_SECRET` tại SePay. Đặt endpoint `https://pay.example.com/webhooks/sepay`. Cho phép SePay gửi lại khi máy chủ trả lỗi ngoài 2xx. Với VA chính thức, đặt `SEPAY_ACCOUNT_MODE=va`, chọn đúng VA trong webhook và nhập số VA vào `SEPAY_BANK_ACCOUNT`. Backend so khớp trường `subAccount`. Đặt `SEPAY_MAX_TRANSFER` theo giới hạn của tài khoản. [Tài khoản VA trong webhook SePay](https://developer.sepay.vn/vi/sepay-webhooks/tai-khoan-ngan-hang)

QR dùng mã `BT` và 16 ký tự hex. Có thể cấu hình cấu trúc mã tương ứng trong SePay hoặc để webhook gửi mọi giao dịch tiền vào của tài khoản được chọn để máy chủ tự đọc nội dung. [Webhook SePay](https://docs.sepay.vn/tich-hop-webhooks.html) · [VietQR](https://docs.sepay.vn/tao-qr-code-vietqr-dong.html)

Kiểm tra `docker compose ps --all`, `health`, `/start`, `/admin` và xem log. Dùng bộ test giả lập hoặc công cụ gửi thử của SePay trước khi mở bán. Mẫu Gửi thử có ID 0 được xác nhận sau khi kiểm tra API key và không tạo giao dịch. Xem log ứng dụng để xác nhận đã nhận mẫu. Các endpoint tạo đơn và nạp tiền được bật khi `SEPAY_ENABLED=true`.

## Sao lưu

`./scripts/install-backup-timer.sh` tạo lịch hằng ngày và thực hiện một lần backup ngay. File PostgreSQL custom-format có quyền 0600. Lưu bản sao dự phòng ở nơi tách biệt với máy chủ và bảo vệ theo thời hạn giữ dữ liệu. File dump chứa lịch sử giao dịch, mã hoá dữ liệu giao hàng và bản băm phiên checkout.

`./scripts/restore.sh` chỉ khôi phục vào database mới. Kiểm tra số dòng và trạng thái đơn, dùng khoá mã hoá cũ, dừng bot trước khi chuyển `DATABASE_URL` sang database đã xác minh. Nếu phục hồi từ backup cũ, đối chiếu giao dịch mới và các đơn Canboso trước khi chạy worker. Redis lưu hàng đợi có thể được tái tạo từ PostgreSQL.

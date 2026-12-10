# Xử lý sự cố

| Hiện tượng | Kiểm tra |
|---|---|
| App chưa healthy | `docker compose ps --all` rồi `docker compose logs --tail=100 app migrate`. Xác minh Telegram token, URL database, Redis và migration. |
| Telegram báo conflict | Dừng tiến trình khác đang long poll cùng token. Mỗi token vận hành một bot. |
| Canboso trả 401/403 | Kiểm tra buyer key và quyền ví. Client tạm ngừng gọi khi auth lỗi. |
| Canboso trả 429 | Đợi hết Retry-After. Kiểm tra dịch vụ khác cùng IP hoặc buyer key nếu lặp lại. |
| Đơn đứng ở WAITING_SUPPLIER_FUNDS | Xem thông báo và số dư trong `/admin`; nạp đúng ví Canboso đang gắn buyer key. Worker tự kiểm tra lại. |
| Đơn WAITING_STOCK | Dùng `/order UUID` để xem lý do. Đơn đầu của FIFO tiếp tục chờ tồn kho. |
| Đơn PROCESSING có lỗi kết nối | Worker lưu và dùng lại cùng Idempotency-Key. Đối chiếu Canboso trước khi xác nhận thất bại. |
| Đơn WAITING_FULFILLMENT | Kiểm tra Canboso đã hoàn tất slot/upgrade hoặc Telegram chat đã /start và chưa chặn bot. |
| SePay trả 401 | Xác nhận cấu hình webhook API Key và header `Authorization: Apikey …`. |
| Khách đã chuyển khoản nhưng chưa ghi nhận | Kiểm tra lịch sử gửi webhook ở SePay và `/bank`. So khớp tài khoản, số tiền, mã intent và thời hạn. Có thể dùng chức năng gửi lại theo tài liệu SePay. |
| Không tạo được checkout | Kiểm tra `SEPAY_ENABLED`, HTTPS, mã truy cập còn hạn và Telegram ID đã /start. |
| Restore bị lỗi | Dùng file custom-format, kiểm tra `pg_restore --list`, chọn database mới và kiểm tra log PostgreSQL. |

[SePay Webhooks](https://docs.sepay.vn/tich-hop-webhooks.html)

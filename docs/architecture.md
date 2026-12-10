# Kiến trúc BotTele

- Fastify xử lý checkout, API kênh độc lập, webhook và health. grammY xử lý private chat với người dùng và admin. Mọi lệnh và callback quản trị kiểm tra ID từ update Telegram.
- PostgreSQL giữ nguồn dữ liệu chính cho đơn, ví, giao dịch, outbox và nhật ký. BullMQ đánh thức worker. Lịch định kỳ cũng quét lại đơn đã ghi DB sau mọi lần restart. Redis lưu quota API và tín hiệu tác vụ.
- Kênh độc lập xác thực dịch vụ bằng `SEPAY_CHANNEL_KEY`. Dịch vụ cấp token checkout một giờ cho đúng Telegram ID. Người dùng tự xem catalog, tạo đơn và nạp ví trên trang checkout. Token nằm trong bộ nhớ trình duyệt và bản băm lưu trong DB. Khoá khách hàng thu hồi quyền truy cập.
- Giao dịch tiền được khóa cấp dòng theo ví và đơn. Ledger append-only được bảo vệ bằng trigger. VND dùng số nguyên. Giá nguồn dùng Decimal. Cổng bán hiện được cấu hình cho nguồn VND để so sánh giá thực tế trực tiếp.
- Sản phẩm nhập mới ở trạng thái ẩn. Đồng bộ giữ nguyên tên/mô tả chỉnh tay và cấu hình giá địa phương. Có ba chế độ FIXED, MARKUP và PERCENT (điểm cơ bản). Lợi nhuận của đơn được bảo vệ bằng giá bán chốt lúc đặt và lần đọc giá nhập trước khi mua. API mua của Canboso không công bố tham số chặn giá tối đa, nên giá có thể thay đổi giữa lúc đọc giá và lúc mua. Sau khi mua, giá vốn ghi theo kết quả Canboso.
- Worker chọn đơn FIFO theo thời điểm ghi nhận đã trả tiền. Đơn đầu thiếu tồn hoặc thiếu tiền có thể giữ các đơn còn lại trong hàng. Tác vụ theo dõi đơn slot đã được Canboso nhận chạy độc lập. BullMQ giới hạn concurrency toàn hàng đợi ở 1 và PostgreSQL có advisory lock theo phiên. API quota dùng cửa sổ trượt Redis. Cùng buyer key tối đa 60 request/phút, tối đa 30 request/phút cho từng endpoint đọc và 60 request/phút cho purchase. `Retry-After` tạm dừng cả nhóm gọi. Nếu IP còn dùng chung với các hệ thống khác, quota nguồn IP 120/phút do Canboso thực thi. [Canboso Swagger](https://canboso.com/api/swagger/)
- Khoá idempotency và payload nhập được lưu trước khi gửi. Khi mất phản hồi, worker dùng lại đúng khoá và payload. Khi không xác minh được sau retry, đơn chuyển MANUAL_REVIEW và worker dừng mua mới cho nguồn đó cho đến khi admin đối soát. Lịch sử Canboso không chứa thông tin đăng nhập của account.
- Dữ liệu nhập và giao hàng mã hoá AES-256-GCM có dữ liệu liên kết theo đơn. Với sản phẩm tài khoản, worker gửi tệp có bảo vệ nội dung vào chat riêng của chủ đơn và chỉ đánh dấu hoàn thành khi Telegram xác nhận gửi thành công. Telegram có thể nhận lại tệp nếu tiến trình bị ngắt giữa lúc gửi xong và ghi DB.
- Với Business Slot, checkout hiển thị thời hạn 1 tháng nếu được Canboso cho phép. Swagger công bố các thời hạn nhưng chưa công bố bảng giá riêng cho từng thời hạn.

## API kênh độc lập

API dùng JSON. Gửi `Authorization: Bearer <SEPAY_CHANNEL_KEY>` từ backend tin cậy. Dịch vụ gọi API phải xác minh Telegram ID thuộc về chính khách đang đăng nhập. Phiên checkout một giờ cũng gọi các endpoint của khách và chỉ thao tác trên ID của mình. Số tiền gửi trong request là số nguyên VND. Số tiền trong response là chuỗi thập phân.

| Endpoint | Nội dung |
|---|---|
| `POST /channel/access` | `{ "userId": "12345678" }` trả token truy cập một giờ và URL checkout |
| `GET /channel/catalog` | Sản phẩm được mở bán, số lượng, giá và purchase requirements |
| `GET /channel/me` | ID và số dư của phiên checkout |
| `POST /channel/topups` | `{ "userId": "12345678", "amount": 100000, "requestId": "<uuid>" }` |
| `POST /channel/orders` | Header `Idempotency-Key: <uuid>`; body gồm `userId`, `productId`, `quantity`, `payment` là `TRANSFER` hoặc `WALLET`, và `email`, `accounts`, `months` khi sản phẩm yêu cầu |
| `GET /channel/payments/:id?userId=12345678` | Trạng thái intent và các giao dịch đối soát liên quan |

Giữ nguyên UUID nếu phải gửi lại request do lỗi kết nối. Kênh trả QR từ VietQR, số tài khoản, nội dung chuyển khoản và hết hạn. SePay webhook là nguồn xác nhận thanh toán.

## Đối soát

Mỗi webhook xác thực bằng API key, kiểm tra loại tiền vào, tài khoản thụ hưởng, mã intent, thời gian, trạng thái và số tiền. Giao dịch hợp lệ có số tiền khớp sẽ nạp ví hoặc xếp đơn đúng một lần. Giao dịch thiếu, thừa, đến muộn hoặc không nhận diện được vẫn xuất hiện ở `/bank`. Bot giữ từng giao dịch kiểm tra riêng. Nhân viên đối soát số tiền theo sao kê trước khi điều chỉnh ví có lý do hoặc hoàn qua ngân hàng. Hoàn đơn ví được ghi bằng một bút toán. Hoàn đơn chuyển khoản ghi nhận khi admin đã thực hiện chuyển hoàn. Phí SePay không được gửi trong payload webhook.

Admin kiểm tra trạng thái và log bằng `/order UUID`. Chỉ xác nhận `/resolve UUID rejected Lý do` sau khi đã đối chiếu rằng Canboso không thu tiền và chưa giao. `/resolve UUID retry Lý do` gửi lại cùng request nếu đơn đã có khóa mua. Đơn đã được Canboso giao nhưng chưa có dữ liệu cần đối chiếu trực tiếp trên hệ thống nguồn.

# Tối ưu chữ và khẩu hình trong Robot App

## Phạm vi

Bản cập nhật chỉ sửa Robot App tại `D:\Robot app`, sử dụng các API hiện có. Không yêu cầu sửa Raspberry Pi, backend, mở cổng mạng hay thêm cấu hình kết nối. Phần mã Pi được thêm ở lượt trước đã được hoàn tác; các thay đổi có sẵn của người dùng được giữ nguyên.

## Các cải tiến

- Bỏ fade/reveal 160 ms: nội dung mới hiện trực tiếp trong lần cập nhật giao diện nhận được dữ liệu.
- Làm mới chi tiết lệnh đang biết song song với danh sách phiên để có thể hiển thị câu trả lời trước khi hoàn tất chuỗi API interaction/list/detail.
- Đọc dữ liệu giọng nói và lời thoại nhiệm vụ INTERACT song song; nguồn có nội dung trước có thể cập nhật trước.
- Không lưu cứng cache khi playback chưa hoàn tất, kể cả khi trạng thái lệnh và processedAt không thay đổi.
- Giữ nội dung đang hiển thị khi lỗi tạm thời; chặn dữ liệu cũ của cùng lượt làm mất câu trả lời hoặc mở lại miệng đã đóng.
- Giữ biểu cảm tự nhiên từ bản Antigravity; sử dụng cờ hoàn tất phát âm thanh do API cung cấp để dừng khẩu hình. Khi chưa có cờ, dùng thời lượng ước tính có giới hạn.
- Dùng một timer tại thời điểm hết khoảng nói, tránh render lại toàn bộ hub theo nhịp 100/500 ms.
- Giữ ưu tiên màn hình xác thực và bản đồ dẫn đường như hiện tại.

## Nhịp cập nhật

Nhịp mục tiêu tính từ lúc bắt đầu lượt trước: 250 ms khi có hội thoại/INTERACT, 700 ms khi chờ, 1.500 ms khi xem bản đồ tự do. Mỗi lượt có timeout 2,5 giây; không chủ động chồng lượt và có backoff khi lỗi. Thời gian mạng và phản hồi server vẫn có thể khiến nhịp thực tế dài hơn mục tiêu.

## Giới hạn

App hiển thị sớm nhất khi API đã cung cấp nội dung. Nếu nội dung chỉ xuất hiện trên server sau khi loa nói xong, chỉnh riêng app không thể lấy trước nội dung đó. Bản này không cam kết đồng bộ tuyệt đối hoặc độ trễ 0 ms, không bổ sung kênh WebSocket riêng hay phụ thuộc bản vá Pi.

## Áp dụng

Cập nhật Robot App theo quy trình đang dùng; với Expo đang chạy có thể tải lại app để nhận source mới. Không phải đổi IP, token hay cấu hình Pi. Theo yêu cầu người dùng, không chạy kiểm thử thêm hoặc thao tác phiên robot đang kết nối sau khi thu hẹp phạm vi.

## Chặn nhấp nháy lời thoại sau khi xem video

Mỗi lượt đọc ưu tiên nguồn INTERACT nếu đang ở bước giao tiếp. Kết quả hội thoại rỗng không xóa caption khi lời thoại nhiệm vụ còn đang tải. Chỉ có một luồng mạng được quyền cập nhật caption; đã bỏ luồng đọc phụ chạy ké theo snapshot.

Khi API xác nhận rỗng, giữ câu hiện tại trong khoảng 1,2 giây để tránh nhấp nháy do một lượt thiếu dữ liệu. Câu kết thúc được giữ 5,5 giây tính từ lần đầu nhận trạng thái COMPLETED; phản hồi trùng không kéo dài thời gian này. Lượt lời thoại đã kết thúc hoặc bị thay thế không được phát lại chỉ vì cache cũ quay về. Lỗi đọc API được phân biệt với kết quả không có hội thoại.

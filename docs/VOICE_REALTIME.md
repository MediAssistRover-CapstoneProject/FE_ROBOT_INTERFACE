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

Tablet kiểm tra mỗi 250 ms khi có hội thoại hoặc bước INTERACT, mỗi 400 ms khi chờ và mỗi 1.500 ms khi xem bản đồ tự do. Mỗi lượt có thời hạn 2,5 giây. Khi đã biết phiên của robot, tablet dùng thời điểm bắt đầu phiên để thu hẹp truy vấn lịch sử. Trong lúc truy vấn đó còn chờ, tablet tiếp tục kiểm tra lệnh mới của chính phiên đã biết, cách 250 ms sau lần đọc thành công trước. Khi xác định được phiên hiện tại, tablet kết thúc các yêu cầu thừa. Thời gian phản hồi qua mạng cộng thêm vào thời gian chờ này.

## Giới hạn

Trong luồng hội thoại thông thường, Pi nhận `speech_text` từ AI Voice, chọn lời cuối cùng, phát loa rồi mới ghi `answer_text` với `speech_playback_completed: true` lên BE. Tablet đọc nội dung được phép xem qua `GET /api/v1/voice/commands/{id}`. Vì vậy, chữ của các lượt này có thể hiện sau khi loa nói xong. Để căn chữ theo âm thanh đầu tiên, tablet cần nhận được sự kiện mang lời cuối cùng tại thời điểm Pi bắt đầu phát. [Luồng phát và ghi lịch sử trên Pi](https://github.com/MediAssistRover-CapstoneProject/RASPPI_MAR/blob/69967e5353e6bd8ce72bc2e8af637eca2620e3f7/PI_MAR/pi/mediassist/voice_chat.py#L838-L855)

## Áp dụng

Cập nhật Robot App theo quy trình đang dùng. Với Expo đang chạy từ thư mục này, tải lại app để nhận mã mới. Chạy `npm run check` để kiểm tra TypeScript và các tình huống phản hồi chậm trong bộ kiểm thử.

## Chặn nhấp nháy lời thoại sau khi xem video

Mỗi lượt đọc ưu tiên nguồn INTERACT nếu đang ở bước giao tiếp. Kết quả hội thoại rỗng không xóa caption khi lời thoại nhiệm vụ còn đang tải. Chỉ có một luồng mạng được quyền cập nhật caption; đã bỏ luồng đọc phụ chạy ké theo snapshot.

Khi API xác nhận rỗng, giữ câu hiện tại trong khoảng 1,2 giây để tránh nhấp nháy do một lượt thiếu dữ liệu. Câu kết thúc được giữ 5,5 giây tính từ lần đầu nhận trạng thái COMPLETED; phản hồi trùng không kéo dài thời gian này. Lượt lời thoại đã kết thúc hoặc bị thay thế không được phát lại chỉ vì cache cũ quay về. Lỗi đọc API được phân biệt với kết quả không có hội thoại.

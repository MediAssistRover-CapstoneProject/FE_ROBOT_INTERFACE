# Phản hồi từng lần quét QR và khuôn mặt trên robot

Đề nghị BE phát kết quả từng lần xác thực bị từ chối cho màn hình robot. Pi hiện gọi API xác thực, còn màn hình đọc job bằng tài khoản vận hành đã ghép. FE đã hỗ trợ hợp đồng dưới đây cho khung camera giao hàng.

## Dữ liệu cần trả

1. Trên `GET /api/v1/jobs/{jobId}/stream`, phát một sự kiện SSE tên `auth-attempt-rejected` ngay khi có kết quả từ chối, kể cả khi lý do giống lần trước. Trường `data` chứa một đối tượng JSON như bên dưới.
2. Trên `GET /api/v1/jobs/{jobId}`, trả cùng đối tượng ở `steps[].lastRejectedAuthAttempt` của bước `AUTHENTICATE` đang chạy. FE dùng bản này khi vừa mở màn hình hoặc kết nối lại. Giá trị ban đầu là `null`. Xóa phản hồi cũ khi đổi phiên hoặc kết thúc bước.

```json
{
  "jobId": "11111111-1111-4111-8111-111111111111",
  "jobStepId": "22222222-2222-4222-8222-222222222222",
  "sessionId": "33333333-3333-4333-8333-333333333333",
  "method": "FACE_VERIFICATION",
  "attemptNo": 3,
  "reason": "NO_MATCH"
}
```

| Trường | Quy ước |
| --- | --- |
| `jobId`, `jobStepId` | Job giao hàng và bước xác thực đã thực sự nhận lượt quét. |
| `method`, `sessionId` | Với `FACE_VERIFICATION`, dùng `sessionId` của `GET /api/v1/pi/jobs/{jobId}/face-auth`. Với `QR_CODE`, dùng `challengeId` của `GET /api/v1/pi/jobs/{jobId}/qr-challenge` làm giá trị `sessionId`. |
| `attemptNo` | Số nguyên dương tăng theo từng lượt quét trong phiên. Khi gửi lại cùng sự kiện, giữ nguyên số này. |
| `reason` | Mã nguyên nhân. Chỉ gửi mã mà bộ xác thực thực sự xác định được. |

## Mã lý do

| Tình huống | Giá trị của `reason` |
| --- | --- |
| QR bị từ chối, chưa xác định nguyên nhân cụ thể | `STAFF_QR_NOT_ACCEPTED` |
| QR hết hạn, thuộc đơn khác, thuộc nhân viên khác hoặc đã dùng | `QR_EXPIRED`, `QR_WRONG_JOB`, `QR_WRONG_STAFF`, `QR_ALREADY_USED` theo thứ tự |
| Pi đọc được QR ngoài định dạng Staff | `QR_UNSUPPORTED_FORMAT`. Pi hiện lọc loại mã này trước khi gửi lên BE. Muốn hiện thông báo riêng thì Pi cần báo lần phát hiện đó. |
| Không thấy mặt, mặt không khớp, nhiều mặt hoặc ảnh mờ | `NO_FACE`, `NO_MATCH`, `MULTIPLE_FACES`, `LOW_QUALITY` theo thứ tự |
| Dịch vụ nhận diện bận hoặc tạm gián đoạn | `FACE_AI_BUSY`, `FACE_AI_UNAVAILABLE` |

## Vòng đời

- Ghi nhận lần từ chối từ kết quả của `POST /api/v1/pi/jobs/{jobId}/face-auth/verify` hoặc `POST /api/v1/pi/jobs/{jobId}/staff-phone-qr/verify`. Với QR, bảo đảm việc trả lỗi cho Pi vẫn lưu được phản hồi và phát được sự kiện sau khi lưu thành công.
- Lượt bị từ chối cho phép người dùng thử lại trong thời hạn ban đầu. Giữ bước đang chạy và ngăn hàng khóa. Khi hết thời hạn, dùng luồng timeout hiện có.
- Khi thành công, dùng kết quả xác thực và chuyển bước hiện có của BE. Giới hạn người đọc theo quyền xem job. Phản hồi chỉ cần các trường trên, không gửi ảnh khuôn mặt, dữ liệu sinh trắc hay nội dung QR.
- Có thể kiểm tra tích hợp bằng hai lần sai liên tiếp cùng lý do, sau đó một lần đúng. Số lần quét trên màn hình phải đổi hai lần, đồng hồ giữ hạn chót ban đầu và dấu tích chỉ xuất hiện khi bước xác thực đã được BE xác nhận.

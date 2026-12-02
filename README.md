# MediAssist Rover - Robot Touchscreen Interface (`FE_ROBOT_INTERFACE`)

> **Tài liệu nhanh cho người mới pull code & tích hợp AI:** Đọc từ **Mục 1** (cấu hình `.env` để chạy được ngay trên Expo Go) đến **Mục 2** (các điểm móc nối & ràng buộc khi đưa AI thêm vào).
>
> **Delivery cập nhật:** Tablet hiển thị QR/Camera LiveKit và trạng thái giao nhận trực tiếp theo Backend; chi tiết bridge xem thêm tại [docs/DELIVERY_INTEGRATION.md](docs/DELIVERY_INTEGRATION.md).

> **Giao diện Màn hình Cảm ứng (Touchscreen HMI)** gắn trên Robot Y tế Phục vụ Bệnh viện Thông minh **MediAssist Rover (MAR)**.
>
> **Phiên bản:** Expo SDK `^58.0.0` · React Native `0.88.0` · React `19.3.0` · TypeScript `~6.0.3` · Vitest `^3.2.4` · Backend HTTPS mặc định `https://mediassistrover.duckdns.org`.

### Tài liệu liên quan
- [Tối ưu chữ và khẩu hình trong Robot App](docs/VOICE_REALTIME.md)
- [Hướng dẫn cấu hình `.env` & chạy Expo Go trên Laptop / Điện thoại](docs/HUONG_DAN_CHAY_TREN_LAPTOP_VA_EXPO_GO.md)
- [Hướng dẫn Delivery & Delivery Bridge](docs/DELIVERY_INTEGRATION.md)
- [Tài liệu luồng nghiệp vụ & kiến trúc API](LUONG_NGHIEP_VU_ROBOT_INTERFACE.md) · [docs/LUONG_NGHIEP_VU_VA_KIEN_TRUC_API.md](docs/LUONG_NGHIEP_VU_VA_KIEN_TRUC_API.md)
- [Handoff SOS một chạm](docs/SOS_ONE_TAP_HANDOFF.md)

---

## 1. HƯỚNG DẪN PULL CODE & CHẠY THÀNH CÔNG (BẮT BUỘC CHO MÁY MỚI)

### Bước 1: Pull code đúng nhánh & cài dependencies
- Khuyến nghị **Node.js 20 LTS hoặc 22 LTS**.
- Cài **Expo Go tương thích Expo SDK 58** trên tablet / điện thoại ([package.json](package.json)).

```powershell
git pull origin main
npm install
npm run check
```

> `npm run check` chạy `tsc --noEmit` và `vitest run` (hiện gồm **13 file test / 169 tests**).

### Bước 2: Tạo file `.env` ở thư mục gốc (không có sẵn trên GitHub)
File `.env` nằm trong [.gitignore](.gitignore) nên **không được push lên GitHub**. Nếu thiếu `.env`:
- `src/services/api/config.ts` tự fallback về `DEFAULT_ROBOT_CODE = 'ROBOT_MAR_01'`, secret cũ và `DEFAULT_ROBOT_ID = ''` → gọi BE DuckDNS sẽ báo lỗi `HTTP 401`.
- `src/config/env.ts` tự đặt `useMock = true` và trỏ `http://localhost:8080`.

Copy [.env.example](.env.example) thành `.env` ngang hàng với `package.json`, sau đó điền **đúng `EXPO_PUBLIC_ROBOT_SECRET` của robot `mar-v1`** (xin riêng từ người quản lý BE/nhóm, **tuyệt đối không commit lên Git**):

```dotenv
EXPO_PUBLIC_USE_MOCK=false
EXPO_PUBLIC_ROBOT_API_URL=https://mediassistrover.duckdns.org
EXPO_PUBLIC_ROBOT_CODE=mar-v1
EXPO_PUBLIC_ROBOT_ID=0e3f1083-2546-4f45-8004-5eda5cb75a6f
EXPO_PUBLIC_ROBOT_SECRET=<DIEN_DEVICE_SECRET_THAT_CUA_MAR_V1>
EXPO_PUBLIC_DEVICE_TOKEN=
```

> Để trống `EXPO_PUBLIC_DEVICE_TOKEN=` để `ApiClient` (`src/services/api/client.ts`) tự xin và tự làm mới Device JWT qua `POST /api/v1/pi/auth/token`.

### Bước 3: Chạy Expo Go với `--clear`
**Bắt buộc** tắt Metro (`Ctrl + C`) và chạy lại kèm `--clear` mỗi khi vừa tạo hoặc sửa `.env`:

```powershell
# Cùng mạng Wi-Fi LAN (laptop & tablet/điện thoại thấy được nhau)
npx expo start --go --lan --clear

# Hoặc dùng tunnel nếu khác Wi-Fi / Wi-Fi trường-quán cafe chặn LAN
npx expo start --go --tunnel --clear
```

*(Chỉ cần tạo thêm `.env.delivery-bridge` từ `.env.delivery-bridge.example` nếu bạn tự chạy `npm run delivery:bridge` để test màn hình Vận chuyển cũ `QrDeliveryMissionScreen`. Luồng chính trên `PatientHubScreen` không cần file này.)*

---

## 2. CHECKLIST ĐƯA AI THÊM VÀO `FE_ROBOT_INTERFACE`

### 2.1. Các điểm AI / Voice / Camera đã chuẩn bị sẵn trong code

| Mảng chức năng | Thành phần đang có trong repo | Cơ chế hoạt động hiện tại |
| :--- | :--- | :--- |
| **Biểu cảm Khuôn mặt Robot & Voice UI** | `src/features/patient/PatientHubScreen.tsx`<br>`src/features/patient/components/RobotFaceView.tsx`<br>`src/features/patient/robotDisplayMode.ts`<br>`src/services/api/robotMapService.ts` (`loadActiveVoiceInteraction`) | `PatientHubScreen` poll Backend 4 giây/lần qua `GET /api/v1/voice/interactions?robotId=...&status=ACTIVE` và `/voice/commands` để đọc `lastUserText`, `lastAnswerText`, `lastIntentCode`. Hàm `resolveRobotFaceExpression()` tự đổi trạng thái `idle` / `listening` / `speaking` / `happy`. |
| **Gửi câu hỏi / lệnh thoại lên BE** | `src/services/api/robotApiService.ts` (`sendVoiceCommand`) | Gọi `POST /api/v1/pi/voice/commands` bằng Device JWT (`PiEnvelope` `VOICE_COMMAND`). |
| **Màn hình chat trợ lý cũ** | `src/features/assistant/AssistantScreen.tsx`<br>`src/services/robot/api.ts` | Có gửi `sendVoiceCommand`, nhưng phần trả lời chat vẫn gọi placeholder `/assistant/messages` đọc từ `src/config/env.ts` (khác với `src/services/api/config.ts`) và hiện chưa gắn nút mở từ `HomeScreen` (`PatientHubScreen`). **Khi gắn AI mới, hãy đi qua `robotApiService` / `robotMapService`.** |
| **Lời thoại chỉ đường (`speechText`)** | `src/services/api/robotMapService.ts`<br>`src/features/patient/PatientHubScreen.tsx` | Đã parse `guidance.interaction.params.data.text` thành `speechText` và hiển thị badge chữ trên màn hình, **chưa phát TTS thành tiếng** trên tablet (mới cài `expo-audio` dùng cho âm thanh "ting" ở `src/utils/playSuccessTing.ts`, chưa cài `expo-speech`). |
| **Camera LiveKit & AI Face Auth** | `src/components/RobotAuthCameraView.tsx`<br>`src/features/logistics/FaceVerificationScreen.tsx`<br>`src/components/QrStaffCameraOverlay.tsx`<br>`src/features/logistics/deliveryCameraMediaService.ts`<br>`src/features/logistics/liveKitCameraHtml.ts` | Stream camera robot qua `<WebView>` nhúng LiveKit SDK (`livekit-client.umd.min.js`) để chạy được ngay trên Expo Go; nhận kết quả/lý do AI từ Backend qua `POST /api/v1/pi/jobs/{jobId}/face-auth/verify` (`MATCH`, `NO_FACE`, `MULTIPLE_FACES`, `FACE_AI_UNAVAILABLE`, ...). |

### 2.2. Những lưu ý bắt buộc để không làm lỗi app khi tích hợp AI

1. **Giữ tương thích Expo Go (tránh cài thư viện native nặng trực tiếp trên tablet):**
   - App đang chạy bằng **Expo Go (`^58.0.0`)** không build native Android/iOS riêng.
   - Không cài các thư viện đòi native module chưa có trong Expo Go (ví dụ `@livekit/react-native`, `react-native-webrtc`, `@react-native-voice/voice`, ONNX/TFLite native) nếu vẫn chạy bằng Expo Go — app sẽ crash ngay.
   - Mô hình khuyến nghị: **Chạy STT / LLM / TTS / Face AI trên Raspberry Pi hoặc Backend**; tablet giao tiếp qua REST / SSE / WebView, hoặc dùng HTTP/WebSocket + `expo-audio` / `expo-speech`.

2. **Bổ sung quyền Microphone vào `app.json` nếu thu âm bằng tablet:**
   - [app.json](app.json) hiện **chỉ khai báo quyền Camera** (`android.permission.CAMERA` và `NSCameraUsageDescription`), **chưa khai báo quyền Microphone**.
   - Nếu AI thu giọng nói trực tiếp từ micro của tablet (thay vì micro trên Pi), cần thêm `android.permission.RECORD_AUDIO`, `NSMicrophoneUsageDescription` và cấu hình `microphonePermission` cho plugin `expo-audio` trong [app.json](app.json), đồng thời xin quyền ghi âm trước khi thu.

3. **Tuyệt đối không đưa API Key AI vào `EXPO_PUBLIC_*`:**
   - Mọi biến `EXPO_PUBLIC_*` trong `.env` đều được Expo nhúng công khai vào JS bundle. Không đặt key OpenAI, Gemini, ElevenLabs... ở phía tablet; hãy để ở Backend hoặc Pi và gọi qua endpoint có xác thực của hệ thống.

4. **Tôn trọng quy tắc khóa cứng Khuôn mặt Robot ↔ Bản đồ (chống nhấp nháy):**
   - Logic hiển thị tập trung tại `src/features/patient/robotDisplayMode.ts` và `src/features/patient/PatientHubScreen.tsx`:
     - **Đang giao tiếp** (`activeVoice !== null` hoặc bước `INTERACT`): `resolveRobotDisplayMode()` khóa cứng `robot_face` (và ẩn nút **Xem bản đồ**).
     - **Đang chỉ đường** (bước `MOVE` hoặc điều hướng đang `TRACKING` / `WAITING_FOR_POSE`): chỉ hiện `navigation_map`.
     - **Đã đến đích** (`ARRIVED`): `PatientHubScreen` tự chốt `arrivedLegKey` và quay lại `robot_face` để tránh dao động SLAM làm nhấp nháy giữa Map và Mặt robot.
   - Nếu AI tự kích hoạt dẫn đường từ tablet, dùng `robotMapService.dispatchMoveWorkflow(...)` và đảm bảo Backend chuyển đúng step `INTERACT` ↔ `MOVE`.

5. **Nếu trỏ AI sang Backend khác `mediassistrover.duckdns.org`:**
   - Ngoài `EXPO_PUBLIC_ROBOT_API_URL` trong `.env`, kiểm tra thêm 3 hằng số đang đặt mặc định DuckDNS:
     - `REMOTE_API_BASE` (kèm viewer login) trong `src/services/api/robotMapService.ts`
     - `DEFAULT_MEDIA_API_BASE` trong `src/features/logistics/deliveryCameraMediaService.ts`
     - `DEFAULT_LIVEKIT_SDK_URL` trong `src/features/logistics/liveKitCameraHtml.ts`

---

## 3. TỔNG QUAN HỆ THỐNG & KIẾN TRÚC THƯ MỤC

**MediAssist Rover (Robot Interface)** là giao diện cảm ứng trung tâm đặt trên thân robot phục vụ bệnh viện, gồm 4 nhóm nhiệm vụ chính:
1. **Tiếp đón, Khuôn mặt Robot & Dẫn đường (`PatientHubScreen`):** Tự chuyển giữa `RobotFaceView` (giao tiếp giọng nói / chờ) và `BackendHospitalMap` (chỉ đường khi bước `MOVE`), tự quay về khuôn mặt khi đến đích (`ARRIVED`).
2. **Cấp cứu Khẩn cấp (`SosCallScreen`):** Nút SOS nổi toàn cục (`DraggableSosButton`), gửi `POST /api/v1/pi/incidents/sos`, theo dõi trạng thái tiếp nhận và phiên media/cuộc gọi SOS qua SSE + polling (`sosCallController.ts`).
3. **Xác thực Giao nhận QR & Khuôn mặt (`RobotAuthCameraView`, `QrStaffCameraOverlay`, `FaceVerificationScreen`):** Theo dõi cửa sổ `AUTHENTICATE`, stream camera từ Pi qua LiveKit WebView (`deliveryCameraMediaService.ts`, `liveKitCameraHtml.ts`), và gửi kiểm tra khuôn mặt / QR theo BE.
4. **Trợ lý & Thông tin Y tế (`AssistantScreen`, `InformationScreen`):** Hỏi đáp văn bản (`POST /api/v1/pi/voice/commands`) và tra cứu danh mục phòng/bài viết bệnh viện (`/api/v1/public/*`).

```text
FE_ROBOT_INTERFACE/
├── .env.example                        # Mẫu biến môi trường (copy thành .env trước khi chạy)
├── .env.delivery-bridge.example        # Mẫu cấu hình bridge delivery (tùy chọn)
├── app.json                            # Cấu hình Expo SDK 58, quyền Camera, landscape lock
├── package.json                        # Scripts: start, start:tunnel, check, check:delivery
├── LUONG_NGHIEP_VU_ROBOT_INTERFACE.md  # Tài liệu luồng nghiệp vụ & tuần tự API
├── docs/                               # Tài liệu hướng dẫn setup Expo Go, Delivery, SOS, API
├── tools/
│   ├── delivery-bridge.mjs             # Node bridge đọc snapshot Delivery cho tablet
│   └── delivery-bridge.check.mjs       # Test cho delivery bridge
├── src/
│   ├── app/                            # AppNavigator, navigation types, RobotSession
│   ├── config/env.ts                   # Env cũ dùng cho src/services/robot/*
│   ├── services/
│   │   ├── api/                        # HTTP Client, Device JWT, Clock skew, robotApiService, robotMapService
│   │   └── robot/                      # Adapter & mock data cũ (isDemoMode)
│   ├── components/
│   │   ├── map/                        # BackendHospitalMap, NavigationGuidanceBanner, mapPalette, slamMapAutoAlign
│   │   ├── RobotAuthCameraView.tsx     # Khung camera LiveKit WebView + JPEG fallback
│   │   ├── QrStaffCameraOverlay.tsx    # Lớp phủ quét QR người gửi/nhận
│   │   ├── DraggableSosButton.tsx      # Nút SOS nổi kéo thả
│   │   └── ...
│   └── features/
│       ├── patient/                    # PatientHubScreen, RobotFaceView, robotDisplayMode.ts
│       ├── logistics/                  # FaceVerificationScreen, faceAuthController, useDeliveryLiveCamera, liveKitCameraHtml
│       ├── emergency/                  # EmergencyScreen, SosCallScreen, sosCallController, sosPoseValidation
│       ├── navigation/                 # robotPoseStream, poseInterpolation, navigationGuidance, DestinationsScreen
│       ├── assistant/                  # AssistantScreen
│       └── information/                # InformationScreen
└── tests/                              # 13 file Vitest (169 unit tests)
```

---

## 4. DANH MỤC API CHÍNH ĐÃ TÍCH HỢP

| Nhóm nghiệp vụ | Endpoint chính | Mục đích |
| :--- | :--- | :--- |
| **Xác thực thiết bị (Pi JWT)** | `POST /api/v1/pi/auth/token` | Lấy và tự làm mới Device Bearer JWT cho `mar-v1` |
| **Snapshot & SSE Pose** | `GET /api/v1/robots/{id}/snapshot`<br>`GET /api/v1/robots/{id}/navigation-guidance`<br>SSE `robot-state` / `robot-pose` | Đồng bộ vị trí robot realtime, lộ trình Nav2, bước hiện tại (`MOVE` / `INTERACT` / `AUTHENTICATE`) |
| **Bản đồ & Danh mục công khai** | `GET /api/v1/maps`, `/endpoints`, `/zones`, `/presentation/published`<br>`GET /api/v1/public/rooms`, `/hospital-information` | Hiển thị sơ đồ bệnh viện, điểm đến và thông tin khoa phòng |
| **Giao tiếp Giọng nói** | `GET /api/v1/voice/interactions?status=ACTIVE`<br>`GET /api/v1/voice/commands`<br>`POST /api/v1/pi/voice/commands` | Đồng bộ hội thoại AI với khuôn mặt robot và gửi câu hỏi từ tablet |
| **Xác thực Giao nhận & Media** | `GET /api/v1/jobs/{jobId}`<br>`GET /api/v1/pi/jobs/{jobId}/qr-challenge`<br>`GET /api/v1/pi/jobs/{jobId}/face-auth`<br>`POST /api/v1/pi/jobs/{jobId}/face-auth/verify`<br>`POST /api/v1/media-sessions` & `/observer-token` | Mở màn xác thực QR / Khuôn mặt, stream LiveKit camera robot và kiểm tra kết quả từ BE |
| **Cấp cứu SOS** | `POST /api/v1/pi/incidents/sos`<br>`GET /api/v1/pi/incidents/{id}`<br>`GET /api/v1/pi/media-sessions/current` | Kích hoạt SOS kèm tọa độ hợp lệ, theo dõi điều dưỡng ACK và phiên media |

---

## 5. KIỂM TRA & CHẠY TEST

```powershell
# Kiểm tra TypeScript (tsc --noEmit)
npm run typecheck

# Chạy toàn bộ 13 file test (169 unit tests)
npm test

# Chạy cả typecheck + unit test
npm run check

# Kiểm tra cả phần Delivery Bridge
npm run check:delivery
```

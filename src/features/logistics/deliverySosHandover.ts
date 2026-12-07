export type DeliverySosView = {
  jobId: string;
  robotId: string;
  status: string;
  currentStepCode: string | null;
  currentStepExpiresAt: string | null;
  endpointName: string | null;
  errorCode?: string | null;
};

const instructions = new Map([
  ['PREPARE_SOS', 'Đang xác định điểm thu hồi hàng.'],
  ['ANNOUNCE_RETURN_SOS', 'Đã hết thời gian xác thực người nhận. Robot đang chuẩn bị về SOS.'],
  ['MOVE_SOS', 'Robot đang mang hàng về phòng SOS.'],
  ['ARRIVAL_SOS', 'Đang xác nhận robot đã đến và dừng tại phòng SOS.'],
  ['AUTH_SOS', 'Nhân viên trực SOS mở thông báo trên app Staff và đưa mã QR nhận hàng trước camera robot.'],
  ['UNLOCK_SOS', 'Đang mở khóa. Vui lòng chờ trước khi lấy hàng.'],
  ['PAYLOAD_SOS', 'Lấy đủ hàng trong ngăn và xác nhận trên app Staff.'],
  ['CLOSE_SOS', 'Đóng nắp ngăn hàng và xác nhận trên app Staff.'],
  ['LOCK_SOS', 'Robot đang khóa ngăn hàng.'],
  ['VERIFY_SOS', 'Kiểm tra ngăn hàng đã khóa chắc rồi xác nhận trên app Staff.'],
]);

export function isDeliverySosStep(code?: string | null) {
  return instructions.has(code ?? '');
}

export function deliverySosInstruction(view: DeliverySosView | null, step: string | null): string | null {
  switch (view?.status) {
    case 'NOT_STARTED': return null;
    case 'RECOVERED_AT_SOS': return 'Đã thu hồi tại SOS. Nhân viên đã nhận hàng và kiểm tra khóa.';
    case 'RECOVERY_REQUIRED': return 'Cần quản trị viên kiểm tra robot và ngăn hàng.';
    case 'WAITING_FOR_LOCALIZATION': return 'Robot đang dừng để xác định lại vị trí.';
    case 'CANCELLED': return 'Lượt thu hồi đã hủy.';
    case 'RETURNING_TO_SOS': return 'Robot đang mang hàng về điểm SOS.';
    case 'AWAITING_SOS_HANDOVER':
      return instructions.get(view.currentStepCode ?? '') ?? 'Robot đang chờ bàn giao tại phòng SOS.';
    default: return instructions.get(step ?? '') ?? null;
  }
}

export function qrRejectionText(reason?: string | null): string | null {
  if (!reason) return null;
  switch (reason.trim().toUpperCase()) {
    case 'STAFF_QR_NOT_ACCEPTED':
    case 'QR PROOF IS INVALID':
    case 'QR PROOF CLAIMS DO NOT MATCH THE CHALLENGE':
      return 'Mã QR không hợp lệ. Vui lòng đưa đúng mã của đơn trước camera.';
    case 'QR_WRONG_JOB':
    case 'QR PROOF IS OUTSIDE THIS JOB':
    case 'QR SCAN IS OUTSIDE THE ACTIVE AUTHENTICATE STEP':
      return 'Mã QR thuộc đơn hoặc bước xác thực khác.';
    case 'QR_WRONG_STAFF':
    case 'QR CHALLENGE BELONGS TO ANOTHER STAFF ACCOUNT':
      return 'Mã QR thuộc tài khoản nhân viên khác.';
    case 'QR_ALREADY_USED':
    case 'QR PROOF HAS ALREADY BEEN USED':
    case 'QR PROOF HAS ALREADY BEEN USED BY ANOTHER ACCOUNT':
      return 'Mã QR này đã được sử dụng.';
    case 'QR CHALLENGE IS NO LONGER ACTIVE': return 'Phiên quét QR đã kết thúc.';
    case 'QR_EXPIRED':
    case 'QR PROOF HAS EXPIRED':
    case 'STAFF PHONE QR EXPIRED':
    case 'QR AUTHENTICATION WINDOW HAS EXPIRED':
      return 'Mã QR đã hết hạn. Vui lòng kiểm tra bước hiện tại trên app Staff.';
    case 'QR_UNSUPPORTED_FORMAT': return 'Đây chưa phải mã của app Staff. Hãy mở mã QR của đơn đang giao.';
    case 'QR_CAMERA_ROBOT_NOT_READY': return 'Camera quét QR của robot chưa sẵn sàng.';
    default: return null;
  }
}

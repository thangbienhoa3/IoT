import type {
  FaceCommandType,
  FaceEnrollMode,
  FaceHealth,
  FacePoseTag,
  FacePresence,
} from "../src/mqtt-protocol.js";
import type { FaceTemplate } from "./face-templates.js";
import type { TipItem, Tone } from "./ui.js";

export const storeMetricGlossary: readonly TipItem[] = [
  {
    term: "Trạng thái kho",
    description:
      'Tình trạng xác thực toàn vẹn dữ liệu sinh trắc học (HMAC-SHA256) trên phân vùng flash face_store của ESP32-S3. Chỉ khi "Bình thường" kit mới cho phép nhận diện.',
  },
  {
    term: "Số mẫu",
    description:
      "Số mẫu khuôn mặt lưu cục bộ trên kit (tối đa 32 mẫu, mỗi người tối đa 5 mẫu). Chỉ lưu vector đặc trưng trên bo, không gửi ảnh mặt lên máy chủ.",
  },
  {
    term: "Chu kỳ kho (epoch)",
    description:
      "Tự động tăng thêm 1 sau mỗi lần xóa trắng toàn bộ kho để tránh nhầm mã mẫu mới với mẫu đã xóa trước đó.",
  },
  {
    term: "Phiên bản dữ liệu (generation)",
    description:
      "Tăng dần sau mỗi lần thêm hoặc xóa mẫu trong cùng chu kỳ kho. Dùng để chặn thao tác lỗi thời (STALE_STATE) và phát hiện lùi kho.",
  },
  {
    term: "Camera",
    description:
      "Trạng thái cảm biến OV3660 trên kit. Camera tự tạm tắt trong lúc cập nhật OTA để nhường RAM và tự bật lại nếu OTA hủy.",
  },
  {
    term: "Sự kiện chờ gửi (outbox)",
    description:
      "Số sự kiện nhận diện hoặc kết quả lệnh đang lưu bền trên flash KFEO chờ máy chủ ghi DB và xác nhận.",
  },
  {
    term: "Sự kiện bị bỏ (outbox)",
    description:
      "Số sự kiện nhận diện bị bỏ do hàng đợi đầy, quá hạn 24 giờ hoặc vượt giới hạn ghi offline trong ngày. Kết quả lệnh đăng ký/xóa có 4 ô riêng nên không bị đẩy mất.",
  },
];

export const faceTips = {
  sync: {
    label: "Đối soát kho (face.sync)",
    text: 'Khi mất kết nối lúc kit đang ghi flash, lệnh chuyển sang "Chưa xác nhận" và khóa gửi lại mù. Bấm "Đối soát kho" để đọc lại danh sách metadata thực tế từ kit và mở khóa.',
  },
  rollback: {
    label: "Cảnh báo lùi kho (STORE_ROLLBACK_DETECTED)",
    text: "Hệ thống phát hiện chu kỳ (epoch) hoặc phiên bản dữ liệu mà kit báo về thấp hơn mốc máy chủ đã ghi nhận trước đó (nghi ngờ khôi phục ảnh flash cũ).",
  },
  recovery: {
    label: "Xóa phục hồi (allow_recovery)",
    text: "Chế độ chỉ dùng khi kho mẫu gặp lỗi hoặc cần chuyển đổi cưỡng bức từ định dạng cũ sang bản bảo mật mới.",
  },
} as const;

export type StoreStamp = { epoch: number; generation: number };
export type FaceFlags = { rollback_detected: boolean; sync_required: boolean };

export type FaceCommand = {
  id: string;
  command_type: FaceCommandType;
  user_id: string | null;
  status:
    | "pending"
    | "sent"
    | "capturing"
    | "completed"
    | "failed"
    | "unconfirmed"
    | "timed_out";
  error_code: string | null;
  enroll_mode?: FaceEnrollMode | null;
  result_template_id: number | null;
  result_template_count?: number | null;
  result_removed: number | null;
  issued_at: string;
  finished_at: string | null;
};

export type KitUser = {
  user_id: string;
  display_name: string;
  status: string;
  template_count: number;
};

export const poseLabels: Record<FacePoseTag, string> = {
  front: "Thẳng",
  left: "Trái",
  right: "Phải",
  up: "Ngẩng",
  down: "Cúi",
};
// Giới hạn thời gian chờ theo chế độ, khớp firmware và backend.
export const enrollTimeouts: Record<FaceEnrollMode, { initial: string; max: number }> =
  {
    multi_5: { initial: "60", max: 90 },
    single: { initial: "30", max: 60 },
  };

export type FaceEvent = {
  event_id: string;
  store_epoch: number;
  event_type: "face.recognized" | "face.unknown" | "face.ambiguous";
  user_id: string | null;
  display_name: string | null;
  template_id: number | null;
  score: number | null;
  margin: number | null;
  occurred_at: string | null;
  received_at: string;
};

export type FaceStatus = FaceFlags & {
  capability: { supported: boolean; online: boolean; boot_id: string | null };
  presence_face: FacePresence | null;
  state: { last_known_epoch: number; last_known_generation: number } | null;
  templates: FaceTemplate[];
  commands: FaceCommand[];
};

export const healthLabels: Record<FaceHealth, string> = {
  healthy: "Bình thường",
  recovered_untrusted: "Đã phục hồi, chưa xác minh",
  commit_unknown: "Chưa xác nhận lần ghi",
  wipe_pending: "Đang chờ hoàn tất xóa kho",
  model_mismatch: "Mẫu không khớp mô hình nhận diện",
  corrupt: "Kho bị hỏng",
  io_error: "Lỗi đọc hoặc ghi kho",
  legacy_migration_required: "Cần chuyển đổi kho B4",
  key_missing: "Thiếu khóa xác thực kho",
};

export const commandLabels: Record<FaceCommandType, string> = {
  "face.enroll": "Đăng ký khuôn mặt",
  "face.delete_template": "Xóa mẫu",
  "face.delete_user": "Xóa toàn bộ mẫu của người dùng",
  "face.wipe": "Xóa trắng kho",
  "face.sync": "Đối soát kho",
};

export const statusLabels: Record<FaceCommand["status"], string> = {
  pending: "Đang xếp hàng",
  sent: "Đã gửi tới kit",
  capturing: "Đang chụp trên kit",
  completed: "Hoàn tất",
  failed: "Thất bại",
  unconfirmed: "Chưa xác nhận",
  timed_out: "Quá hạn",
};

export const errorLabels = new Map(
  Object.entries({
    OTA_BUSY: "Kit đang cập nhật firmware.",
    OTA_PENDING_VERIFY: "Kit đang xác minh firmware mới.",
    FACE_BUSY: "Kit đang xử lý một lệnh Face AI khác.",
    STATE_CONFLICT: "Kho đã thay đổi. Hãy kiểm tra lại dữ liệu hiện tại.",
    STORE_UNHEALTHY: "Kho đang gặp lỗi và không thể thực hiện lệnh.",
    CAMERA_ERROR: "Kit không mở được camera hoặc không đọc được khung hình.",
    invalid_command: "Lệnh không hợp lệ.",
    wrong_boot_id: "Kit đã đổi phiên khởi động.",
    clock_unsynced: "Kit chưa đồng bộ giờ SNTP.",
    expired: "Lệnh đã hết hạn trước khi kit xử lý.",
    duplicate_conflict: "Mã lệnh trùng với một lệnh có nội dung khác.",
    unsupported_type: "Kit chưa hỗ trợ loại lệnh này.",
    capture_timeout: "Đã hết thời gian chờ chụp.",
    commit_unknown: "Chưa xác nhận được kết quả ghi kho.",
    cleanup_failed: "Chưa xác nhận đã dọn xong dữ liệu cũ.",
    invalid_embedding: "Kit không tạo được mẫu hợp lệ.",
    no_space: "Kho không còn chỗ trống.",
    database_full: "Kho đã đủ số mẫu tối đa.",
    user_limit: "Người dùng đã đủ số mẫu tối đa.",
    not_found: "Kit không tìm thấy mẫu cần xử lý.",
    io_error: "Kit gặp lỗi đọc hoặc ghi kho.",
    verify_failed: "Kit không xác minh được dữ liệu vừa ghi.",
    outbox_full: "Kit không còn chỗ lưu kết quả đang chờ gửi.",
    cancelled: "Lệnh đã bị hủy.",
    counter_exhausted: "Bộ đếm phiên bản kho đã chạm giới hạn.",
    COMMAND_EXPIRED: "Lệnh hết hạn trước khi gửi.",
    RESULT_TIMEOUT: "Máy chủ chưa nhận được kết quả từ kit.",
    SYNC_STAMP_CHANGED: "Kho đổi phiên bản giữa các trang.",
    STORE_ROLLBACK_DETECTED: "Phát hiện thế hệ kho lùi so với lịch sử.",
    OWNER_REVOKED: "Tài khoản đã mất quyền quản lý kit.",
    REVOKED: "Kit đã bị thu hồi ghép nối.",
    BOOT_CHANGED: "Kit đã đổi phiên khởi động.",
    FACE_UNSUPPORTED: "Kit chưa hỗ trợ Face AI v1.1.",
    UNSUPPORTED_ENROLL_MODE: "Firmware kit chưa hỗ trợ đăng ký 5 góc.",
    MULTI_5_REQUIRED: "Kit này chỉ nhận đăng ký 5 góc.",
    FACE_SCHEMA_REQUIRED:
      "Cơ sở dữ liệu chưa chạy migration 008 cho đăng ký nhiều góc.",
    DATABASE_FULL: "Kho trên kit không đủ chỗ cho số mẫu cần đăng ký.",
    USER_LIMIT: "Người dùng sẽ vượt quá 5 mẫu khuôn mặt.",
    MQTT_OFFLINE: "Kit chưa có tín hiệu trực tuyến.",
    MQTT_KIT_UNCLAIMED: "Kit chưa được ghép nối.",
  }),
);

export const eventLabels = {
  "face.recognized": { label: "Đã nhận diện", tone: "ok" as Tone },
  "face.unknown": { label: "Người lạ", tone: "alert" as Tone },
  "face.ambiguous": { label: "Không rõ danh tính", tone: "alert" as Tone },
};

export const statusTones: Record<FaceCommand["status"], Tone> = {
  pending: "neutral",
  sent: "info",
  capturing: "info",
  completed: "ok",
  failed: "alert",
  unconfirmed: "alert",
  timed_out: "alert",
};

export const activeStatuses = new Set<FaceCommand["status"]>([
  "pending",
  "sent",
  "capturing",
]);
export const shortId = (id: string) =>
  id.length > 12 ? id.slice(0, 8) + "…" + id.slice(-4) : id;
export const byteLength = (value: string) => new TextEncoder().encode(value).length;
export const sameStamp = (a: StoreStamp, b: StoreStamp) =>
  a.epoch === b.epoch && a.generation === b.generation;

export function snapshotStamp(
  face: FacePresence,
  state: FaceStatus["state"],
): StoreStamp {
  if (
    state &&
    (state.last_known_epoch > face.epoch ||
      (state.last_known_epoch === face.epoch &&
        state.last_known_generation > face.generation))
  )
    return {
      epoch: state.last_known_epoch,
      generation: state.last_known_generation,
    };
  return { epoch: face.epoch, generation: face.generation };
}

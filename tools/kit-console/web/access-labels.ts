import { reasons as doorReasons } from "./door-panel.js";
import type { Tone } from "./ui.js";

export type AccessType = "recognized" | "unknown" | "ambiguous" | "remote";
export type AccessResult =
  | "opened"
  | "pending"
  | "failed"
  | "unconfirmed"
  | "denied"
  | "rejected"
  | "recorded";
export type AccessItem = {
  at: string;
  type: AccessType;
  user_id: string | null;
  display_name: string | null;
  actor: string | null;
  duration_ms: number | null;
  result: AccessResult;
  reason: string | null;
  score: number | null;
  ref_id: string;
};
export const typeLabels: Record<AccessType, string> = {
  recognized: "Nhận diện đúng",
  unknown: "Người lạ",
  ambiguous: "Không chắc chắn",
  remote: "Mở từ xa",
};
export const resultLabels: Record<AccessResult, [string, Tone]> = {
  opened: ["Đã mở cửa", "ok"],
  pending: ["Đang mở", "info"],
  failed: ["Mở cửa lỗi", "alert"],
  unconfirmed: ["Chưa xác nhận", "alert"],
  denied: ["Không mở", "alert"],
  rejected: ["Từ chối", "alert"],
  recorded: ["Đã ghi nhận", "neutral"],
};
const denyReasons: Record<string, string> = {
  AUTO_UNLOCK_DISABLED: "Tự mở cửa đang tắt",
  CLOCK_UNSYNCED: "Đồng hồ kit chưa đồng bộ",
  EVENT_STALE: "Sự kiện đến trễ quá 10 giây",
  DEVICE_OFFLINE: "Kit mất kết nối",
  BOOT_MISMATCH: "Kit vừa khởi động lại",
  FACE_STORE_UNTRUSTED: "Kho khuôn mặt chưa đối soát",
  USER_DISABLED: "Người dùng đang bị khóa",
  PERMISSION_DENIED: "Chưa được cấp quyền mở cửa",
  PERMISSION_EXPIRED: "Ngoài khung giờ được phép",
};
export const reasonText = (code: string | null) =>
  code ? (denyReasons[code] ?? doorReasons[code] ?? code) : "";

export const who = (item: AccessItem) =>
  item.type === "remote"
    ? `Quản trị: ${item.actor ?? "tài khoản đã xóa"}`
    : item.type === "recognized"
      ? (item.display_name ?? "Người đã xóa")
      : "Không xác định";

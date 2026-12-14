// Quyết định tự mở cửa khi nhận face.recognized: hàm thuần, không đọc DB/MQTT.
export type DenyReason =
  | "AUTO_UNLOCK_DISABLED"
  | "CLOCK_UNSYNCED"
  | "EVENT_STALE"
  | "DEVICE_OFFLINE"
  | "BOOT_MISMATCH"
  | "DOOR_DISABLED"
  | "OTA_BUSY"
  | "OTA_PENDING_VERIFY"
  | "FACE_STORE_UNTRUSTED"
  | "USER_DISABLED"
  | "PERMISSION_DENIED"
  | "PERMISSION_EXPIRED"
  | "DOOR_BUSY"
  | "DOOR_RATE_LIMITED";

export interface AutoUnlockFacts {
  now: number;
  enabled: boolean;
  occurredAt: number | null;
  deviceActive: boolean;
  online: boolean;
  eventBoot: string;
  liveBoot?: string;
  door?: { proto_v: number; enabled: boolean; state: string };
  otaJobActive: boolean;
  otaState?: string;
  storeTrusted: boolean;
  userActive: boolean;
  permission: {
    status: string;
    validFrom: number | null;
    validUntil: number | null;
  } | null;
  doorCommandActive: boolean;
  recentCommands: number;
}

export const maxEventAgeMs = 10000;
export const maxEventSkewMs = 2000;
export const maxCommandsPerMinute = 6;

// Chặn sự kiện cũ xả từ outbox sau mất mạng: không bao giờ mở cửa muộn.
export const eventStale = (occurredAt: number, now: number) =>
  now - occurredAt > maxEventAgeMs || occurredAt - now > maxEventSkewMs;

// Quyền có hiệu lực trong [valid_from, valid_until). Dùng khi quyết định và khi kiểm tra lại trước publish.
export function permissionDeny(
  p: AutoUnlockFacts["permission"],
  now: number,
): "PERMISSION_DENIED" | "PERMISSION_EXPIRED" | null {
  if (!p || p.status !== "active") return "PERMISSION_DENIED";
  if (
    (p.validFrom !== null && now < p.validFrom) ||
    (p.validUntil !== null && now >= p.validUntil)
  )
    return "PERMISSION_EXPIRED";
  return null;
}

export function autoUnlockDeny(f: AutoUnlockFacts): DenyReason | null {
  if (!f.enabled) return "AUTO_UNLOCK_DISABLED";
  if (f.occurredAt === null) return "CLOCK_UNSYNCED";
  if (eventStale(f.occurredAt, f.now)) return "EVENT_STALE";
  if (!f.deviceActive || !f.online) return "DEVICE_OFFLINE";
  if (f.eventBoot !== f.liveBoot) return "BOOT_MISMATCH";
  if (f.door?.proto_v !== 2 || !f.door.enabled) return "DOOR_DISABLED";
  if (f.otaJobActive || f.otaState === "busy") return "OTA_BUSY";
  if (f.otaState === "pending_verify") return "OTA_PENDING_VERIFY";
  if (!f.storeTrusted) return "FACE_STORE_UNTRUSTED";
  if (!f.userActive) return "USER_DISABLED";
  const denied = permissionDeny(f.permission, f.now);
  if (denied) return denied;
  if (f.door.state === "unlocked") return null;
  if (f.doorCommandActive) return "DOOR_BUSY";
  if (f.recentCommands >= maxCommandsPerMinute) return "DOOR_RATE_LIMITED";
  return null;
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { autoUnlockDeny, type AutoUnlockFacts } from "../src/auto-unlock.ts";

const now = Date.parse("2026-12-13T08:00:00.000Z");
const ok: AutoUnlockFacts = {
  now,
  enabled: true,
  occurredAt: now - 300,
  deviceActive: true,
  online: true,
  eventBoot: "boot-1",
  liveBoot: "boot-1",
  door: { proto_v: 2, enabled: true, state: "locked" },
  otaJobActive: false,
  otaState: "idle",
  storeTrusted: true,
  userActive: true,
  permission: { status: "active", validFrom: null, validUntil: null },
  doorCommandActive: false,
  recentCommands: 0,
};

// Thứ tự hàng khớp thứ tự kiểm tra: lý do đầu tiên không đạt được trả về.
const cases: [string, Partial<AutoUnlockFacts>, string | null][] = [
  ["đủ điều kiện", {}, null],
  ["tắt tự mở", { enabled: false }, "AUTO_UNLOCK_DISABLED"],
  ["tắt tự mở thắng mọi lý do khác", { enabled: false, online: false }, "AUTO_UNLOCK_DISABLED"],
  ["chưa đồng bộ giờ", { occurredAt: null }, "CLOCK_UNSYNCED"],
  ["trễ đúng 10 s vẫn nhận", { occurredAt: now - 10000 }, null],
  ["trễ 10.001 ms (xả outbox)", { occurredAt: now - 10001 }, "EVENT_STALE"],
  ["tương lai 2 s vẫn nhận", { occurredAt: now + 2000 }, null],
  ["tương lai 2.001 ms", { occurredAt: now + 2001 }, "EVENT_STALE"],
  ["kit bị vô hiệu", { deviceActive: false }, "DEVICE_OFFLINE"],
  ["kit offline", { online: false }, "DEVICE_OFFLINE"],
  ["boot khác", { liveBoot: "boot-2" }, "BOOT_MISMATCH"],
  ["không có khối door", { door: undefined }, "DOOR_DISABLED"],
  ["door v1", { door: { proto_v: 1, enabled: true, state: "locked" } }, "DOOR_DISABLED"],
  ["door tắt", { door: { proto_v: 2, enabled: false, state: "locked" } }, "DOOR_DISABLED"],
  ["OTA job đang chạy", { otaJobActive: true }, "OTA_BUSY"],
  ["OTA busy trên kit", { otaState: "busy" }, "OTA_BUSY"],
  ["OTA chờ xác minh", { otaState: "pending_verify" }, "OTA_PENDING_VERIFY"],
  ["kho mặt không tin cậy", { storeTrusted: false }, "FACE_STORE_UNTRUSTED"],
  ["người dùng bị khóa", { userActive: false }, "USER_DISABLED"],
  ["chưa cấp quyền", { permission: null }, "PERMISSION_DENIED"],
  ["quyền đã thu hồi", { permission: { status: "revoked", validFrom: null, validUntil: null } }, "PERMISSION_DENIED"],
  ["chưa tới valid_from", { permission: { status: "active", validFrom: now + 1, validUntil: null } }, "PERMISSION_EXPIRED"],
  ["đúng valid_from", { permission: { status: "active", validFrom: now, validUntil: null } }, null],
  ["đúng valid_until (nửa mở)", { permission: { status: "active", validFrom: null, validUntil: now } }, "PERMISSION_EXPIRED"],
  ["trước valid_until 1 ms", { permission: { status: "active", validFrom: null, validUntil: now + 1 } }, null],
  ["có lệnh cửa đang chạy", { doorCommandActive: true }, "DOOR_BUSY"],
  ["cửa đang mở", { door: { proto_v: 2, enabled: true, state: "unlocked" }, recentCommands: 6 }, null],
  ["5 lệnh/phút vẫn được", { recentCommands: 5 }, null],
  ["6 lệnh/phút", { recentCommands: 6 }, "DOOR_RATE_LIMITED"],
];

for (const [name, patch, expected] of cases)
  test(`auto-unlock: ${name}`, () => {
    assert.equal(autoUnlockDeny({ ...ok, ...patch }), expected);
  });

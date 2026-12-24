import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import { identifier } from "./protocol.ts";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const resultErrors = new Set([
  "invalid_command",
  "unsupported_type",
  "wrong_boot_id",
  "clock_unsynced",
  "expired",
  "duplicate_conflict",
  "busy",
  "display_error",
]);

export const faceHealthValues = new Set([
  "healthy",
  "recovered_untrusted",
  "commit_unknown",
  "wipe_pending",
  "model_mismatch",
  "corrupt",
  "io_error",
  "legacy_migration_required",
  "key_missing",
] as const);

export type FaceHealth =
  | "healthy"
  | "recovered_untrusted"
  | "commit_unknown"
  | "wipe_pending"
  | "model_mismatch"
  | "corrupt"
  | "io_error"
  | "legacy_migration_required"
  | "key_missing";

export const faceCommandTypes = new Set([
  "face.enroll",
  "face.delete_template",
  "face.delete_user",
  "face.wipe",
  "face.sync",
] as const);

export type FaceCommandType =
  | "face.enroll"
  | "face.delete_template"
  | "face.delete_user"
  | "face.wipe"
  | "face.sync";

export const faceResultErrors = new Set([
  "OTA_BUSY",
  "OTA_PENDING_VERIFY",
  "FACE_BUSY",
  "STATE_CONFLICT",
  "STORE_UNHEALTHY",
  "CAMERA_ERROR",
  "outbox_full",
  "cancelled",
  "counter_exhausted",
  "invalid_command",
  "wrong_boot_id",
  "clock_unsynced",
  "expired",
  "duplicate_conflict",
  "unsupported_type",
]);

export const stamp = (at: number) =>
  new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");

export function validStamp(value: unknown): boolean {
  if (value === null) return true;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)
  )
    return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && stamp(at) === value;
}

export function requiredStamp(value: unknown): number | null {
  if (value === null || !validStamp(value)) return null;
  return Date.parse(value as string);
}

export function eventIdentifier(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]{1,96}$/.test(value) ||
    /\s/u.test(value)
  )
    throw new Error("INVALID_ID");
  return value;
}

export function mqttText(value: unknown, maxBytes = 128): string {
  if (typeof value !== "string") throw new Error("INVALID_TEXT");
  const normalized = value.normalize("NFC");
  if (
    !normalized.trim() ||
    /^[\p{White_Space}\uFEFF]+$/u.test(normalized) ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(normalized) ||
    Array.from(normalized).some(
      (c) => c.length === 1 && /[\ud800-\udfff]/u.test(c),
    ) ||
    Buffer.byteLength(normalized) > maxBytes
  )
    throw new Error("INVALID_TEXT");
  return normalized;
}

export function faceDisplayName(value: unknown): string {
  try {
    return mqttText(value, 64);
  } catch {
    throw new Error("INVALID_DISPLAY_NAME");
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(obj: Record<string, unknown>, keys: readonly string[]) {
  return (
    Object.keys(obj).length === keys.length &&
    keys.every((key) => Object.hasOwn(obj, key))
  );
}

function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPosUint32(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 0xffffffff
  );
}

function isSeq(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 2147483647
  );
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return (
    value === null || (typeof value === "number" && Number.isFinite(value))
  );
}

function hasDuplicateJsonKeys(source: string): boolean {
  const stack: Set<string>[] = [];
  for (const [token, quoted, colon] of source.matchAll(
    /("(?:[^"\\]|\\[\s\S])*")(\s*:)?|[{}\[\]]/gu,
  )) {
    if (token === "{" || token === "[") stack.push(new Set());
    else if (token === "}" || token === "]") stack.pop();
    else if (colon !== undefined) {
      const key = JSON.parse(quoted!);
      const top = stack.at(-1);
      if (!top || top.has(key)) return true;
      top.add(key);
    }
  }
  return false;
}

export function parseStrictJsonObject(
  bytes: Buffer,
  maxBytes = 1024,
  reviver?: (
    key: string,
    value: unknown,
    context?: { source?: string },
  ) => unknown,
): { value: Record<string, unknown>; duplicateKeys: boolean } {
  if (!bytes.length || bytes.length > maxBytes)
    throw new Error("MQTT_INVALID_MESSAGE");
  const source = decoder.decode(bytes);
  const value = JSON.parse(source, reviver);
  if (!isPlainObject(value)) throw new Error("MQTT_INVALID_MESSAGE");
  return { value, duplicateKeys: hasDuplicateJsonKeys(source) };
}

export function mqttObject(
  bytes: Buffer,
  keys: string[],
  alternative?: string[],
  maxBytes = 1024,
): Record<string, unknown> {
  const { value, duplicateKeys } = parseStrictJsonObject(bytes, maxBytes);
  if (
    duplicateKeys ||
    ![keys, alternative].some((fields) => fields && hasExactKeys(value, fields))
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  return value;
}

export function mqttObjectVariants(
  bytes: Buffer,
  variants: readonly (readonly string[])[],
  maxBytes = 1024,
): Record<string, unknown> {
  const { value, duplicateKeys } = parseStrictJsonObject(bytes, maxBytes);
  if (duplicateKeys || !variants.some((fields) => hasExactKeys(value, fields)))
    throw new Error("MQTT_INVALID_MESSAGE");
  return value;
}

export function messageDevice(topic: string): { device: string; kind: string } {
  const match =
    /^door\/v1\/devices\/([A-Za-z0-9_-]{1,64})\/(presence|results|events)$/.exec(
      topic,
    );
  if (!match || /\s/u.test(topic)) throw new Error("MQTT_INVALID_TOPIC");
  return { device: identifier(match[1]), kind: match[2]! };
}

export type FaceEnrollMode = "single" | "multi_5";
export type FacePoseTag = "front" | "left" | "right" | "up" | "down";
// Thứ tự cố định firmware phát cho multi_5 (template_ids[i] ↔ pose_tags[i]).
export const facePoseTags: readonly FacePoseTag[] = [
  "front",
  "left",
  "right",
  "up",
  "down",
];
export const faceMultiEnrollCount = facePoseTags.length;
export function faceCaptureTimeoutValid(
  value: unknown,
  mode: FaceEnrollMode,
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 10 &&
    value <= (mode === "multi_5" ? 90 : 60)
  );
}

export interface FacePresence {
  proto_v: 1 | 2;
  access_notice?: 1;
  health: FaceHealth;
  count: number;
  capacity: number;
  epoch: number;
  generation: number;
  camera_ok: boolean;
  outbox_pending: number;
  outbox_dropped: number;
}

const facePresenceKeys = [
  "proto_v",
  "health",
  "count",
  "capacity",
  "epoch",
  "generation",
  "camera_ok",
  "outbox_pending",
  "outbox_dropped",
] as const;

export function parseFacePresence(value: unknown): FacePresence {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(
      value,
      value.access_notice === 1
        ? [...facePresenceKeys, "access_notice"]
        : facePresenceKeys,
    )
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  if (
    (value.proto_v !== 1 && value.proto_v !== 2) ||
    typeof value.health !== "string" ||
    !faceHealthValues.has(value.health as FaceHealth) ||
    !isNonNegSafeInt(value.capacity) ||
    value.capacity < 1 ||
    value.capacity > 65535 ||
    !isNonNegSafeInt(value.count) ||
    value.count > value.capacity ||
    !isNonNegSafeInt(value.epoch) ||
    !isNonNegSafeInt(value.generation) ||
    typeof value.camera_ok !== "boolean" ||
    !isNonNegSafeInt(value.outbox_pending) ||
    !isNonNegSafeInt(value.outbox_dropped)
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  return {
    proto_v: value.proto_v,
    ...(value.access_notice === 1 ? { access_notice: 1 as const } : {}),
    health: value.health as FaceHealth,
    count: value.count,
    capacity: value.capacity,
    epoch: value.epoch,
    generation: value.generation,
    camera_ok: value.camera_ok,
    outbox_pending: value.outbox_pending,
    outbox_dropped: value.outbox_dropped,
  };
}

export interface DoorPresence {
  proto_v: 1 | 2;
  enabled: boolean;
  state: "locked" | "unlocked";
  open_command_id?: string;
}

function parseDoorPresence(value: unknown): DoorPresence {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, value.proto_v === 2 && value.state === "unlocked" && "open_command_id" in value
      ? ["proto_v", "enabled", "state", "open_command_id"]
      : ["proto_v", "enabled", "state"]) ||
    (value.proto_v !== 1 && value.proto_v !== 2) ||
    typeof value.enabled !== "boolean" ||
    (value.state !== "locked" && value.state !== "unlocked")
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  return {
    proto_v: value.proto_v, enabled: value.enabled, state: value.state,
    ...("open_command_id" in value ? { open_command_id: identifier(value.open_command_id) } : {}),
  };
}

export type OtaProfile = "mqtt" | "face" | "secure";
export interface OtaPresenceInfo {
  running_partition: "ota_0" | "ota_1";
  app_version: string;
  ota_state: "disabled" | "valid" | "ready" | "pending_verify" | "busy";
  profile?: OtaProfile;
  security_floor?: number;
}
export interface ParsedPresence {
  v: 1;
  device_id: string;
  boot_id: string;
  status: "online" | "offline";
  timestamp: string | null;
  ota?: OtaPresenceInfo;
  face?: FacePresence;
  door?: DoorPresence;
}

const basePresenceKeys = ["v", "device_id", "boot_id", "status", "timestamp"];
const otaPresenceKeys = ["running_partition", "app_version", "ota_state"];
const otaPresenceV2Keys = [...otaPresenceKeys, "profile", "security_floor"];
const presenceVariants = [
  basePresenceKeys,
  [...basePresenceKeys, ...otaPresenceKeys],
  [...basePresenceKeys, ...otaPresenceV2Keys],
].flatMap((keys) => [
  keys,
  [...keys, "face"],
  [...keys, "door"],
  [...keys, "face", "door"],
]);
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/u;
const otaProfiles = new Set<OtaProfile>(["mqtt", "face", "secure"]);

export function otaPresence(value: Record<string, unknown>): OtaPresenceInfo {
  const { running_partition, app_version, ota_state, profile, security_floor } =
    value;
  if (
    (running_partition !== "ota_0" && running_partition !== "ota_1") ||
    typeof app_version !== "string" ||
    app_version.length > 31 ||
    !versionPattern.test(app_version) ||
    typeof ota_state !== "string" ||
    !["disabled", "valid", "ready", "pending_verify", "busy"].includes(
      ota_state,
    )
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  const hasProfile = Object.hasOwn(value, "profile") && profile !== undefined;
  const hasFloor =
    Object.hasOwn(value, "security_floor") && security_floor !== undefined;
  if (hasProfile !== hasFloor) throw new Error("MQTT_INVALID_MESSAGE");
  if (hasProfile) {
    if (
      typeof profile !== "string" ||
      !otaProfiles.has(profile as OtaProfile) ||
      typeof security_floor !== "number" ||
      !Number.isInteger(security_floor) ||
      security_floor < 1 ||
      security_floor > 255
    )
      throw new Error("MQTT_INVALID_MESSAGE");
    return {
      running_partition,
      app_version,
      ota_state: ota_state as OtaPresenceInfo["ota_state"],
      profile: profile as OtaProfile,
      security_floor,
    };
  }
  return {
    running_partition,
    app_version,
    ota_state: ota_state as OtaPresenceInfo["ota_state"],
  };
}

export function parsePresenceMessage(
  bytes: Buffer,
  device: string,
): ParsedPresence {
  const value = mqttObjectVariants(bytes, presenceVariants);
  if (
    value.v !== 1 ||
    value.device_id !== device ||
    (value.status !== "online" && value.status !== "offline") ||
    !validStamp(value.timestamp)
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  const boot = identifier(value.boot_id);
  const ota = Object.hasOwn(value, "ota_state")
    ? otaPresence(value)
    : undefined;
  const face = Object.hasOwn(value, "face")
    ? parseFacePresence(value.face)
    : undefined;
  return {
    v: 1,
    device_id: device,
    boot_id: boot,
    status: value.status,
    timestamp: value.timestamp as string | null,
    ota,
    face,
    door: Object.hasOwn(value, "door")
      ? parseDoorPresence(value.door)
      : undefined,
  };
}

export type FaceCommandPayload =
  | {
      type: "face.enroll";
      payload: {
        user_id: string;
        display_name: string;
        capture_timeout_s: number;
        expected_epoch: number;
        expected_generation: number;
        // Chỉ có mặt (luôn "multi_5") với kit proto_v 2; single giữ đúng 5 khóa v1.
        enroll_mode?: "multi_5";
      };
    }
  | {
      type: "face.delete_template";
      payload: {
        template_id: number;
        expected_epoch: number;
        expected_generation: number;
      };
    }
  | {
      type: "face.delete_user";
      payload: {
        user_id: string;
        expected_epoch: number;
        expected_generation: number;
      };
    }
  | {
      type: "face.wipe";
      payload: {
        expected_epoch: number;
        expected_generation: number;
        allow_recovery: boolean;
      };
    }
  | {
      type: "face.sync";
      payload: {
        cursor: number;
      };
    };

export type FaceCommandMessage = {
  v: 1;
  device_id: string;
  command_id: string;
  target_boot_id: string;
  issued_at: string;
  command_expires_at: string;
} & FaceCommandPayload;

const timedCommandKeys = [
  "v",
  "device_id",
  "command_id",
  "type",
  "target_boot_id",
  "issued_at",
  "command_expires_at",
  "payload",
] as const;

export type FaceCommandParseResult =
  | { ok: true; command: FaceCommandMessage }
  | {
      ok: false;
      error:
        | "drop"
        | "invalid_command"
        | "unsupported_type"
        | "wrong_boot_id"
        | "expired";
    };

const enrollKeys = [
  "user_id",
  "display_name",
  "capture_timeout_s",
  "expected_epoch",
  "expected_generation",
] as const;
function validEnrollKeys(p: Record<string, unknown>) {
  return (
    hasExactKeys(p, enrollKeys) ||
    hasExactKeys(p, [...enrollKeys, "enroll_mode"])
  );
}

export function parseFaceCommand(
  bytes: Buffer,
  device: string,
  boot: string,
  nowMs: number,
): FaceCommandParseResult {
  let parsed: { value: Record<string, unknown>; duplicateKeys: boolean };
  try {
    parsed = parseStrictJsonObject(bytes, 1024);
  } catch {
    return { ok: false, error: "drop" };
  }
  const { value, duplicateKeys } = parsed;
  if (value.device_id !== device) return { ok: false, error: "drop" };
  let commandId: string;
  try {
    commandId = identifier(value.command_id);
  } catch {
    return { ok: false, error: "drop" };
  }
  if (duplicateKeys || !hasExactKeys(value, timedCommandKeys))
    return { ok: false, error: "invalid_command" };
  if (value.v !== 1 || typeof value.type !== "string")
    return { ok: false, error: "invalid_command" };
  if (!faceCommandTypes.has(value.type as FaceCommandType))
    return { ok: false, error: "unsupported_type" };
  let targetBootId: string;
  try {
    targetBootId = identifier(value.target_boot_id);
  } catch {
    return { ok: false, error: "invalid_command" };
  }
  const issuedMs = requiredStamp(value.issued_at);
  const expiresMs = requiredStamp(value.command_expires_at);
  if (issuedMs === null || expiresMs === null)
    return { ok: false, error: "invalid_command" };
  const ttl = expiresMs - issuedMs;
  if (ttl <= 0 || ttl > 30_000 || issuedMs > nowMs + 2_000)
    return { ok: false, error: "invalid_command" };
  if (!isPlainObject(value.payload))
    return { ok: false, error: "invalid_command" };
  const p = value.payload;

  let typed: FaceCommandPayload;
  try {
    switch (value.type as FaceCommandType) {
      case "face.enroll": {
        const multi = Object.hasOwn(p, "enroll_mode");
        if (!validEnrollKeys(p) || (multi && p.enroll_mode !== "multi_5"))
          return { ok: false, error: "invalid_command" };
        const userId = identifier(p.user_id);
        const displayName = faceDisplayName(p.display_name);
        if (
          !faceCaptureTimeoutValid(
            p.capture_timeout_s,
            multi ? "multi_5" : "single",
          ) ||
          !isNonNegSafeInt(p.expected_epoch) ||
          !isNonNegSafeInt(p.expected_generation)
        )
          return { ok: false, error: "invalid_command" };
        typed = {
          type: "face.enroll",
          payload: {
            user_id: userId,
            display_name: displayName,
            capture_timeout_s: p.capture_timeout_s,
            expected_epoch: p.expected_epoch,
            expected_generation: p.expected_generation,
            ...(multi ? { enroll_mode: "multi_5" as const } : {}),
          },
        };
        break;
      }
      case "face.delete_template": {
        if (
          !hasExactKeys(p, [
            "template_id",
            "expected_epoch",
            "expected_generation",
          ]) ||
          !isPosUint32(p.template_id) ||
          !isNonNegSafeInt(p.expected_epoch) ||
          !isNonNegSafeInt(p.expected_generation)
        )
          return { ok: false, error: "invalid_command" };
        typed = {
          type: "face.delete_template",
          payload: {
            template_id: p.template_id,
            expected_epoch: p.expected_epoch,
            expected_generation: p.expected_generation,
          },
        };
        break;
      }
      case "face.delete_user": {
        if (
          !hasExactKeys(p, [
            "user_id",
            "expected_epoch",
            "expected_generation",
          ]) ||
          !isNonNegSafeInt(p.expected_epoch) ||
          !isNonNegSafeInt(p.expected_generation)
        )
          return { ok: false, error: "invalid_command" };
        typed = {
          type: "face.delete_user",
          payload: {
            user_id: identifier(p.user_id),
            expected_epoch: p.expected_epoch,
            expected_generation: p.expected_generation,
          },
        };
        break;
      }
      case "face.wipe": {
        if (
          !hasExactKeys(p, [
            "expected_epoch",
            "expected_generation",
            "allow_recovery",
          ]) ||
          !isNonNegSafeInt(p.expected_epoch) ||
          !isNonNegSafeInt(p.expected_generation) ||
          typeof p.allow_recovery !== "boolean"
        )
          return { ok: false, error: "invalid_command" };
        typed = {
          type: "face.wipe",
          payload: {
            expected_epoch: p.expected_epoch,
            expected_generation: p.expected_generation,
            allow_recovery: p.allow_recovery,
          },
        };
        break;
      }
      case "face.sync": {
        if (!hasExactKeys(p, ["cursor"]) || !isNonNegSafeInt(p.cursor))
          return { ok: false, error: "invalid_command" };
        typed = {
          type: "face.sync",
          payload: { cursor: p.cursor },
        };
        break;
      }
    }
  } catch {
    return { ok: false, error: "invalid_command" };
  }

  if (targetBootId !== boot) return { ok: false, error: "wrong_boot_id" };
  if (nowMs >= expiresMs) return { ok: false, error: "expired" };
  return {
    ok: true,
    command: {
      v: 1,
      device_id: device,
      command_id: commandId,
      target_boot_id: targetBootId,
      issued_at: value.issued_at as string,
      command_expires_at: value.command_expires_at as string,
      ...typed,
    },
  };
}

export function serializeFaceCommand(
  envelope: {
    device_id: string;
    command_id: string;
    target_boot_id: string;
    issued_at: number;
    command_expires_at: number;
  } & FaceCommandPayload,
): string {
  const ttl = envelope.command_expires_at - envelope.issued_at;
  if (ttl <= 0 || ttl > 30_000) throw new Error("MQTT_INVALID_MESSAGE");
  if (envelope.type === "face.enroll") {
    const p = envelope.payload as Record<string, unknown>;
    const multi = Object.hasOwn(p, "enroll_mode");
    if (
      !validEnrollKeys(p) ||
      (multi && p.enroll_mode !== "multi_5") ||
      !faceCaptureTimeoutValid(
        p.capture_timeout_s,
        multi ? "multi_5" : "single",
      )
    )
      throw new Error("MQTT_INVALID_MESSAGE");
  }
  const json = JSON.stringify({
    v: 1,
    device_id: identifier(envelope.device_id),
    command_id: identifier(envelope.command_id),
    type: envelope.type,
    target_boot_id: identifier(envelope.target_boot_id),
    issued_at: stamp(envelope.issued_at),
    command_expires_at: stamp(envelope.command_expires_at),
    payload: envelope.payload,
  });
  if (Buffer.byteLength(json) > 1024) throw new Error("MQTT_PAYLOAD_TOO_LARGE");
  return json;
}

export const doorResultErrors = new Set([
  "invalid_command",
  "wrong_boot_id",
  "clock_unsynced",
  "expired",
  "duplicate_conflict",
  "unsupported_type",
  "busy",
  "DOOR_DISABLED",
  "DOOR_BUSY",
  "DOOR_COOLDOWN",
  "OTA_BUSY",
  "OTA_PENDING_VERIFY",
] as const);
export type DoorError =
  typeof doorResultErrors extends Set<infer Error> ? Error : never;

type DoorWireCommand = {
  faceEventId?: string;
  commandId: string;
  lock: boolean;
  issuedMs: number;
  expiresMs: number;
};

export function parseDoorCommand(
  bytes: Buffer,
  device: string,
  boot: string,
  nowMs: number,
  synced = true,
):
  | ({ ok: true } & DoorWireCommand)
  | ({ ok: false; error: "expired" } & DoorWireCommand)
  | { ok: false; error: Exclude<DoorError, "expired">; commandId: string; lock: boolean }
  | { ok: false; error: "drop" } {
  let parsed: ReturnType<typeof parseStrictJsonObject>;
  const integerTokens = new Map<string, string | undefined>();
  try {
    parsed = parseStrictJsonObject(bytes, 1024, (key, value, context) => {
      if (key === "v")
        integerTokens.set(key, context?.source);
      return value;
    });
  } catch {
    return { ok: false, error: "drop" };
  }
  const { value, duplicateKeys } = parsed;
  if (
    value.device_id !== device ||
    typeof value.type !== "string" ||
    !value.type.startsWith("door.")
  )
    return { ok: false, error: "drop" };
  let commandId: string;
  try {
    commandId = identifier(value.command_id);
  } catch {
    return { ok: false, error: "drop" };
  }
  const lock = value.type === "door.lock";
  const reject = (error: Exclude<DoorError, "expired">) => ({
    ok: false as const,
    error,
    commandId, lock,
  });
  const issuedMs = requiredStamp(value.issued_at);
  const expiresMs = requiredStamp(value.command_expires_at);
  const payload = value.payload;
  if (
    duplicateKeys ||
    !hasExactKeys(value, timedCommandKeys) ||
    integerTokens.get("v") !== "1" ||
    !isPlainObject(payload) ||
    issuedMs === null ||
    expiresMs === null ||
    expiresMs <= issuedMs ||
    expiresMs - issuedMs > 10000
  )
    return reject("invalid_command");
  try {
    identifier(value.target_boot_id);
    if ("face_event_id" in payload) identifier(payload.face_event_id);
  } catch {
    return reject("invalid_command");
  }
  if (!lock && value.type !== "door.unlock") return reject("unsupported_type");
  if (!hasExactKeys(payload, !lock && "face_event_id" in payload ? ["face_event_id"] : []))
    return reject("invalid_command");
  if (value.target_boot_id !== boot) return reject("wrong_boot_id");
  if (!synced) return reject("clock_unsynced");
  if (issuedMs > nowMs + 2000) return reject("invalid_command");
  const command = {
    commandId,
    lock,
    issuedMs,
    expiresMs,
    ...("face_event_id" in payload
      ? { faceEventId: identifier(payload.face_event_id) }
      : {}),
  };
  return nowMs >= expiresMs
    ? { ...command, ok: false, error: "expired" }
    : { ...command, ok: true };
}

export function parseDoorResult(bytes: Buffer, device: string) {
  const value = mqttObject(bytes, [
    "v",
    "device_id",
    "command_id",
    "boot_id",
    "type",
    "status",
    "error_code",
    "timestamp",
  ]);
  const { status, error_code, timestamp } = value;
  if (
    value.v !== 1 ||
    (value.type !== "door.unlock" && value.type !== "door.lock") ||
    (status === "completed" && value.type !== "door.lock") ||
    (status === "triggered" && value.type !== "door.unlock") ||
    value.device_id !== device ||
    !validStamp(timestamp) ||
    (status !== "triggered" && status !== "completed" && status !== "failed") ||
    (status === "failed"
      ? !doorResultErrors.has(error_code as DoorError)
      : error_code !== null)
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  return {
    commandId: identifier(value.command_id),
    bootId: identifier(value.boot_id),
    status,
    action: value.type === "door.lock" ? "lock" : "unlock",
    error: error_code as DoorError | null,
  };
}

export interface FaceResultMessage {
  v: 1;
  device_id: string;
  command_id: string;
  boot_id: string;
  type: FaceCommandType;
  status: "capturing" | "failed";
  error_code: string | null;
  timestamp: string | null;
}

export function parseFaceResult(
  bytes: Buffer,
  device: string,
): FaceResultMessage {
  const value = mqttObject(bytes, [
    "v",
    "device_id",
    "command_id",
    "boot_id",
    "type",
    "status",
    "error_code",
    "timestamp",
  ]);
  if (
    value.v !== 1 ||
    value.device_id !== device ||
    typeof value.type !== "string" ||
    !faceCommandTypes.has(value.type as FaceCommandType) ||
    !validStamp(value.timestamp)
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  const commandId = identifier(value.command_id);
  const bootId = identifier(value.boot_id);
  if (value.status === "capturing") {
    if (value.type !== "face.enroll" || value.error_code !== null)
      throw new Error("MQTT_INVALID_MESSAGE");
  } else if (value.status === "failed") {
    if (
      typeof value.error_code !== "string" ||
      !faceResultErrors.has(value.error_code)
    )
      throw new Error("MQTT_INVALID_MESSAGE");
  } else {
    throw new Error("MQTT_INVALID_MESSAGE");
  }
  return {
    v: 1,
    device_id: device,
    command_id: commandId,
    boot_id: bootId,
    type: value.type as FaceCommandType,
    status: value.status,
    error_code: value.error_code as string | null,
    timestamp: value.timestamp as string | null,
  };
}

export interface DeviceTestEvent {
  v: 1;
  event_id: string;
  device_id: string;
  boot_id: string;
  type: "device.test";
  timestamp: string | null;
  payload: { source: "button_short" | "portal" | "uart"; seq: number };
}

export interface FaceCommandResultEvent {
  v: 1;
  event_id: string;
  device_id: string;
  boot_id: string;
  type: "face.command_result";
  timestamp: string | null;
  payload: {
    command_id: string;
    command_type: FaceCommandType;
    outcome: "completed" | "failed" | "uncertain";
    error_code: string | null;
    template_id: number | null;
    user_id: string | null;
    removed: number | null;
    store_health: FaceHealth;
    store_epoch: number;
    generation: number;
    count: number;
    // Chỉ có với enroll multi_5 completed: 5 ID liên tiếp, template_ids[0] = template_id.
    template_ids?: number[];
    pose_tags?: FacePoseTag[];
  };
}

export interface FaceCatalogItem {
  template_id: number;
  user_id: string;
}

export interface FaceCatalogEvent {
  v: 1;
  event_id: string;
  device_id: string;
  boot_id: string;
  type: "face.catalog";
  timestamp: string | null;
  payload: {
    command_id: string;
    store_health: FaceHealth;
    store_epoch: number;
    generation: number;
    next_template_id: number;
    cursor: number;
    next_cursor: number | null;
    items: FaceCatalogItem[];
  };
}

export interface FaceRecognitionEvent {
  v: 1;
  event_id: string;
  device_id: string;
  boot_id: string;
  type: "face.recognized" | "face.unknown" | "face.ambiguous";
  timestamp: string | null;
  payload: {
    user_id: string | null;
    template_id: number | null;
    score: number | null;
    margin: number | null;
    store_epoch: number;
    generation: number;
    seq: number;
  };
}

export type MqttEventMessage =
  | DeviceTestEvent
  | FaceCommandResultEvent
  | FaceCatalogEvent
  | FaceRecognitionEvent;

const eventRootKeys = [
  "v",
  "event_id",
  "device_id",
  "boot_id",
  "type",
  "timestamp",
  "payload",
];

function validEnrollBatch(fields: Record<string, unknown>) {
  const ids = fields.template_ids;
  const tags = fields.pose_tags;
  return (
    fields.command_type === "face.enroll" &&
    fields.outcome === "completed" &&
    fields.removed === null &&
    Array.isArray(ids) &&
    Array.isArray(tags) &&
    ids.length === faceMultiEnrollCount &&
    tags.length === faceMultiEnrollCount &&
    ids[0] === fields.template_id &&
    ids.every(
      (id, i) =>
        isPosUint32(id) && (i === 0 || id === (ids[i - 1] as number) + 1),
    ) &&
    tags.every((tag, i) => tag === facePoseTags[i])
  );
}

export function parseMqttEvent(
  bytes: Buffer,
  device: string,
): MqttEventMessage {
  const value = mqttObject(bytes, eventRootKeys);
  if (
    value.v !== 1 ||
    value.device_id !== device ||
    typeof value.type !== "string" ||
    !validStamp(value.timestamp) ||
    !isPlainObject(value.payload)
  )
    throw new Error("MQTT_INVALID_EVENT");
  const bootId = identifier(value.boot_id);
  const fields = value.payload;

  if (value.type === "device.test") {
    const eventId = identifier(value.event_id);
    if (
      !hasExactKeys(fields, ["source", "seq"]) ||
      typeof fields.source !== "string" ||
      !["button_short", "portal", "uart"].includes(fields.source) ||
      !isSeq(fields.seq)
    )
      throw new Error("MQTT_INVALID_EVENT");
    return {
      v: 1,
      event_id: eventId,
      device_id: device,
      boot_id: bootId,
      type: "device.test",
      timestamp: value.timestamp as string | null,
      payload: {
        source: fields.source as "button_short" | "portal" | "uart",
        seq: fields.seq,
      },
    };
  }

  const eventId = eventIdentifier(value.event_id);

  if (value.type === "face.command_result") {
    const resultKeys = [
      "command_id",
      "command_type",
      "outcome",
      "error_code",
      "template_id",
      "user_id",
      "removed",
      "store_health",
      "store_epoch",
      "generation",
      "count",
    ];
    const batch = Object.hasOwn(fields, "template_ids");
    if (
      !(batch
        ? hasExactKeys(fields, [...resultKeys, "template_ids", "pose_tags"])
        : hasExactKeys(fields, resultKeys)) ||
      (batch && !validEnrollBatch(fields)) ||
      typeof fields.command_type !== "string" ||
      !faceCommandTypes.has(fields.command_type as FaceCommandType) ||
      (fields.outcome !== "completed" &&
        fields.outcome !== "failed" &&
        fields.outcome !== "uncertain") ||
      (fields.outcome === "completed"
        ? fields.error_code !== null
        : typeof fields.error_code !== "string" ||
          fields.error_code.length < 1 ||
          fields.error_code.length > 64) ||
      (fields.template_id !== null && !isPosUint32(fields.template_id)) ||
      (fields.user_id !== null && typeof fields.user_id !== "string") ||
      (fields.removed !== null && !isNonNegSafeInt(fields.removed)) ||
      typeof fields.store_health !== "string" ||
      !faceHealthValues.has(fields.store_health as FaceHealth) ||
      !isNonNegSafeInt(fields.store_epoch) ||
      !isNonNegSafeInt(fields.generation) ||
      !isNonNegSafeInt(fields.count)
    )
      throw new Error("MQTT_INVALID_EVENT");
    const commandId = identifier(fields.command_id);
    const userId = fields.user_id === null ? null : identifier(fields.user_id);
    return {
      v: 1,
      event_id: eventId,
      device_id: device,
      boot_id: bootId,
      type: "face.command_result",
      timestamp: value.timestamp as string | null,
      payload: {
        command_id: commandId,
        command_type: fields.command_type as FaceCommandType,
        outcome: fields.outcome,
        error_code: fields.error_code as string | null,
        template_id: fields.template_id as number | null,
        user_id: userId,
        removed: fields.removed as number | null,
        store_health: fields.store_health as FaceHealth,
        store_epoch: fields.store_epoch,
        generation: fields.generation,
        count: fields.count,
        ...(batch
          ? {
              template_ids: [...(fields.template_ids as number[])],
              pose_tags: [...facePoseTags],
            }
          : {}),
      },
    };
  }

  if (value.type === "face.catalog") {
    if (
      !hasExactKeys(fields, [
        "command_id",
        "store_health",
        "store_epoch",
        "generation",
        "next_template_id",
        "cursor",
        "next_cursor",
        "items",
      ]) ||
      typeof fields.store_health !== "string" ||
      !faceHealthValues.has(fields.store_health as FaceHealth) ||
      !isNonNegSafeInt(fields.store_epoch) ||
      !isNonNegSafeInt(fields.generation) ||
      !isPosUint32(fields.next_template_id) ||
      !isNonNegSafeInt(fields.cursor) ||
      !Array.isArray(fields.items) ||
      fields.items.length > 8 ||
      (fields.next_cursor !== null &&
        (!isNonNegSafeInt(fields.next_cursor) ||
          fields.items.length === 0 ||
          fields.next_cursor !== fields.cursor + fields.items.length))
    )
      throw new Error("MQTT_INVALID_EVENT");
    const commandId = identifier(fields.command_id);
    const items: FaceCatalogItem[] = [];
    for (const item of fields.items) {
      if (
        !isPlainObject(item) ||
        !hasExactKeys(item, ["template_id", "user_id"]) ||
        !isPosUint32(item.template_id)
      )
        throw new Error("MQTT_INVALID_EVENT");
      items.push({
        template_id: item.template_id,
        user_id: identifier(item.user_id),
      });
    }
    return {
      v: 1,
      event_id: eventId,
      device_id: device,
      boot_id: bootId,
      type: "face.catalog",
      timestamp: value.timestamp as string | null,
      payload: {
        command_id: commandId,
        store_health: fields.store_health as FaceHealth,
        store_epoch: fields.store_epoch,
        generation: fields.generation,
        next_template_id: fields.next_template_id,
        cursor: fields.cursor,
        next_cursor: fields.next_cursor as number | null,
        items,
      },
    };
  }

  if (
    value.type === "face.recognized" ||
    value.type === "face.unknown" ||
    value.type === "face.ambiguous"
  ) {
    if (
      !hasExactKeys(fields, [
        "user_id",
        "template_id",
        "score",
        "margin",
        "store_epoch",
        "generation",
        "seq",
      ]) ||
      !isNullableFiniteNumber(fields.score) ||
      !isNullableFiniteNumber(fields.margin) ||
      !isNonNegSafeInt(fields.store_epoch) ||
      !isNonNegSafeInt(fields.generation) ||
      !isSeq(fields.seq) ||
      !eventId.endsWith(`-${fields.seq}`)
    )
      throw new Error("MQTT_INVALID_EVENT");
    let userId: string | null = null;
    let templateId: number | null = null;
    if (value.type === "face.recognized") {
      if (!isPosUint32(fields.template_id))
        throw new Error("MQTT_INVALID_EVENT");
      userId = identifier(fields.user_id);
      templateId = fields.template_id;
    } else {
      if (fields.user_id !== null || fields.template_id !== null)
        throw new Error("MQTT_INVALID_EVENT");
    }
    return {
      v: 1,
      event_id: eventId,
      device_id: device,
      boot_id: bootId,
      type: value.type,
      timestamp: value.timestamp as string | null,
      payload: {
        user_id: userId,
        template_id: templateId,
        score: fields.score,
        margin: fields.margin,
        store_epoch: fields.store_epoch,
        generation: fields.generation,
        seq: fields.seq,
      },
    };
  }

  throw new Error("MQTT_INVALID_EVENT");
}

export function deviceTestEvent(
  bytes: Buffer,
  device: string,
): DeviceTestEvent {
  const event = parseMqttEvent(bytes, device);
  if (event.type !== "device.test") throw new Error("MQTT_INVALID_EVENT");
  return event;
}

export interface EventAckMessage {
  access?: "granted" | "denied";
  deny_reason?: string;
  v: 1;
  device_id: string;
  event_id: string;
  status: "accepted";
  timestamp: string;
}

export function parseEventAck(bytes: Buffer, device: string): EventAckMessage {
  const keys = ["v", "device_id", "event_id", "status", "timestamp"];
  const value = mqttObjectVariants(
    bytes,
    [keys, [...keys, "access"], [...keys, "access", "deny_reason"]],
    512,
  );
  if (
    "access" in value &&
    !(value.access === "granted" && value.deny_reason == null) &&
    !(
      value.access === "denied" &&
      typeof value.deny_reason === "string" &&
      /^[A-Z_]{1,64}$/.test(value.deny_reason)
    )
  )
    throw new Error("MQTT_INVALID_EVENT_ACK");
  if (
    value.v !== 1 ||
    value.device_id !== device ||
    value.status !== "accepted" ||
    requiredStamp(value.timestamp) === null
  )
    throw new Error("MQTT_INVALID_EVENT_ACK");
  return {
    v: 1,
    device_id: device,
    event_id: eventIdentifier(value.event_id),
    ...(value.access === "granted"
      ? { access: "granted" as const }
      : value.access === "denied"
        ? {
            access: "denied" as const,
            deny_reason: value.deny_reason as string,
          }
        : {}),
    status: "accepted",
    timestamp: value.timestamp as string,
  };
}

export function eventAck(
  device: string,
  event: string,
  at: number,
  decision?: { access: "granted" } | { access: "denied"; deny_reason: string },
): string {
  const payload = JSON.stringify({
    v: 1,
    device_id: identifier(device),
    event_id: eventIdentifier(event),
    status: "accepted",
    timestamp: stamp(at),
    ...decision,
  });
  if (Buffer.byteLength(payload) > 512)
    throw new Error("MQTT_INVALID_EVENT_ACK");
  return payload;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value))
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return (
    "{" +
    keys
      .map((key) => JSON.stringify(key) + ":" + canonicalJson(record[key]))
      .join(",") +
    "}"
  );
}

export function eventPayloadSha256(event: MqttEventMessage): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        boot_id: event.boot_id,
        type: event.type,
        timestamp: event.timestamp,
        payload: event.payload,
      }),
    )
    .digest("hex");
}

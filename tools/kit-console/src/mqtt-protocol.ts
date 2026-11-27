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
export function mqttText(value: unknown): string {
  if (typeof value !== "string") throw new Error("INVALID_TEXT");
  const normalized = value.normalize("NFC");
  if (
    !normalized.trim() ||
    /^[\p{White_Space}\uFEFF]+$/u.test(normalized) ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(normalized) ||
    Array.from(normalized).some(
      (c) => c.length === 1 && /[\ud800-\udfff]/u.test(c),
    ) ||
    Buffer.byteLength(normalized) > 128
  )
    throw new Error("INVALID_TEXT");
  return normalized;
}
export function mqttObject(
  bytes: Buffer,
  keys: string[],
  alternative?: string[],
): Record<string, unknown> {
  if (!bytes.length || bytes.length > 1024)
    throw new Error("MQTT_INVALID_MESSAGE");
  const source = decoder.decode(bytes);
  const value = JSON.parse(source);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![keys, alternative].some(
      (fields) =>
        fields &&
        Object.keys(value).length === fields.length &&
        fields.every((key) => Object.hasOwn(value, key)),
    )
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  const stack: Set<string>[] = [];
  for (const [token, quoted, colon] of source.matchAll(
    /("(?:[^"\\]|\\[\s\S])*")(\s*:)?|[{}\[\]]/gu,
  )) {
    if (token === "{" || token === "[") stack.push(new Set());
    else if (token === "}" || token === "]") stack.pop();
    else if (colon !== undefined) {
      const key = JSON.parse(quoted!);
      if (stack.at(-1)!.has(key)) throw new Error("MQTT_INVALID_MESSAGE");
      stack.at(-1)!.add(key);
    }
  }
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

export interface DeviceTestEvent {
  v: 1;
  event_id: string;
  device_id: string;
  boot_id: string;
  type: "device.test";
  timestamp: string | null;
  payload: { source: "button_short" | "portal" | "uart"; seq: number };
}
export function deviceTestEvent(
  bytes: Buffer,
  device: string,
): DeviceTestEvent {
  const value = mqttObject(bytes, [
    "v",
    "event_id",
    "device_id",
    "boot_id",
    "type",
    "timestamp",
    "payload",
  ]);
  if (
    value.v !== 1 ||
    value.device_id !== device ||
    value.type !== "device.test" ||
    !validStamp(value.timestamp)
  )
    throw new Error("MQTT_INVALID_EVENT");
  identifier(value.event_id);
  identifier(value.boot_id);
  identifier(value.device_id);
  const payload = value.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new Error("MQTT_INVALID_EVENT");
  const fields = payload as Record<string, unknown>;
  if (
    Object.keys(fields).length !== 2 ||
    !Object.hasOwn(fields, "source") ||
    !Object.hasOwn(fields, "seq") ||
    typeof fields.source !== "string" ||
    !["button_short", "portal", "uart"].includes(fields.source) ||
    !Number.isInteger(fields.seq) ||
    Number(fields.seq) < 1 ||
    Number(fields.seq) > 2147483647
  )
    throw new Error("MQTT_INVALID_EVENT");
  return value as unknown as DeviceTestEvent;
}
export function eventAck(device: string, event: string, at: number): string {
  const payload = JSON.stringify({
    v: 1,
    device_id: identifier(device),
    event_id: identifier(event),
    status: "accepted",
    timestamp: stamp(at),
  });
  if (Buffer.byteLength(payload) > 512)
    throw new Error("MQTT_INVALID_EVENT_ACK");
  return payload;
}

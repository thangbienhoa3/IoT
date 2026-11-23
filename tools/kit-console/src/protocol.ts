import { randomBytes, createHash } from "node:crypto";
export const VERSION = 1;
export const MAX_TEXT_BYTES = 128;
export const secret = () => randomBytes(32).toString("hex");
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("INVALID_OBJECT");
  return value as Record<string, unknown>;
}
export function identifier(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(value) ||
    /\s/u.test(value)
  )
    throw new Error("INVALID_ID");
  return value;
}
export function text(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.includes("\0") ||
    Array.from(value).some(
      (c) =>
        c.length === 1 &&
        c.charCodeAt(0) >= 0xd800 &&
        c.charCodeAt(0) <= 0xdfff,
    ) ||
    Buffer.byteLength(value) > MAX_TEXT_BYTES
  )
    throw new Error("INVALID_TEXT");
  return value;
}

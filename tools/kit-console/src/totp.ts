import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const base32Pattern = /^[A-Z2-7]*$/u;
const codePattern = /^[0-9]{6}$/u;
const keyPattern = /^[0-9a-fA-F]{64}$/u;

export const totpPeriodSeconds = 30;
export const totpSecretBytes = 20;
export const totpCiphertextBytes = 12 + totpSecretBytes + 16;

export function generateTotpSecret(): Buffer {
  return randomBytes(totpSecretBytes);
}

export function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += base32Alphabet[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }
  if (bits > 0) out += base32Alphabet[(value << (5 - bits)) & 0x1f];
  return out;
}

export function base32Decode(encoded: string): Buffer {
  if (!base32Pattern.test(encoded)) throw new Error("INVALID_BASE32");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of encoded) {
    const idx = base32Alphabet.indexOf(ch);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / totpPeriodSeconds);
}

function hotp(secret: Uint8Array, counter: number): string {
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(counterBytes).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binCode =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binCode % 1_000_000).padStart(6, "0");
}

export function totp(secret: Uint8Array, nowMs: number): string {
  return hotp(secret, totpStep(nowMs));
}

export function verifyTotp(
  secret: Uint8Array,
  code: unknown,
  nowMs: number,
): number | null {
  if (typeof code !== "string" || !codePattern.test(code)) return null;
  const provided = Buffer.from(code, "ascii");
  const current = totpStep(nowMs);
  let matched: number | null = null;
  for (const delta of [-1, 0, 1]) {
    const candidateStep = current + delta;
    if (candidateStep < 0) continue;
    const expected = Buffer.from(hotp(secret, candidateStep), "ascii");
    if (timingSafeEqual(expected, provided)) matched = candidateStep;
  }
  return matched;
}

export function totpUri(username: string, secret: Uint8Array): string {
  const b32 = base32Encode(secret);
  const label = `Kit%20Console:${encodeURIComponent(username)}`;
  return `otpauth://totp/${label}?secret=${b32}&issuer=Kit%20Console&algorithm=SHA1&digits=6&period=30`;
}

export function parseTotpKey(raw: string | undefined): Buffer {
  if (typeof raw !== "string" || !keyPattern.test(raw))
    throw new Error("INVALID_TOTP_KEY");
  return Buffer.from(raw, "hex");
}

export function encryptTotpSecret(secret: Uint8Array, key: Uint8Array): Buffer {
  if (secret.length !== totpSecretBytes) throw new Error("INVALID_TOTP_SECRET");
  if (key.length !== 32) throw new Error("INVALID_TOTP_KEY");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ciphertext, tag]);
}

export function decryptTotpSecret(
  blob: Uint8Array,
  key: Uint8Array,
): Buffer {
  if (key.length !== 32) throw new Error("INVALID_TOTP_KEY");
  const buf = Buffer.from(blob);
  if (buf.length !== totpCiphertextBytes)
    throw new Error("INVALID_TOTP_SECRET");
  const iv = buf.subarray(0, 12);
  const ciphertext = buf.subarray(12, 12 + totpSecretBytes);
  const tag = buf.subarray(12 + totpSecretBytes, totpCiphertextBytes);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

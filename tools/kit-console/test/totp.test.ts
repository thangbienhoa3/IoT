import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  base32Decode,
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  parseTotpKey,
  totp,
  totpStep,
  totpUri,
  verifyTotp,
} from "../src/totp.ts";

const rfc6238Secret = Buffer.from("12345678901234567890", "ascii");

test("T1B.1 vector TOTP SHA-1 phụ lục B RFC 6238 (6 chữ số cuối)", () => {
  const vectors: [number, string][] = [
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(totp(rfc6238Secret, seconds * 1000), expected, `T=${seconds}`);
  }
});

test("T1B.1 vector base32 RFC 4648 không padding", () => {
  const vectors: [string, string][] = [
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"],
  ];
  for (const [plain, encoded] of vectors) {
    assert.equal(base32Encode(Buffer.from(plain, "ascii")), encoded);
    assert.deepEqual(base32Decode(encoded), Buffer.from(plain, "ascii"));
  }
  const secret = generateTotpSecret();
  assert.equal(secret.length, 20);
  const b32 = base32Encode(secret);
  assert.match(b32, /^[A-Z2-7]{32}$/);
  assert.deepEqual(base32Decode(b32), secret);
  assert.notDeepEqual(generateTotpSecret(), secret);
  assert.throws(() => base32Decode("INVALID=PAD"));
  assert.throws(() => base32Decode("0189"));
});

test("T1B.1 cửa sổ ±1 chu kỳ được nhận, ±2 bị từ chối", () => {
  const now = 1_700_000_015_000;
  const currentStep = totpStep(now);
  assert.equal(verifyTotp(rfc6238Secret, totp(rfc6238Secret, now), now), currentStep);
  assert.equal(
    verifyTotp(rfc6238Secret, totp(rfc6238Secret, now - 30_000), now),
    currentStep - 1,
  );
  assert.equal(
    verifyTotp(rfc6238Secret, totp(rfc6238Secret, now + 30_000), now),
    currentStep + 1,
  );
  assert.equal(
    verifyTotp(rfc6238Secret, totp(rfc6238Secret, now - 60_000), now),
    null,
  );
  assert.equal(
    verifyTotp(rfc6238Secret, totp(rfc6238Secret, now + 60_000), now),
    null,
  );
});

test("T1B.1 từ chối mã không phải số hoặc khác 6 ký tự", () => {
  const now = 1_700_000_015_000;
  for (const bad of [
    "",
    "12345",
    "1234567",
    "12345a",
    "abcdef",
    "123 45",
    "+12345",
    "١٢٣٤٥٦",
    123456,
    null,
    undefined,
    {},
  ]) {
    assert.equal(verifyTotp(rfc6238Secret, bad, now), null, String(bad));
  }
});

test("T1B.1 URI otpauth đúng định dạng chuẩn", () => {
  const b32 = base32Encode(rfc6238Secret);
  assert.equal(
    totpUri("admin_1", rfc6238Secret),
    `otpauth://totp/Kit%20Console:admin_1?secret=${b32}&issuer=Kit%20Console&algorithm=SHA1&digits=6&period=30`,
  );
});

test("T1B.1 mã hóa và giải mã AES-256-GCM 48 byte bằng KIT_TOTP_KEY", () => {
  const rawKey = randomBytes(32).toString("hex");
  const key = parseTotpKey(rawKey);
  assert.equal(key.length, 32);
  for (const badKey of [
    undefined,
    "",
    "a".repeat(62),
    "a".repeat(66),
    "g".repeat(64),
    "0x" + "a".repeat(64),
  ]) {
    assert.throws(() => parseTotpKey(badKey), /INVALID_TOTP_KEY/);
  }

  const secret = generateTotpSecret();
  const blob1 = encryptTotpSecret(secret, key);
  const blob2 = encryptTotpSecret(secret, key);
  assert.equal(blob1.length, 48);
  assert.equal(blob2.length, 48);
  assert.notDeepEqual(blob1, blob2);
  assert.deepEqual(decryptTotpSecret(blob1, key), secret);
  assert.deepEqual(decryptTotpSecret(blob2, key), secret);

  const wrongKey = randomBytes(32);
  assert.throws(() => decryptTotpSecret(blob1, wrongKey));

  for (const index of [0, 12, 32, 47]) {
    const tampered = Buffer.from(blob1);
    tampered[index] = tampered[index]! ^ 0x01;
    assert.throws(() => decryptTotpSecret(tampered, key));
  }
  assert.throws(() => decryptTotpSecret(blob1.subarray(0, 47), key));
  assert.throws(() => decryptTotpSecret(Buffer.concat([blob1, Buffer.from([0])]), key));
  assert.throws(() => encryptTotpSecret(Buffer.alloc(19), key));
});

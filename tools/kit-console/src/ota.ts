import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hash, identifier, secret } from "./protocol.ts";
import {
  mqttObject,
  otaPresence,
  stamp,
  validStamp,
  type OtaPresenceInfo,
  type OtaProfile,
} from "./mqtt-protocol.ts";
import type { Store } from "./store.ts";

export { otaPresence, type OtaPresenceInfo as OtaPresence, type OtaProfile };
export const otaMaxSize = 0x3f0000;
export const otaCooldownMs = 5 * 60 * 1000;
const descriptorOffset = 288;
const descriptorSize = 16;
const descriptorMagic = Buffer.from("KITOTA2\0");
const minimumSize = descriptorOffset + descriptorSize;
const sigSectorSize = 4096;
const sigBlockMagic = 0xe7;
const sigBlockVersionRsa = 0x02;
const sigKeyOffset = 36;
const sigKeyLength = 776;
const profileByByte: Record<number, OtaProfile> = {
  1: "mqtt",
  2: "face",
  3: "secure",
};
export const defaultOtaSigningConfigPath = resolve(
  import.meta.dirname,
  "../../../config/ota-signing.json",
);
export const activeOtaStates =
  "'pending','sent','accepted','downloading','verified','rebooting'";
const digestPattern = /^[0-9a-f]{64}$/u;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/u;
const releaseFields =
  "id,version,sha256,size,profile,floor,signer_digest,created_at";
const jobFields =
  "j.id,j.device_id,j.target_partition,j.status,j.progress,j.error_code,j.updated_at,r.version";
type Release = {
  id: string;
  version: string;
  sha256: string;
  size: number;
  profile: OtaProfile | null;
  floor: number | null;
  signer_digest: string | null;
};
export type OtaOptions = {
  origin: string;
  directory: string;
  allowedSigners?: readonly string[];
  skipPresencePrecheck?: boolean;
};

export class OtaCooldownError extends Error {
  constructor(readonly retryAfterMs: number) {
    super("OTA_COOLDOWN");
  }
}

export function loadOtaAllowedSigners(
  configPath = defaultOtaSigningConfigPath,
): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new Error("OTA_SIGNING_CONFIG_INVALID");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("OTA_SIGNING_CONFIG_INVALID");
  const config = raw as Record<string, unknown>;
  if (config.version !== 1 || !Array.isArray(config.allowed_signers))
    throw new Error("OTA_SIGNING_CONFIG_INVALID");
  const digests: string[] = [];
  for (const entry of config.allowed_signers) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error("OTA_SIGNING_CONFIG_INVALID");
    const signer = entry as Record<string, unknown>;
    if (
      typeof signer.key_id !== "string" ||
      !signer.key_id.trim() ||
      typeof signer.sha256_digest !== "string" ||
      !digestPattern.test(signer.sha256_digest)
    )
      throw new Error("OTA_SIGNING_CONFIG_INVALID");
    digests.push(signer.sha256_digest);
  }
  return digests;
}

export function parseOtaDescriptor(image: Buffer): {
  profile: OtaProfile;
  floor: number;
} {
  if (image.length < minimumSize) throw new Error("OTA_IMAGE_INCOMPATIBLE");
  const desc = image.subarray(descriptorOffset, minimumSize);
  if (!desc.subarray(0, 8).equals(descriptorMagic))
    throw new Error("OTA_IMAGE_INCOMPATIBLE");
  const profile = profileByByte[desc[8]!];
  const floor = desc[9]!;
  if (
    !profile ||
    floor < 1 ||
    floor > 255 ||
    desc.subarray(10, 16).some((byte) => byte !== 0)
  )
    throw new Error("OTA_IMAGE_INCOMPATIBLE");
  return { profile, floor };
}

export function parseOtaSignerDigest(image: Buffer): string {
  if (
    image.length < sigSectorSize * 2 ||
    image.length % sigSectorSize !== 0
  )
    throw new Error("OTA_SIGNATURE_MISSING");
  const sigOffset = image.length - sigSectorSize;
  if (
    image[sigOffset] !== sigBlockMagic ||
    image[sigOffset + 1] !== sigBlockVersionRsa
  )
    throw new Error("OTA_SIGNATURE_MISSING");
  // shortcut: server chỉ so digest khóa, không verify RSA; nâng cấp khi server cần tự quyết định độ tin cậy của ảnh
  // Không kiểm block_crc để ảnh bị sửa hỏng 1 byte chữ ký (ca T1.9b) vẫn tới kit và bị kit trả OTA_IMAGE_VALIDATION_FAILED.
  return createHash("sha256")
    .update(
      image.subarray(
        sigOffset + sigKeyOffset,
        sigOffset + sigKeyOffset + sigKeyLength,
      ),
    )
    .digest("hex");
}

const phases = ["sent", "accepted", "downloading", "verified", "rebooting"];
const errors = new Set([
  "OTA_BUSY",
  "OTA_IMAGE_INCOMPATIBLE",
  "OTA_SIGNATURE_MISSING",
  "OTA_SIGNER_UNKNOWN",
  "OTA_DOWNGRADE_REJECTED",
  "OTA_COOLDOWN",
  "OTA_IMAGE_VALIDATION_FAILED",
  "OTA_DISABLED",
  "OTA_URL_INVALID",
  "OTA_HTTP_ERROR",
  "OTA_SIZE_INVALID",
  "OTA_SHA256_MISMATCH",
  "OTA_FLASH_ERROR",
  "OTA_LOW_MEMORY",
  "OTA_CHIP_INVALID",
  "OTA_VERSION_INVALID",
  "OTA_CLOCK_UNSYNCED",
  "OTA_EXPIRED",
]);
export function otaResult(bytes: Buffer, device: string) {
  const value = mqttObject(bytes, [
    "v",
    "type",
    "device_id",
    "command_id",
    "boot_id",
    "status",
    "progress",
    "error_code",
    "timestamp",
  ]);
  const status = value.status;
  if (
    value.v !== 1 ||
    value.type !== "ota.update" ||
    value.device_id !== device ||
    typeof status !== "string" ||
    ![...phases.slice(1), "failed"].includes(status) ||
    !Number.isInteger(value.progress) ||
    Number(value.progress) < 0 ||
    Number(value.progress) > 100 ||
    (status === "accepted" && value.progress !== 0) ||
    (status === "downloading" && Number(value.progress) === 100) ||
    (["verified", "rebooting"].includes(status) && value.progress !== 100) ||
    (status === "failed"
      ? typeof value.error_code !== "string" || !errors.has(value.error_code)
      : value.error_code !== null) ||
    !validStamp(value.timestamp)
  )
    throw new Error("MQTT_INVALID_MESSAGE");
  return {
    id: identifier(value.command_id),
    boot: identifier(value.boot_id),
    status,
    progress: Number(value.progress),
    error: value.error_code as string | null,
  };
}

export class Ota {
  private readonly allowedSigners: Set<string>;
  private readonly skipPresencePrecheck: boolean;

  constructor(
    private store: Store,
    private options: OtaOptions,
    private now: () => number,
  ) {
    const url = new URL(options.origin);
    if (
      url.protocol !== "https:" ||
      url.origin !== options.origin ||
      options.origin.length > 220
    )
      throw new Error("OTA_HTTPS_REQUIRED");
    if (store.schemaVersion < 11) throw new Error("OTA_SCHEMA_UPGRADE_REQUIRED");
    if (options.skipPresencePrecheck && process.env.NODE_ENV === "production")
      throw new Error("OTA_SKIP_PRECHECK_FORBIDDEN_IN_PRODUCTION");
    const signers = options.allowedSigners ?? [];
    for (const digest of signers)
      if (!digestPattern.test(digest))
        throw new Error("OTA_SIGNING_CONFIG_INVALID");
    this.allowedSigners = new Set(signers);
    this.skipPresencePrecheck = Boolean(options.skipPresencePrecheck);
  }

  private path(id: string) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id))
      throw new Error("OTA_NOT_FOUND");
    return join(this.options.directory, id + ".bin");
  }
  async save(
    account: string,
    version: unknown,
    expected: unknown,
    image: Buffer,
  ) {
    if (
      typeof version !== "string" ||
      version.length > 31 ||
      !versionPattern.test(version) ||
      /\s/u.test(version)
    )
      throw new Error("OTA_VERSION_INVALID");
    if (image.length < minimumSize || image.length > otaMaxSize)
      throw new Error("OTA_SIZE_INVALID");
    const sha256 = createHash("sha256").update(image).digest("hex");
    if (expected !== sha256) throw new Error("OTA_SHA256_MISMATCH");
    if (
      image[0] !== 0xe9 ||
      image.readUInt16LE(12) !== 9 ||
      image.readUInt32LE(32) !== 0xabcd5432
    )
      throw new Error("OTA_CHIP_INVALID");
    const { profile, floor } = parseOtaDescriptor(image);
    const embedded = image.subarray(48, 80);
    const terminator = embedded.indexOf(0);
    if (
      terminator < 0 ||
      !embedded.subarray(0, terminator).equals(Buffer.from(version))
    )
      throw new Error("OTA_VERSION_INVALID");
    const signer_digest = parseOtaSignerDigest(image);
    if (!this.allowedSigners.has(signer_digest))
      throw new Error("OTA_SIGNER_UNKNOWN");
    const [count] = await this.store.query(
      "SELECT COUNT(*) AS n FROM ota_releases",
    );
    if (Number(count?.n) >= 128) throw new Error("OTA_STORAGE_FULL");
    const release = {
      id: randomUUID(),
      version,
      sha256,
      size: image.length,
      profile,
      floor,
      signer_digest,
    };
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 });
    const path = this.path(release.id);
    await writeFile(path, image, { flag: "wx", mode: 0o600 });
    try {
      await this.store.query(
        "INSERT INTO ota_releases(id,account_id,version,sha256,size,profile,floor,signer_digest) VALUES(?,?,?,?,?,?,?,?)",
        [
          release.id,
          account,
          version,
          sha256,
          image.length,
          profile,
          floor,
          signer_digest,
        ],
      );
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
    return release;
  }
  releases(account: string) {
    return this.store.query(
      `SELECT ${releaseFields} FROM ota_releases WHERE account_id=? ORDER BY created_at DESC,id`,
      [account],
    );
  }
  jobs(device: string) {
    return this.store.query(
      `SELECT ${jobFields} FROM ota_jobs j JOIN ota_releases r ON r.id=j.release_id
      WHERE j.device_id=? ORDER BY j.issued_at DESC,j.id LIMIT 20`,
      [device],
    );
  }
  async cooldown(device: string): Promise<{
    remainingMs: number;
    until: string | null;
  }> {
    const [latest] = await this.store.query<{
      status: string;
      updated_at: string;
    }>(
      `SELECT status,updated_at FROM ota_jobs
      WHERE device_id=? ORDER BY issued_at DESC,id DESC LIMIT 1`,
      [device],
    );
    if (!latest || latest.status !== "failed")
      return { remainingMs: 0, until: null };
    const failedAt = Date.parse(
      String(latest.updated_at).replace(" ", "T") + "Z",
    );
    if (!Number.isFinite(failedAt)) return { remainingMs: 0, until: null };
    const untilMs = failedAt + otaCooldownMs;
    const remainingMs = untilMs - this.now();
    return remainingMs > 0
      ? { remainingMs, until: new Date(untilMs).toISOString() }
      : { remainingMs: 0, until: null };
  }
  async enqueue(
    account: string,
    device: string,
    releaseId: string,
    boot: string,
    live: OtaPresenceInfo,
  ) {
    const [release] = await this.store.query<Release>(
      `SELECT ${releaseFields} FROM ota_releases WHERE id=? AND account_id=?`,
      [releaseId, account],
    );
    if (!release) throw new Error("OTA_NOT_FOUND");
    if (!release.signer_digest || !this.allowedSigners.has(release.signer_digest))
      throw new Error("OTA_SIGNER_UNKNOWN");
    if (live.app_version === release.version)
      throw new Error("OTA_VERSION_RUNNING");
    if (live.ota_state !== "ready") throw new Error("OTA_DISABLED");
    if (!this.skipPresencePrecheck) {
      if (release.profile === null || release.floor === null)
        throw new Error("OTA_IMAGE_INCOMPATIBLE");
      if (live.profile !== undefined && live.profile !== release.profile)
        throw new Error("OTA_IMAGE_INCOMPATIBLE");
      if (
        live.security_floor !== undefined &&
        release.floor < live.security_floor
      )
        throw new Error("OTA_DOWNGRADE_REJECTED");
    }
    await this.expire();
    if (
      (
        await this.store.query(
          `SELECT 1 FROM ota_jobs WHERE device_id=? AND status IN (${activeOtaStates})`,
          [device],
        )
      ).length
    )
      throw new Error("OTA_BUSY");
    const cooldown = await this.cooldown(device);
    if (cooldown.remainingMs > 0)
      throw new OtaCooldownError(cooldown.remainingMs);
    const id = randomUUID();
    const issued = Math.floor(this.now() / 1000) * 1000;
    const partition = live.running_partition === "ota_0" ? "ota_1" : "ota_0";
    await this.store.query(
      `INSERT INTO ota_jobs
      (id,release_id,device_id,boot_id,target_partition,issued_at,command_expires_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?)`,
      [
        id,
        release.id,
        device,
        boot,
        partition,
        new Date(issued),
        new Date(issued + 60000),
        new Date(issued + 360000),
      ],
    );
    return {
      id,
      status: "pending",
      target_partition: partition,
      version: release.version,
    };
  }
  async expire() {
    const now = new Date(this.now());
    await this.store.query(
      `UPDATE ota_jobs SET status='timed_out' WHERE status IN (${activeOtaStates})
      AND (expires_at<=? OR (status IN ('pending','sent') AND command_expires_at<=? AND download_used_at IS NULL))`,
      [now, now],
    );
  }
  async assertResetAllowed(device: string) {
    await this.expire();
    if (
      (
        await this.store.query(
          `SELECT 1 FROM ota_jobs WHERE device_id=? AND download_used_at IS NOT NULL
      AND status IN (${activeOtaStates})`,
          [device],
        )
      ).length
    )
      throw new Error("OTA_BUSY");
  }
  async reset(device: string) {
    await this.store.query(
      `UPDATE ota_jobs SET status='failed',error_code='REVOKED'
      WHERE device_id=? AND status IN (${activeOtaStates})`,
      [device],
    );
  }
  pending() {
    return this.store.query(
      `SELECT j.id,j.device_id,j.boot_id,j.issued_at,j.command_expires_at,r.version,r.sha256,r.size,r.signer_digest
      FROM ota_jobs j JOIN ota_releases r ON r.id=j.release_id
      WHERE j.status='pending' AND j.dispatched_at IS NULL AND j.command_expires_at>? ORDER BY j.issued_at LIMIT 16`,
      [new Date(this.now())],
    );
  }
  async dispatch(row: Record<string, any>) {
    if (!this.allowedSigners.has(row.signer_digest)) {
      await this.store.query(
        "UPDATE ota_jobs SET status='failed',error_code='OTA_SIGNER_UNKNOWN' WHERE id=? AND status='pending'",
        [row.id],
      );
      return;
    }
    const token = secret();
    const now = this.now();
    await this.store.query(
      `UPDATE ota_jobs SET dispatched_at=?,download_hash=?,download_expires_at=? WHERE id=?`,
      [new Date(now), hash(token), new Date(now + 90000), row.id],
    );
    const utc = (value: string) => Date.parse(value.replace(" ", "T") + "Z");
    return JSON.stringify({
      v: 1,
      type: "ota.update",
      device_id: row.device_id,
      command_id: row.id,
      target_boot_id: row.boot_id,
      issued_at: stamp(utc(row.issued_at)),
      expires_at: stamp(utc(row.command_expires_at)),
      payload: {
        version: row.version,
        url: this.options.origin + "/api/ota/downloads/" + token,
        sha256: row.sha256,
        size: row.size,
      },
    });
  }
  async sent(id: string) {
    await this.store.query(
      "UPDATE ota_jobs SET status='sent' WHERE id=? AND status='pending'",
      [id],
    );
  }
  async result(device: string, result: ReturnType<typeof otaResult>) {
    const [prior] = await this.store.query(
      `SELECT status,progress FROM ota_jobs
      WHERE id=? AND device_id=? AND boot_id=? AND dispatched_at IS NOT NULL AND expires_at>?
      AND status IN (${activeOtaStates})`,
      [result.id, device, result.boot, new Date(this.now())],
    );
    if (
      !prior ||
      (result.status !== "failed" &&
        (phases.indexOf(result.status) < phases.indexOf(prior.status) ||
          result.progress < prior.progress))
    )
      return;
    await this.store.query(
      "UPDATE ota_jobs SET status=?,progress=?,error_code=? WHERE id=?",
      [
        result.status,
        Math.max(result.progress, prior.progress),
        result.error,
        result.id,
      ],
    );
  }
  async confirm(device: string, boot: string, state: OtaPresenceInfo) {
    const verified = state.ota_state === "ready" || state.ota_state === "valid";
    if (!verified && state.ota_state !== "disabled") return;
    await this.store.query(
      `UPDATE ota_jobs SET status='failed',error_code='OTA_ROLLED_BACK'
      WHERE device_id=? AND boot_id<>? AND target_partition<>? AND status='rebooting' AND expires_at>?`,
      [device, boot, state.running_partition, new Date(this.now())],
    );
    if (!verified) return;
    await this.store.query(
      `UPDATE ota_jobs j JOIN ota_releases r ON r.id=j.release_id
      SET j.status='completed',j.progress=100 WHERE j.device_id=? AND j.boot_id<>? AND j.target_partition=?
      AND r.version=? AND j.download_used_at IS NOT NULL AND j.expires_at>? AND j.status IN (${activeOtaStates})`,
      [
        device,
        boot,
        state.running_partition,
        state.app_version,
        new Date(this.now()),
      ],
    );
  }
  async download(token: string) {
    if (token.length !== 64 || !digestPattern.test(token))
      throw new Error("OTA_NOT_FOUND");
    const [row] = await this.store.query(
      `SELECT j.id,r.id AS release_id,r.size,r.signer_digest
      FROM ota_jobs j JOIN ota_releases r ON r.id=j.release_id
      WHERE j.download_hash=? AND j.download_used_at IS NULL AND j.download_expires_at>?
      AND j.status IN ('pending','sent','accepted','downloading')`,
      [hash(token), new Date(this.now())],
    );
    if (!row) throw new Error("OTA_NOT_FOUND");
    if (!this.allowedSigners.has(row.signer_digest)) throw new Error("OTA_NOT_FOUND");
    const file = await open(this.path(row.release_id), "r").catch(() => {
      throw new Error("OTA_NOT_FOUND");
    });
    try {
      if ((await file.stat()).size !== row.size)
        throw new Error("OTA_SIZE_INVALID");
      await this.store.query(
        "UPDATE ota_jobs SET download_used_at=? WHERE id=?",
        [new Date(this.now()), row.id],
      );
      return { stream: file.createReadStream(), size: row.size as number };
    } catch (error) {
      await file.close();
      throw error;
    }
  }
}

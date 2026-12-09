import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hash, identifier, secret } from "./protocol.ts";
import { mqttObject, stamp, validStamp } from "./mqtt-protocol.ts";
import type { Store } from "./store.ts";

export const otaMaxSize = 0x3f0000;
const descriptorOffset = 288;
const otaDescriptor = Buffer.from("KITOTA-MQTT-RB1\0");
const minimumSize = descriptorOffset + otaDescriptor.length;
export const activeOtaStates =
  "'pending','sent','accepted','downloading','verified','rebooting'";
const digestPattern = /^[0-9a-f]{64}$/u;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/u;
const releaseFields = "id,version,sha256,size,created_at";
const jobFields =
  "j.id,j.device_id,j.target_partition,j.status,j.progress,j.error_code,j.updated_at,r.version";
type Release = { id: string; version: string; sha256: string; size: number };
export type OtaPresence = {
  running_partition: "ota_0" | "ota_1";
  app_version: string;
  ota_state: "disabled" | "valid" | "ready" | "pending_verify" | "busy";
};
export type OtaOptions = { origin: string; directory: string };

export function otaPresence(value: Record<string, unknown>): OtaPresence {
  const { running_partition, app_version, ota_state } = value;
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
  return { running_partition, app_version, ota_state } as OtaPresence;
}
const phases = ["sent", "accepted", "downloading", "verified", "rebooting"];
const errors = new Set([
  "OTA_BUSY",
  "OTA_IMAGE_INCOMPATIBLE",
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
    if (store.schemaVersion < 5) throw new Error("OTA_SCHEMA_UPGRADE_REQUIRED");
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
    if (!image.subarray(descriptorOffset, minimumSize).equals(otaDescriptor))
      throw new Error("OTA_IMAGE_INCOMPATIBLE");
    const embedded = image.subarray(48, 80);
    const terminator = embedded.indexOf(0);
    if (
      terminator < 0 ||
      !embedded.subarray(0, terminator).equals(Buffer.from(version))
    )
      throw new Error("OTA_VERSION_INVALID");
    const [count] = await this.store.query(
      "SELECT COUNT(*) AS n FROM ota_releases",
    );
    if (Number(count?.n) >= 128) throw new Error("OTA_STORAGE_FULL");
    const release = { id: randomUUID(), version, sha256, size: image.length };
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 });
    const path = this.path(release.id);
    await writeFile(path, image, { flag: "wx", mode: 0o600 });
    try {
      await this.store.query(
        "INSERT INTO ota_releases(id,account_id,version,sha256,size) VALUES(?,?,?,?,?)",
        [release.id, account, version, sha256, image.length],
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
  async enqueue(
    account: string,
    device: string,
    releaseId: string,
    boot: string,
    live: OtaPresence,
  ) {
    const [release] = await this.store.query<Release>(
      `SELECT ${releaseFields} FROM ota_releases WHERE id=? AND account_id=?`,
      [releaseId, account],
    );
    if (!release) throw new Error("OTA_NOT_FOUND");
    if (live.app_version === release.version)
      throw new Error("OTA_VERSION_RUNNING");
    if (live.ota_state !== "ready") throw new Error("OTA_DISABLED");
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
      `SELECT j.id,j.device_id,j.boot_id,j.issued_at,j.command_expires_at,r.version,r.sha256,r.size
      FROM ota_jobs j JOIN ota_releases r ON r.id=j.release_id
      WHERE j.status='pending' AND j.dispatched_at IS NULL AND j.command_expires_at>? ORDER BY j.issued_at LIMIT 16`,
      [new Date(this.now())],
    );
  }
  async dispatch(row: Record<string, any>) {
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
  async confirm(device: string, boot: string, state: OtaPresence) {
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
      `SELECT j.id,r.id AS release_id,r.size
      FROM ota_jobs j JOIN ota_releases r ON r.id=j.release_id
      WHERE j.download_hash=? AND j.download_used_at IS NULL AND j.download_expires_at>?
      AND j.status IN ('pending','sent','accepted','downloading')`,
      [hash(token), new Date(this.now())],
    );
    if (!row) throw new Error("OTA_NOT_FOUND");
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

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import mariadb from "mariadb";
import { databaseConfig } from "../src/db-config.ts";
import { parsePresenceMessage } from "../src/mqtt-protocol.ts";
import {
  loadOtaAllowedSigners,
  otaMaxSize,
  otaPresence,
  otaResult,
  parseOtaDescriptor,
  parseOtaSignerDigest,
} from "../src/ota.ts";
import { hash } from "../src/protocol.ts";
import { createServer } from "../src/server.ts";
import { login, ownDevice, seedAccount } from "./admin-fixture.ts";
import { ownerUrl, testDatabase } from "./database.ts";
import { testBroker } from "./mqtt-broker.ts";

const releasesPath = "/api/admin/ota/releases";
const otaPath = "/api/admin/devices/ota-kit/ota";
const origin = "https://kit.example.test";
const fixtureDate = Date.parse("2026-11-24T10:00:00Z");
function buildUnsignedImage(
  version = "0.2.0",
  profile: 1 | 2 | 3 = 1,
  floor = 1,
  size = 4096,
): Buffer {
  const buf = Buffer.alloc(size, 0xff);
  buf[0] = 0xe9;
  buf.writeUInt16LE(9, 12);
  buf.writeUInt32LE(0xabcd5432, 32);
  buf.fill(0, 48, 80);
  buf.write(version, 48);
  buf.fill(0, 288, 304);
  buf.write("KITOTA2\0", 288, "ascii");
  buf[296] = profile;
  buf[297] = floor;
  return buf;
}

function signSyntheticImage(
  unsigned: Buffer,
  keyMaterial: Buffer = randomBytes(776),
): { image: Buffer; sha256: string; signerDigest: string } {
  assert.equal(keyMaterial.length, 776);
  const pad = (4096 - (unsigned.length % 4096)) % 4096;
  const padded = Buffer.concat([unsigned, Buffer.alloc(pad, 0xff)]);
  const sector = Buffer.alloc(4096, 0xff);
  sector.fill(0, 0, 1216);
  sector[0] = 0xe7;
  sector[1] = 0x02;
  createHash("sha256").update(padded).digest().copy(sector, 4);
  keyMaterial.copy(sector, 36);
  randomBytes(384).copy(sector, 812);
  const image = Buffer.concat([padded, sector]);
  const sha256 = createHash("sha256").update(image).digest("hex");
  const signerDigest = createHash("sha256").update(keyMaterial).digest("hex");
  return { image, sha256, signerDigest };
}

const allowedKey = Buffer.alloc(776, 0x11);
const unknownKey = Buffer.alloc(776, 0x22);
const defaultSigned = signSyntheticImage(
  buildUnsignedImage("0.2.0", 1, 1),
  allowedKey,
);
const image = defaultSigned.image;
const digest = defaultSigned.sha256;
const allowedDigest = defaultSigned.signerDigest;

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await delay(20);
  }
  assert.fail("Quá hạn chờ trạng thái OTA");
}
async function fixture(
  t: TestContext,
  opts: {
    allowedSigners?: readonly string[];
    skipPresencePrecheck?: boolean;
    now?: number;
  } = {},
) {
  let now = opts.now ?? fixtureDate;
  const broker = await testBroker();
  t.after(() => broker.close());
  const directory = await mkdtemp(join(tmpdir(), "kit-ota-release-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = await testDatabase(async (db) => {
    await seedAccount(db);
    await seedAccount(db, "other_admin");
    await db.execute(
      "INSERT INTO devices(id,name,token_hash,paired) VALUES('ota-kit','Kit thử',?,1)",
      [hash("synthetic-device")],
    );
    const [{ id }] = await db.query(
      "SELECT id FROM admin_accounts WHERE username='test_admin'",
    );
    await ownDevice(db, id, "ota-kit");
  });
  const { app, service } = await createServer({
    database,
    origin,
    now: () => now,
    mqtt: {
      host: "localhost",
      port: broker.port,
      ca: broker.ca,
      clientId: "backend-worker-1",
      username: "synthetic-ota",
      password: "synthetic-ota-only",
    },
    ota: {
      directory,
      origin,
      allowedSigners: opts.allowedSigners ?? [allowedDigest],
      skipPresencePrecheck: opts.skipPresencePrecheck,
    },
  });
  t.after(() => app.close());
  const owner = await login(app, "test_admin", { now });
  const other = await login(app, "other_admin", { now });
  const upload = (
    payload = image,
    headers: Record<string, string> = owner.headers,
    sha256 = digest,
    version = "0.2.0",
  ) =>
    app.inject({
      method: "POST",
      url: releasesPath,
      headers: {
        ...headers,
        "content-type": "application/octet-stream",
        "x-firmware-version": version,
        "x-firmware-sha256": sha256,
      },
      payload,
    });
  const publishPresence = (
    boot: string,
    partition = "ota_0",
    version = "0.1.0",
    state = "ready",
    retain = false,
    extra: { profile?: "mqtt" | "face" | "secure"; security_floor?: number } = {},
  ) =>
    broker.publish(
      "door/v1/devices/ota-kit/presence",
      {
        v: 1,
        device_id: "ota-kit",
        boot_id: boot,
        status: "online",
        timestamp: null,
        running_partition: partition,
        app_version: version,
        ota_state: state,
        ...extra,
      },
      retain,
    );
  const publishResult = (
    id: string,
    status: string,
    progress: number,
    boot = "boot-before",
    errorCode: string | null = null,
  ) =>
    broker.publish("door/v1/devices/ota-kit/results", {
      v: 1,
      type: "ota.update",
      device_id: "ota-kit",
      boot_id: boot,
      command_id: id,
      status,
      progress,
      error_code: errorCode,
      timestamp: null,
    });
  const activate = (
    release_id: string,
    headers: Record<string, string> = owner.headers,
  ) =>
    app.inject({
      method: "POST",
      url: otaPath,
      headers,
      payload: { release_id },
    });
  const otaState = async () =>
    (await app.inject({ url: otaPath, headers: owner.headers })).json();
  const job = async () => (await otaState()).jobs[0];
  await until(broker.backendReady);
  return {
    app,
    service,
    broker,
    database,
    owner,
    other,
    directory,
    upload,
    activate,
    otaState,
    job,
    publishPresence,
    publishResult,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("Descriptor v2, espsecure.py digest thật, loader cấu hình và mã lỗi mới", async (t) => {
  assert.deepEqual(parseOtaDescriptor(buildUnsignedImage("0.2.0", 3, 2, 304)), {
    profile: "secure",
    floor: 2,
  });
  const v1 = Buffer.alloc(384);
  v1.write("KITOTA-MQTT-RB1\0", 288);
  assert.throws(() => parseOtaDescriptor(v1), /OTA_IMAGE_INCOMPATIBLE/);
  for (const mutate of [
    (b: Buffer) => b.write("KITOTA3\0", 288),
    (b: Buffer) => {
      b[296] = 0;
    },
    (b: Buffer) => {
      b[296] = 4;
    },
    (b: Buffer) => {
      b[297] = 0;
    },
    (b: Buffer) => {
      b[298] = 1;
    },
  ]) {
    const bad = buildUnsignedImage("0.2.0", 1, 1, 304);
    mutate(bad);
    assert.throws(() => parseOtaDescriptor(bad), /OTA_IMAGE_INCOMPATIBLE/);
  }

  for (const code of [
    "OTA_IMAGE_INCOMPATIBLE",
    "OTA_SIGNATURE_MISSING",
    "OTA_SIGNER_UNKNOWN",
    "OTA_DOWNGRADE_REJECTED",
    "OTA_COOLDOWN",
    "OTA_IMAGE_VALIDATION_FAILED",
  ]) {
    const parsed = otaResult(
      Buffer.from(
        JSON.stringify({
          v: 1,
          type: "ota.update",
          device_id: "ota-kit",
          command_id: "cmd-1",
          boot_id: "boot-1",
          status: "failed",
          progress: 10,
          error_code: code,
          timestamp: null,
        }),
      ),
      "ota-kit",
    );
    assert.equal(parsed.error, code);
  }

  const presenceLegacy = parsePresenceMessage(
    Buffer.from(
      JSON.stringify({
        v: 1,
        device_id: "ota-kit",
        boot_id: "b1",
        status: "online",
        timestamp: null,
        running_partition: "ota_0",
        app_version: "0.1.0",
        ota_state: "ready",
      }),
    ),
    "ota-kit",
  );
  assert.equal(presenceLegacy.ota?.profile, undefined);
  assert.equal(presenceLegacy.ota?.security_floor, undefined);

  const presenceV2 = parsePresenceMessage(
    Buffer.from(
      JSON.stringify({
        v: 1,
        device_id: "ota-kit",
        boot_id: "b1",
        status: "online",
        timestamp: null,
        running_partition: "ota_1",
        app_version: "0.3.0",
        ota_state: "ready",
        profile: "secure",
        security_floor: 2,
      }),
    ),
    "ota-kit",
  );
  assert.equal(presenceV2.ota?.profile, "secure");
  assert.equal(presenceV2.ota?.security_floor, 2);
  assert.throws(
    () =>
      otaPresence({
        running_partition: "ota_0",
        app_version: "0.3.0",
        ota_state: "ready",
        profile: "secure",
      }),
    /MQTT_INVALID_MESSAGE/,
  );
  assert.throws(
    () =>
      otaPresence({
        running_partition: "ota_0",
        app_version: "0.3.0",
        ota_state: "ready",
        profile: "unknown",
        security_floor: 1,
      }),
    /MQTT_INVALID_MESSAGE/,
  );
  assert.throws(
    () =>
      otaPresence({
        running_partition: "ota_0",
        app_version: "0.3.0",
        ota_state: "ready",
        profile: "mqtt",
        security_floor: 0,
      }),
    /MQTT_INVALID_MESSAGE/,
  );

  const tempDir = await mkdtemp(join(tmpdir(), "kit-ota-espsecure-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const validConfig = join(tempDir, "ota-signing.json");
  await writeFile(
    validConfig,
    JSON.stringify({
      version: 1,
      allowed_signers: [{ key_id: "test-1", sha256_digest: allowedDigest }],
    }),
  );
  assert.deepEqual(loadOtaAllowedSigners(validConfig), [allowedDigest]);
  const badConfig = join(tempDir, "bad-signing.json");
  await writeFile(
    badConfig,
    JSON.stringify({
      version: 1,
      allowed_signers: [{ key_id: "test-1", sha256_digest: "NOT-HEX" }],
    }),
  );
  assert.throws(() => loadOtaAllowedSigners(badConfig), /OTA_SIGNING_CONFIG_INVALID/);

  // Đối chiếu byte-for-byte với espsecure.py digest_sbv2_public_key thật bằng khóa RSA-3072 tạm.
  const espsecure = "espsecure.py";
  const keyPath = join(tempDir, "tmp-rsa3072.pem");
  const digestPath = join(tempDir, "tmp-digest.bin");
  const unsignedPath = join(tempDir, "unsigned.bin");
  const signedPath = join(tempDir, "signed.bin");
  execFileSync(espsecure, [
    "generate_signing_key",
    "--version",
    "2",
    "--scheme",
    "rsa3072",
    keyPath,
  ]);
  execFileSync(espsecure, [
    "digest_sbv2_public_key",
    "--keyfile",
    keyPath,
    "--output",
    digestPath,
  ]);
  await writeFile(unsignedPath, buildUnsignedImage("0.2.0", 3, 2, 4096));
  execFileSync(espsecure, [
    "sign_data",
    "--version",
    "2",
    "--keyfile",
    keyPath,
    "--output",
    signedPath,
    unsignedPath,
  ]);
  const realDigest = readFileSync(digestPath).toString("hex");
  const realSigned = readFileSync(signedPath);
  assert.equal(parseOtaSignerDigest(realSigned), realDigest);
  // Ca T1.9(b): sửa 1 byte trong vùng chữ ký RSA-PSS vẫn qua bước đọc digest phía server.
  const corruptedSig = Buffer.from(realSigned);
  corruptedSig[corruptedSig.length - 4096 + 812]! ^= 0x01;
  assert.equal(parseOtaSignerDigest(corruptedSig), realDigest);
});

test("OTA upload kiểm tra phiên, CSRF, origin, SHA-256, chip, descriptor v2 và chữ ký SBv2", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.upload(image, {})).statusCode, 401);
  assert.equal(
    (await f.upload(image, { cookie: f.owner.headers.cookie })).json().error,
    "CSRF_INVALID",
  );
  assert.equal(
    (
      await f.upload(image, {
        ...f.owner.headers,
        origin: "https://other.example.test",
      })
    ).json().error,
    "ORIGIN_INVALID",
  );
  const wrongHash = await f.upload(image, f.owner.headers, "0".repeat(64));
  assert.equal(wrongHash.statusCode, 400);
  assert.equal(wrongHash.json().error, "OTA_SHA256_MISMATCH");
  const big = await f.upload(Buffer.alloc(otaMaxSize + 1));
  assert.equal(big.statusCode, 413);
  assert.equal(big.json().error, "OTA_SIZE_INVALID");
  const wrongChip = Buffer.from(image);
  wrongChip[12] = 0;
  assert.equal(
    (
      await f.upload(
        wrongChip,
        f.owner.headers,
        createHash("sha256").update(wrongChip).digest("hex"),
      )
    ).json().error,
    "OTA_CHIP_INVALID",
  );
  assert.equal(
    (await f.upload(image, f.owner.headers, digest, "0.3.0")).json().error,
    "OTA_VERSION_INVALID",
  );
  const v1Image = Buffer.from(image);
  v1Image.fill(0, 288, 304);
  v1Image.write("KITOTA-MQTT-RB1", 288);
  assert.equal(
    (
      await f.upload(
        v1Image,
        f.owner.headers,
        createHash("sha256").update(v1Image).digest("hex"),
      )
    ).json().error,
    "OTA_IMAGE_INCOMPATIBLE",
  );
  const noDescriptor = Buffer.from(image);
  noDescriptor.fill(0, 288, 304);
  assert.equal(
    (
      await f.upload(
        noDescriptor,
        f.owner.headers,
        createHash("sha256").update(noDescriptor).digest("hex"),
      )
    ).json().error,
    "OTA_IMAGE_INCOMPATIBLE",
  );
  const unsigned = buildUnsignedImage("0.2.0", 1, 1, 4096);
  assert.equal(
    (
      await f.upload(
        unsigned,
        f.owner.headers,
        createHash("sha256").update(unsigned).digest("hex"),
      )
    ).json().error,
    "OTA_SIGNATURE_MISSING",
  );
  const badMagicSig = Buffer.from(image);
  badMagicSig[badMagicSig.length - 4096] = 0x00;
  assert.equal(
    (
      await f.upload(
        badMagicSig,
        f.owner.headers,
        createHash("sha256").update(badMagicSig).digest("hex"),
      )
    ).json().error,
    "OTA_SIGNATURE_MISSING",
  );
  const unknownSigned = signSyntheticImage(
    buildUnsignedImage("0.2.0", 1, 1),
    unknownKey,
  );
  assert.equal(
    (
      await f.upload(
        unknownSigned.image,
        f.owner.headers,
        unknownSigned.sha256,
      )
    ).json().error,
    "OTA_SIGNER_UNKNOWN",
  );
  assert.deepEqual(await readdir(f.directory), []);

  const saved = await f.upload();
  assert.equal(saved.statusCode, 201);
  assert.equal(saved.json().sha256, digest);
  assert.equal(saved.json().size, image.length);
  assert.equal(saved.json().profile, "mqtt");
  assert.equal(saved.json().floor, 1);
  assert.equal(saved.json().signer_digest, allowedDigest);
  assert.deepEqual(
    (
      await f.app.inject({ url: releasesPath, headers: f.other.headers })
    ).json(),
    { releases: [] },
  );
  assert.deepEqual(await readdir(f.directory), [saved.json().id + ".bin"]);
});

test("OTA MQTT kiểm tra ownership, token một lần và presence mới sau tự kiểm", async (t) => {
  const f = await fixture(t);
  const saved = await f.upload();
  assert.equal(saved.statusCode, 201);
  const release = saved.json().id;
  assert.equal((await f.activate(release, {})).statusCode, 401);
  assert.equal(
    (
      await f.activate(release, { ...f.owner.headers, "x-csrf-token": "bad" })
    ).json().error,
    "CSRF_INVALID",
  );
  assert.equal(
    (await f.activate(release, f.other.headers)).json().error,
    "FORBIDDEN",
  );
  assert.equal(
    (await f.app.inject({ url: otaPath, headers: f.other.headers })).json()
      .error,
    "FORBIDDEN",
  );
  assert.equal((await f.activate(release)).json().error, "MQTT_OFFLINE");
  f.publishPresence("boot-before");
  await until(() => !!f.service.mqtt?.state("ota-kit").online);
  const otherRelease = (await f.upload(image, f.other.headers)).json().id;
  assert.equal((await f.activate(otherRelease)).json().error, "OTA_NOT_FOUND");
  const activate = await f.activate(release);
  assert.equal(activate.statusCode, 202, activate.body);
  const { id } = activate.json();
  assert.equal((await f.activate(release)).json().error, "OTA_BUSY");
  await until(() => f.broker.commands.length === 1);
  const command = f.broker.commands[0]!;
  assert.equal(command.qos, 1);
  assert.equal(command.retain, false);
  assert.equal(command.body.type, "ota.update");
  assert.equal(command.body.command_id, id);
  assert.equal(command.body.target_boot_id, "boot-before");
  assert.equal(command.body.payload.sha256, digest);
  assert.equal(
    Date.parse(command.body.expires_at) - Date.parse(command.body.issued_at),
    60000,
  );
  const url = new URL(command.body.payload.url);
  assert.equal(url.origin, origin);
  assert.equal(
    (await f.app.inject({ method: "HEAD", url: url.pathname })).statusCode,
    404,
  );
  const download = await f.app.inject(url.pathname);
  assert.equal(download.statusCode, 200);
  assert.deepEqual(download.rawPayload, image);
  assert.equal(download.headers["cache-control"], "no-store");
  assert.equal((await f.app.inject(url.pathname)).statusCode, 404);

  f.publishResult(id, "downloading", 80, "wrong-boot");
  f.publishResult(id, "accepted", 0);
  f.publishResult(id, "downloading", 20);
  await until(async () => (await f.job()).progress === 20);
  f.publishResult(id, "accepted", 0);
  f.publishResult(id, "rebooting", 100);
  await until(async () => (await f.job()).status === "rebooting");
  f.publishPresence("boot-after", "ota_1", "0.2.0", "ready", true);
  f.publishPresence("boot-after", "ota_1", "0.2.0", "pending_verify");
  await until(
    () => f.service.mqtt?.state("ota-kit").ota?.ota_state === "pending_verify",
  );
  assert.equal((await f.job()).status, "rebooting");
  f.publishPresence("boot-after", "ota_1", "0.2.0", "valid");
  await until(async () => (await f.job()).status === "completed");
  assert.doesNotMatch(
    JSON.stringify(await f.job()),
    /download_hash|downloads\//,
  );
});

test("OTA cooldown 5 phút sau job lỗi và kiểm tra presence profile/floor", async (t) => {
  const f = await fixture(t);
  const secureFloor2 = signSyntheticImage(
    buildUnsignedImage("0.3.0", 3, 2),
    allowedKey,
  );
  const secureFloor1 = signSyntheticImage(
    buildUnsignedImage("0.2.1", 3, 1),
    allowedKey,
  );
  const faceFloor3 = signSyntheticImage(
    buildUnsignedImage("0.4.0", 2, 3),
    allowedKey,
  );
  const rSecure2 = (
    await f.upload(
      secureFloor2.image,
      f.owner.headers,
      secureFloor2.sha256,
      "0.3.0",
    )
  ).json().id;
  const rSecure1 = (
    await f.upload(
      secureFloor1.image,
      f.owner.headers,
      secureFloor1.sha256,
      "0.2.1",
    )
  ).json().id;
  const rFace3 = (
    await f.upload(
      faceFloor3.image,
      f.owner.headers,
      faceFloor3.sha256,
      "0.4.0",
    )
  ).json().id;

  // Presence báo secure, floor 2 → chặn lệch profile và hạ sàn, không tạo job, không gửi lệnh.
  f.publishPresence("boot-sec", "ota_0", "0.2.0", "ready", false, {
    profile: "secure",
    security_floor: 2,
  });
  await until(
    () => f.service.mqtt?.state("ota-kit").ota?.profile === "secure",
  );
  assert.equal((await f.activate(rFace3)).json().error, "OTA_IMAGE_INCOMPATIBLE");
  assert.equal((await f.activate(rSecure1)).json().error, "OTA_DOWNGRADE_REJECTED");
  assert.equal((await f.otaState()).jobs.length, 0);
  assert.equal(f.broker.commands.length, 0);

  // Cùng profile secure, cùng sàn 2 → cho phép tạo job, sau đó giả lập job lỗi 4 phút trước / 6 phút trước.
  const first = await f.activate(rSecure2);
  assert.equal(first.statusCode, 202);
  const firstId = first.json().id;
  const owner = await mariadb.createConnection(
    databaseConfig(ownerUrl(f.database)),
  );
  t.after(() => owner.end());
  const formatUtc = (ms: number) =>
    new Date(ms).toISOString().slice(0, 23).replace("T", " ");
  await owner.execute(
    "UPDATE ota_jobs SET status='failed',error_code='OTA_IMAGE_VALIDATION_FAILED',updated_at=? WHERE id=?",
    [formatUtc(f.now() - 4 * 60 * 1000), firstId],
  );
  const blocked = await f.activate(rSecure2);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.json().error, "OTA_COOLDOWN");
  assert.ok(blocked.json().retry_after_s >= 50 && blocked.json().retry_after_s <= 60);
  assert.ok(Number(blocked.headers["retry-after"]) >= 50);
  const stateDuringCooldown = await f.otaState();
  assert.equal(stateDuringCooldown.jobs.length, 1);
  assert.ok(
    stateDuringCooldown.cooldown_remaining_s >= 50 &&
      stateDuringCooldown.cooldown_remaining_s <= 60,
  );
  assert.ok(typeof stateDuringCooldown.cooldown_until === "string");

  await owner.execute(
    "UPDATE ota_jobs SET updated_at=? WHERE id=?",
    [formatUtc(f.now() - 6 * 60 * 1000), firstId],
  );
  const stateAfterCooldown = await f.otaState();
  assert.equal(stateAfterCooldown.cooldown_remaining_s, 0);
  assert.equal(stateAfterCooldown.cooldown_until, null);
  const allowed = await f.activate(rSecure2);
  assert.equal(allowed.statusCode, 202);
});

test("OTA skipPresencePrecheck bị cấm trong production và cho phép thử nghiệm ngoài production", async (t) => {
  const prevEnv = process.env.NODE_ENV;
  const prevSkip = process.env.KIT_OTA_SKIP_PRESENCE_PRECHECK;
  process.env.NODE_ENV = "production";
  try {
    await assert.rejects(
      fixture(t, { skipPresencePrecheck: true }),
      /OTA_SKIP_PRECHECK_FORBIDDEN_IN_PRODUCTION/,
    );
    process.env.KIT_OTA_SKIP_PRESENCE_PRECHECK = "1";
    await assert.rejects(
      createServer({}),
      /OTA_SKIP_PRECHECK_FORBIDDEN_IN_PRODUCTION/,
    );
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevSkip === undefined) delete process.env.KIT_OTA_SKIP_PRESENCE_PRECHECK;
    else process.env.KIT_OTA_SKIP_PRESENCE_PRECHECK = prevSkip;
  }

  const f = await fixture(t, { skipPresencePrecheck: true });
  const faceImg = signSyntheticImage(
    buildUnsignedImage("0.4.0", 2, 1),
    allowedKey,
  );
  const release = (
    await f.upload(faceImg.image, f.owner.headers, faceImg.sha256, "0.4.0")
  ).json().id;
  f.publishPresence("boot-sec", "ota_0", "0.2.0", "ready", false, {
    profile: "secure",
    security_floor: 2,
  });
  await until(
    () => f.service.mqtt?.state("ota-kit").ota?.profile === "secure",
  );
  assert.equal((await f.activate(release)).statusCode, 202);
});

test("OTA liên kết tải hết hạn nếu kit chưa tải", async (t) => {
  const f = await fixture(t);
  const release = (await f.upload()).json().id;
  f.publishPresence("boot-before");
  await until(() => !!f.service.mqtt?.state("ota-kit").online);
  assert.equal((await f.activate(release)).statusCode, 202);
  await until(() => f.broker.commands.length === 1);
  const path = new URL(f.broker.commands[0]!.body.payload.url).pathname;
  f.advance(91000);
  assert.equal((await f.app.inject(path)).statusCode, 404);
  await until(async () => (await f.job()).status === "timed_out");
});

test("OTA từ chối signer đã thu hồi khi xếp hàng, gửi lệnh và tải", async (t) => {
  const f = await fixture(t);
  const release = (await f.upload()).json().id;
  f.publishPresence("boot-before");
  await until(() => !!f.service.mqtt?.state("ota-kit").online);
  const job = (await f.activate(release)).json();
  await until(() => f.broker.commands.length === 1);
  const url = new URL(f.broker.commands[0]!.body.payload.url);
  const db = await mariadb.createConnection(databaseConfig(ownerUrl(f.database)));
  t.after(() => db.end());
  const revoked = "0".repeat(64);
  await db.execute("UPDATE ota_releases SET signer_digest=? WHERE id=?", [revoked, release]);
  assert.equal((await f.app.inject(url.pathname)).statusCode, 404);
  const ota = f.service.mqtt!.ota!;
  await db.execute("UPDATE ota_jobs SET status='pending' WHERE id=?", [job.id]);
  assert.equal(await ota.dispatch({ id: job.id, signer_digest: revoked }), undefined);
  assert.equal((await f.job()).error_code, "OTA_SIGNER_UNKNOWN");
  assert.equal((await f.activate(release)).json().error, "OTA_SIGNER_UNKNOWN");
});

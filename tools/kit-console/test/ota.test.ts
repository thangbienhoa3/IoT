import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "../src/server.ts";
import { hash } from "../src/protocol.ts";
import { otaMaxSize } from "../src/ota.ts";
import { testDatabase } from "./database.ts";
import { login, ownDevice, seedAccount } from "./admin-fixture.ts";
import { testBroker } from "./mqtt-broker.ts";

const releasesPath = "/api/admin/ota/releases";
const otaPath = "/api/admin/devices/ota-kit/ota";
const origin = "https://kit.example.test";
const fixtureDate = Date.parse("2026-11-24T10:00:00Z");
const image = Buffer.alloc(384);
image[0] = 0xe9;
image.writeUInt16LE(9, 12);
image.writeUInt32LE(0xabcd5432, 32);
image.write("0.2.0", 48);
image.write("KITOTA-MQTT-RB1", 288);
const digest = createHash("sha256").update(image).digest("hex");

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await delay(20);
  }
  assert.fail("Quá hạn chờ trạng thái OTA");
}
async function fixture(t: TestContext) {
  let now = fixtureDate;
  const broker = await testBroker();
  t.after(() => broker.close());
  const directory = await mkdtemp(join(tmpdir(), "kit-ota-release-"));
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
    ota: { directory, origin },
  });
  t.after(() => app.close());
  const owner = await login(app);
  const other = await login(app, "other_admin");
  const upload = (
    payload = image,
    opts: Record<string, string> = owner.headers,
    sha256 = digest,
    version = "0.2.0",
  ) =>
    app.inject({
      method: "POST",
      url: releasesPath,
      headers: {
        ...opts,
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
      },
      retain,
    );
  const publishResult = (
    id: string,
    status: string,
    progress: number,
    boot = "boot-before",
  ) =>
    broker.publish("door/v1/devices/ota-kit/results", {
      v: 1,
      type: "ota.update",
      device_id: "ota-kit",
      boot_id: boot,
      command_id: id,
      status,
      progress,
      error_code: null,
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
  const job = async () =>
    (await app.inject({ url: otaPath, headers: owner.headers })).json().jobs[0];
  await until(broker.backendReady);
  return {
    app,
    service,
    broker,
    owner,
    other,
    directory,
    upload,
    activate,
    job,
    publishPresence,
    publishResult,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("OTA upload kiểm tra phiên, CSRF, origin, SHA-256, chip và kích thước", async (t) => {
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
  const incompatible = Buffer.from(image);
  incompatible.fill(0, 288);
  assert.equal(
    (
      await f.upload(
        incompatible,
        f.owner.headers,
        createHash("sha256").update(incompatible).digest("hex"),
      )
    ).json().error,
    "OTA_IMAGE_INCOMPATIBLE",
  );
  assert.deepEqual(await readdir(f.directory), []);
  const saved = await f.upload();
  assert.equal(saved.statusCode, 201);
  assert.equal(saved.json().sha256, digest);
  assert.equal(saved.json().size, image.length);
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

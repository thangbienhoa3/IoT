import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mqtt, { type MqttClient } from "mqtt";
import { createServer } from "../src/server.ts";
import {
  fixturePassword,
  fixtureTotpCode,
  openOwner,
  ownDevice,
  seedAccount,
} from "./admin-fixture.ts";
import { hash, secret } from "../src/protocol.ts";
import { testDatabase } from "./database.ts";
import { testBroker } from "./mqtt-broker.ts";
// @ts-expect-error Simulator JavaScript D2.2 được dùng trực tiếp trong test.
import { createKit } from "../../mqtt-d22/kit.mjs";
import {
  formatMarkdownReport,
  parseUartLog,
  percentile,
  runVerifySuite,
} from "../src/verify-cli.ts";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("percentile và parseUartLog phân tích đúng mẫu khỏe và mẫu bất thường", () => {
  assert.equal(percentile([100, 200, 300, 400, 500], 50), 300);
  assert.equal(percentile([100, 200, 300, 400, 500], 95), 500);
  assert.equal(percentile([], 95), 0);

  const healthyLog = [
    "ESP-ROM:esp32s3-20210327",
    "rst:0x1 (POWERON),boot:0x8 (SPI_FAST_FLASH_BOOT)",
    "I (642) kit_ota: running_partition=ota_0 app_version=0.2.0 esp_ota_get_state_partition=ESP_OK state=VALID (2)",
    "I (30500) kit_memory: Bộ nhớ (byte): min_internal=198815 largest_internal=102400 free_psram=8346412 stack_free=3200 mqtt_stack_free=2800; results_chờ=0 enqueue_lỗi=0",
    "I (60500) kit_memory: Bộ nhớ (byte): min_internal=198200 largest_internal=102400 free_psram=8346412 stack_free=3180 mqtt_stack_free=2790; results_chờ=0 enqueue_lỗi=0",
  ].join("\n");

  const ok = parseUartLog(healthyLog, "healthy.log");
  assert.equal(ok.bootCount, 1);
  assert.equal(ok.poweronCount, 1);
  assert.equal(ok.panicCount, 0);
  assert.equal(ok.watchdogCount, 0);
  assert.equal(ok.runningPartition, "ota_0");
  assert.equal(ok.appVersion, "0.2.0");
  assert.equal(ok.otaState, "VALID");
  assert.equal(ok.memorySampleCount, 2);
  assert.equal(ok.minInternalMin, 198200);
  assert.equal(ok.healthyHeapTarget, true);
  assert.equal(ok.memoryDeclining, false);

  const badLog = [
    "rst:0x1 (POWERON),boot:0x8",
    "I (1) kit_memory: Bộ nhớ (byte): min_internal=120000 largest_internal=80000 free_psram=8000000 stack_free=2000 mqtt_stack_free=2000; results_chờ=0 enqueue_lỗi=0",
    "I (2) kit_memory: Bộ nhớ (byte): min_internal=110000 largest_internal=70000 free_psram=8000000 stack_free=2000 mqtt_stack_free=2000; results_chờ=0 enqueue_lỗi=0",
    "I (3) kit_memory: Bộ nhớ (byte): min_internal=95000 largest_internal=60000 free_psram=8000000 stack_free=2000 mqtt_stack_free=2000; results_chờ=0 enqueue_lỗi=1",
    "I (4) kit_memory: Bộ nhớ (byte): min_internal=75000 largest_internal=40000 free_psram=8000000 stack_free=2000 mqtt_stack_free=2000; results_chờ=0 enqueue_lỗi=2",
    "E (5) task_wdt: Task watchdog got triggered",
    "Guru Meditation Error: Core 0 panic'ed",
    "rst:0x3 (SW_CPU_RESET),boot:0x8",
  ].join("\n");

  const bad = parseUartLog(badLog, "bad.log");
  assert.equal(bad.bootCount, 2);
  assert.equal(bad.panicCount, 1);
  assert.equal(bad.watchdogCount, 1);
  assert.equal(bad.minInternalMin, 75000);
  assert.equal(bad.maxEnqueueFailed, 2);
  assert.equal(bad.healthyHeapTarget, false);
  assert.equal(bad.memoryDeclining, true);
});

async function startLiveFixture(t: TestContext, online = true) {
  const broker = await testBroker();
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  let kitClient: MqttClient | undefined;
  const workDir = mkdtempSync(join(tmpdir(), "kit-verify-test-"));

  t.after(async () => {
    await server?.app.close();
    kitClient?.end(true);
    await broker.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  const database = await testDatabase(seedAccount);
  const owner = await openOwner(database);
  try {
    const accounts = await owner.query<{ id: string }[]>(
      "SELECT id FROM admin_accounts WHERE username='test_admin'",
    );
    const accountId = accounts[0]!.id;
    await owner.execute(
      "INSERT INTO devices(id,name,token_hash,paired,status) VALUES(?,?,?,1,'active')",
      ["kit-01", "kit-01", hash(secret())],
    );
    await ownDevice(owner, accountId, "kit-01");
  } finally {
    await owner.end();
  }

  server = await createServer({
    database,
    origin: "http://127.0.0.1:0",
    mqtt: {
      host: "localhost",
      port: broker.port,
      clientId: "verify-backend-worker",
      username: "backend-test",
      password: "synthetic-test-only",
      ca: broker.ca,
    },
  });
  const address = await server.app.listen({ host: "127.0.0.1", port: 0 });
  const actualOrigin = new URL(address).origin;
  // Cập nhật lại server với origin khớp cổng thực tế vừa mở
  await server.app.close();
  server = await createServer({
    database,
    origin: actualOrigin,
    mqtt: {
      host: "localhost",
      port: broker.port,
      clientId: "verify-backend-worker",
      username: "backend-test",
      password: "synthetic-test-only",
      ca: broker.ca,
    },
  });
  const boundPort = Number(new URL(actualOrigin).port);
  await server.app.listen({ host: "127.0.0.1", port: boundPort });

  if (online) {
    kitClient = mqtt.connect({
      protocol: "mqtts",
      host: "localhost",
      port: broker.port,
      ca: broker.ca,
      rejectUnauthorized: true,
      clientId: "verify-sim-kit-01",
      protocolVersion: 4,
      reconnectPeriod: 0,
    });
    const client = kitClient;
    client.on("error", () => {});
    await new Promise<void>((resolve, reject) => {
      client.once("connect", () => resolve());
      client.once("error", reject);
    });
    await new Promise<void>((resolve, reject) =>
      client.subscribe("door/v1/devices/kit-01/commands", { qos: 1 }, (err) =>
        err ? reject(err) : resolve(),
      ),
    );
    const kit = createKit({
      device: "kit-01",
      boot: "boot-verify-1",
      now: () => Date.now(),
      synced: () => true,
      flush: () => {},
    });
    client.on("message", (topic, bytes) => {
      void kit.receive(topic, bytes).then((result: unknown) => {
        if (result) {
          client.publish(
            "door/v1/devices/kit-01/results",
            JSON.stringify(result),
            { qos: 1 },
          );
        }
      });
    });

    // Chờ backend subscribe xong rồi phát heartbeat trực tiếp (non-retained)
    for (let i = 0; i < 40; i++) {
      await new Promise<void>((resolve, reject) =>
        client.publish(
          "door/v1/devices/kit-01/presence",
          JSON.stringify({
            ...kit.presence("online"),
            running_partition: "ota_0",
            app_version: "0.2.0",
            ota_state: "ready",
          }),
          { qos: 1, retain: false },
          (err) => (err ? reject(err) : resolve()),
        ),
      );
      if (server.service.mqtt?.state("kit-01").online) break;
      await delay(50);
    }
    assert.equal(server.service.mqtt?.state("kit-01").online, true);
  }

  return { origin: actualOrigin, workDir };
}

test("verify-cli chạy trọn bộ E2E (bảo mật, biên, duplicate/conflict, soak, UART) và không rò rỉ bí mật", async (t) => {
  const { origin, workDir } = await startLiveFixture(t, true);
  const uartPath = join(workDir, "uart.log");
  writeFileSync(
    uartPath,
    [
      "rst:0x1 (POWERON),boot:0x8",
      "I (642) kit_ota: running_partition=ota_0 app_version=0.2.0 esp_ota_get_state_partition=ESP_OK state=VALID (2)",
      "I (30500) kit_memory: Bộ nhớ (byte): min_internal=198815 largest_internal=102400 free_psram=8346412 stack_free=3200 mqtt_stack_free=2800; results_chờ=0 enqueue_lỗi=0",
    ].join("\n"),
  );

  const outDir = join(workDir, "out");
  const report = await runVerifySuite({
    url: origin,
    device: "kit-01",
    username: "test_admin",
    password: fixturePassword,
    totpCode: async () => fixtureTotpCode("test_admin"),
    soakCount: 5,
    soakIntervalSec: 0,
    pollMs: 50,
    timeoutSec: 10,
    outDir,
    uartLogPath: uartPath,
    log: () => {},
  });

  assert.equal(
    report.summary.failed,
    0,
    JSON.stringify(report.cases.filter((c) => c.status === "fail")),
  );
  assert.equal(report.summary.skipped, 0);
  assert.equal(report.summary.passed, 18);
  assert.equal(report.soak?.total, 5);
  assert.equal(report.soak?.flushed, 5);
  assert.equal(report.soak?.p95Within5s, true);
  assert.equal(report.uart?.panicCount, 0);

  const csvLines = readFileSync(report.artifacts.csvPath!, "utf8")
    .trim()
    .split("\n");
  assert.equal(csvLines.length, 6);

  const md = readFileSync(report.artifacts.markdownPath, "utf8");
  const jsonText = readFileSync(report.artifacts.jsonPath, "utf8");
  assert.equal(md, formatMarkdownReport(report));
  assert(!md.includes(fixturePassword), "Báo cáo Markdown không được chứa mật khẩu");
  assert(!jsonText.includes(fixturePassword), "Báo cáo JSON không được chứa mật khẩu");
  assert(!md.includes("kit_admin_session"), "Không được ghi cookie vào báo cáo");
});

test("verify-cli báo thất bại rõ ràng khi kit đang offline (không báo PASS giả)", async (t) => {
  const { origin, workDir } = await startLiveFixture(t, false);
  const report = await runVerifySuite({
    url: origin,
    device: "kit-01",
    username: "test_admin",
    password: fixturePassword,
    totpCode: fixtureTotpCode("test_admin"),
    soakCount: 2,
    soakIntervalSec: 0,
    pollMs: 50,
    timeoutSec: 5,
    outDir: join(workDir, "out-offline"),
    log: () => {},
  });

  const cmd01 = report.cases.find((c) => c.id === "CMD-01");
  const soak01 = report.cases.find((c) => c.id === "SOAK-01");
  assert.equal(cmd01?.status, "fail");
  assert.match(cmd01?.detail ?? "", /MQTT_OFFLINE/);
  assert.equal(soak01?.status, "skip");
  assert.equal(report.summary.failed, 1);
});

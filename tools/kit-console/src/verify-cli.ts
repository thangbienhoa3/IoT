import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

export interface VerifyOptions {
  url: string;
  device: string;
  username: string;
  password: string;
  soakCount: number;
  soakIntervalSec: number;
  pollMs: number;
  timeoutSec: number;
  outDir: string;
  uartLogPath?: string;
  expectMqtt?: boolean;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

export interface CaseResult {
  id: string;
  group: string;
  name: string;
  status: "pass" | "fail" | "skip";
  durationMs: number;
  detail: string;
}

export interface SoakRecord {
  index: number;
  requestId: string;
  text: string;
  submitIso: string;
  status: string;
  error: string;
  rttMs: number;
  createdAt: string;
  updatedAt: string;
}

export interface SoakSummary {
  total: number;
  flushed: number;
  timedOut: number;
  failed: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  p95Within5s: boolean;
  csvPath: string;
}

export interface UartMemorySample {
  minInternal: number;
  largestInternal: number;
  freePsram: number;
  stackFree: number;
  mqttStackFree: number;
  resultsPending: number;
  enqueueFailed: number;
}

export interface UartSummary {
  path: string;
  lineCount: number;
  bootCount: number;
  poweronCount: number;
  panicCount: number;
  watchdogCount: number;
  runningPartition: string | null;
  appVersion: string | null;
  otaState: string | null;
  memorySampleCount: number;
  minInternalMin: number | null;
  minInternalFirst: number | null;
  minInternalLast: number | null;
  largestInternalMin: number | null;
  freePsramMin: number | null;
  stackFreeMin: number | null;
  mqttStackFreeMin: number | null;
  maxEnqueueFailed: number;
  memoryDeclining: boolean;
  healthyHeapTarget: boolean | null;
}

export interface VerifyReport {
  startedAt: string;
  finishedAt: string;
  targetUrl: string;
  deviceId: string;
  expectMqtt: boolean;
  summary: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  deviceSnapshot: {
    presence: string | null;
    online: boolean | null;
    transport: string | null;
    bootId: string | null;
    appVersion: string | null;
    otaState: string | null;
  } | null;
  cases: CaseResult[];
  soak: SoakSummary | null;
  uart: UartSummary | null;
  artifacts: {
    outDir: string;
    jsonPath: string;
    markdownPath: string;
    csvPath: string | null;
  };
}

const TERMINAL_STATUSES = new Set([
  "flushed",
  "acknowledged",
  "failed",
  "timed_out",
  "expired",
]);

const HEAP_TARGET_BYTES = 80 * 1024;

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))] ?? 0;
}

function csvEscape(value: string | number): string {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function extractCookie(setCookieHeaders: string[]): string {
  for (const raw of setCookieHeaders) {
    const first = raw.split(";")[0]?.trim();
    if (first && first.includes("=")) return first;
  }
  return "";
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function buildSoakText(index: number): string {
  if (index === 1) return "Xin chào Thắng";
  const samples = [
    "Kiểm tra độ ổn định",
    "Thử nghiệm hệ thống",
    "Kết nối MQTT ổn định",
    "Đo thời gian phản hồi",
  ];
  const prefix = samples[(index - 2) % samples.length] ?? "Kiểm tra";
  const hhmmss = new Date().toISOString().slice(11, 19);
  return `${prefix} #${String(index).padStart(3, "0")} (${hhmmss})`;
}

export function parseUartLog(content: string, path = "<memory>"): UartSummary {
  const lines = content.split(/\r?\n/);
  let bootCount = 0;
  let poweronCount = 0;
  let panicCount = 0;
  let watchdogCount = 0;
  let runningPartition: string | null = null;
  let appVersion: string | null = null;
  let otaState: string | null = null;
  const samples: UartMemorySample[] = [];

  const memRe =
    /min_internal=(\d+)\s+largest_internal=(\d+)\s+free_psram=(\d+)\s+stack_free=(\d+)\s+mqtt_stack_free=(\d+);\s+results_chờ=(\d+)\s+enqueue_lỗi=(\d+)/u;
  const otaRe =
    /running_partition=([^\s]+)\s+app_version=([^\s]+)\s+esp_ota_get_state_partition=[^\s]+\s+state=([^\s(]+)/u;
  const rstRe = /\brst:0x[0-9a-fA-F]+\s*\(([^)]+)\)/u;

  for (const line of lines) {
    const rst = rstRe.exec(line);
    if (rst) {
      bootCount++;
      if ((rst[1] ?? "").toUpperCase().includes("POWERON")) poweronCount++;
    }
    if (line.includes("Guru Meditation Error") || line.includes("Backtrace:")) {
      panicCount++;
    }
    if (line.includes("Task watchdog got triggered")) {
      watchdogCount++;
    }
    const ota = otaRe.exec(line);
    if (ota) {
      runningPartition = ota[1] ?? runningPartition;
      appVersion = ota[2] ?? appVersion;
      otaState = ota[3] ?? otaState;
    }
    const mem = memRe.exec(line);
    if (mem) {
      samples.push({
        minInternal: Number(mem[1]),
        largestInternal: Number(mem[2]),
        freePsram: Number(mem[3]),
        stackFree: Number(mem[4]),
        mqttStackFree: Number(mem[5]),
        resultsPending: Number(mem[6]),
        enqueueFailed: Number(mem[7]),
      });
    }
  }

  const minOrNull = (vals: number[]) =>
    vals.length > 0 ? Math.min(...vals) : null;
  const minInternalFirst = samples[0]?.minInternal ?? null;
  const minInternalLast = samples[samples.length - 1]?.minInternal ?? null;
  const minInternalMin = minOrNull(samples.map((s) => s.minInternal));

  let strictlyFallingTail = false;
  if (samples.length >= 4) {
    const tail = samples.slice(-4);
    strictlyFallingTail =
      (tail[0]?.minInternal ?? 0) > (tail[1]?.minInternal ?? 0) &&
      (tail[1]?.minInternal ?? 0) > (tail[2]?.minInternal ?? 0) &&
      (tail[2]?.minInternal ?? 0) > (tail[3]?.minInternal ?? 0) &&
      (tail[0]?.minInternal ?? 0) - (tail[3]?.minInternal ?? 0) >= 8192;
  }
  const memoryDeclining =
    samples.length >= 4 &&
    ((minInternalFirst !== null &&
      minInternalLast !== null &&
      minInternalFirst - minInternalLast >= 16384) ||
      strictlyFallingTail);

  return {
    path,
    lineCount: lines.length,
    bootCount,
    poweronCount,
    panicCount,
    watchdogCount,
    runningPartition,
    appVersion,
    otaState,
    memorySampleCount: samples.length,
    minInternalMin,
    minInternalFirst,
    minInternalLast,
    largestInternalMin: minOrNull(samples.map((s) => s.largestInternal)),
    freePsramMin: minOrNull(samples.map((s) => s.freePsram)),
    stackFreeMin: minOrNull(samples.map((s) => s.stackFree)),
    mqttStackFreeMin: minOrNull(samples.map((s) => s.mqttStackFree)),
    maxEnqueueFailed:
      samples.length > 0
        ? Math.max(...samples.map((s) => s.enqueueFailed))
        : 0,
    memoryDeclining,
    healthyHeapTarget:
      minInternalMin !== null ? minInternalMin >= HEAP_TARGET_BYTES : null,
  };
}

async function readErrorCode(res: Response): Promise<{
  code: string;
  snippet: string;
}> {
  const raw = await res.text();
  try {
    const parsed = JSON.parse(raw) as { error?: unknown };
    return {
      code: typeof parsed.error === "string" ? parsed.error : "",
      snippet: raw.slice(0, 140),
    };
  } catch {
    return { code: "", snippet: raw.slice(0, 140) };
  }
}

export function formatMarkdownReport(report: VerifyReport): string {
  const lines: string[] = [];
  lines.push("# Báo cáo kiểm thử tự động Kit Console");
  lines.push("");
  lines.push(`- **Bắt đầu (UTC):** ${report.startedAt}`);
  lines.push(`- **Kết thúc (UTC):** ${report.finishedAt}`);
  lines.push(`- **Đích kiểm thử:** \`${report.targetUrl}\``);
  lines.push(`- **Thiết bị:** \`${report.deviceId}\``);
  lines.push(
    `- **Tổng kết:** ${report.summary.passed}/${report.summary.total} đạt, ${report.summary.failed} thất bại, ${report.summary.skipped} bỏ qua`,
  );
  if (report.deviceSnapshot) {
    lines.push(
      `- **Trạng thái thiết bị khi kiểm tra:** presence=\`${report.deviceSnapshot.presence ?? "unknown"}\`, transport=\`${report.deviceSnapshot.transport ?? "unknown"}\`, app_version=\`${report.deviceSnapshot.appVersion ?? "n/a"}\`, ota_state=\`${report.deviceSnapshot.otaState ?? "n/a"}\``,
    );
  }
  lines.push("");
  lines.push("## 1. Chi tiết các ca kiểm thử");
  lines.push("");
  lines.push("| Mã | Nhóm | Nội dung | Kết quả | Thời lượng | Ghi chú |");
  lines.push("| --- | --- | --- | --- | ---: | --- |");
  for (const c of report.cases) {
    const badge =
      c.status === "pass"
        ? "PASS"
        : c.status === "fail"
          ? "**FAIL**"
          : "SKIP";
    lines.push(
      `| ${c.id} | ${c.group} | ${c.name} | ${badge} | ${c.durationMs} ms | ${c.detail.replace(/\|/g, "\\|")} |`,
    );
  }

  if (report.soak) {
    lines.push("");
    lines.push("## 2. Kết quả Soak / Loạt lệnh LCD");
    lines.push("");
    lines.push(`- **Tổng số lệnh đã gửi:** ${report.soak.total}`);
    lines.push(`- **Hoàn tất (flushed/acknowledged):** ${report.soak.flushed}`);
    lines.push(`- **Quá hạn (timed_out/expired):** ${report.soak.timedOut}`);
    lines.push(`- **Lỗi khác:** ${report.soak.failed}`);
    lines.push(
      `- **RTT (ms):** min=${report.soak.minMs}, p50=${report.soak.p50Ms}, p95=${report.soak.p95Ms}, max=${report.soak.maxMs} (mục tiêu p95 ≤ 5000 ms: ${report.soak.p95Within5s ? "đạt" : "chưa đạt"})`,
    );
    lines.push(`- **File CSV:** \`${report.soak.csvPath}\``);
  }

  if (report.uart) {
    lines.push("");
    lines.push("## 3. Phân tích log UART ESP32-S3");
    lines.push("");
    lines.push(`- **File log:** \`${report.uart.path}\` (${report.uart.lineCount} dòng)`);
    lines.push(
      `- **Boot / Reset:** tổng=${report.uart.bootCount}, POWERON=${report.uart.poweronCount}, Panic=${report.uart.panicCount}, Watchdog=${report.uart.watchdogCount}`,
    );
    lines.push(
      `- **OTA/Phiên bản:** partition=\`${report.uart.runningPartition ?? "n/a"}\`, version=\`${report.uart.appVersion ?? "n/a"}\`, state=\`${report.uart.otaState ?? "n/a"}\``,
    );
    lines.push(
      `- **Bộ nhớ (${report.uart.memorySampleCount} mẫu):** min_internal_min=${report.uart.minInternalMin ?? "n/a"} B (đầu=${report.uart.minInternalFirst ?? "n/a"} B, cuối=${report.uart.minInternalLast ?? "n/a"} B), largest_internal_min=${report.uart.largestInternalMin ?? "n/a"} B, free_psram_min=${report.uart.freePsramMin ?? "n/a"} B`,
    );
    lines.push(
      `- **Xu hướng giảm RAM rõ rệt:** ${report.uart.memoryDeclining ? "CÓ CẢNH BÁO" : "Không phát hiện"} | **Ngưỡng ≥ 80 KiB heap nội:** ${report.uart.healthyHeapTarget === null ? "Chưa có mẫu" : report.uart.healthyHeapTarget ? "Đạt" : "Không đạt"}`,
    );
  }

  lines.push("");
  lines.push("## 4. Lưu ý và giới hạn");
  lines.push("");
  lines.push(
    "- Báo cáo này không lưu mật khẩu, session cookie, CSRF token hoặc bí mật broker.",
  );
  lines.push(
    "- ACK `flushed` xác nhận firmware đã flush khung lên driver màn hình, không thay thế việc quan sát trực tiếp panel LCD vật lý và video đối chứng.",
  );
  lines.push(
    "- Các ca ngắt Wi-Fi 30 giây, dừng/khởi động lại DB/broker và thu hồi credential trên broker cần thao tác vật lý hoặc điều khiển dịch vụ riêng kèm đối chiếu nhật ký.",
  );
  lines.push("");
  return lines.join("\n");
}

export async function runVerifySuite(
  opts: VerifyOptions,
): Promise<VerifyReport> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const log = opts.log ?? ((line: string) => console.log(line));
  const expectMqtt = opts.expectMqtt ?? true;
  const origin = new URL(opts.url).origin;
  const startedAt = new Date().toISOString();
  const cases: CaseResult[] = [];

  mkdirSync(opts.outDir, { recursive: true, mode: 0o700 });
  const jsonPath = resolve(opts.outDir, "report.json");
  const markdownPath = resolve(opts.outDir, "report.md");

  let cookie = "";
  let csrf = "";
  let deviceSnapshot: VerifyReport["deviceSnapshot"] = null;
  let deviceOnline = false;
  const captured: {
    soak: SoakSummary | null;
    uart: UartSummary | null;
  } = {
    soak: null,
    uart: null,
  };

  const runCase = async (
    id: string,
    group: string,
    name: string,
    fn: () => Promise<string>,
  ): Promise<boolean> => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const durationMs = Date.now() - t0;
      cases.push({ id, group, name, status: "pass", durationMs, detail });
      log(`[PASS] ${id} (${durationMs}ms) ${name} — ${detail}`);
      return true;
    } catch (err) {
      const durationMs = Date.now() - t0;
      const detail = err instanceof Error ? err.message : String(err);
      cases.push({ id, group, name, status: "fail", durationMs, detail });
      log(`[FAIL] ${id} (${durationMs}ms) ${name} — ${detail}`);
      return false;
    }
  };

  const skipCase = (
    id: string,
    group: string,
    name: string,
    reason: string,
  ) => {
    cases.push({
      id,
      group,
      name,
      status: "skip",
      durationMs: 0,
      detail: reason,
    });
    log(`[SKIP] ${id} ${name} — ${reason}`);
  };

  const pollCommand = async (
    requestId: string,
    initial: {
      status: string;
      error?: string;
      created_at?: string;
      updated_at?: string;
    },
    startedMs: number,
  ) => {
    let status = initial.status;
    let error = initial.error ?? "";
    let createdAt = initial.created_at ?? "";
    let updatedAt = initial.updated_at ?? "";
    const deadline = startedMs + opts.timeoutSec * 1000;
    while (!TERMINAL_STATUSES.has(status) && Date.now() < deadline) {
      await sleep(opts.pollMs);
      const pollRes = await fetchFn(
        `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/commands/${encodeURIComponent(requestId)}`,
        { headers: { Cookie: cookie } },
      );
      if (pollRes.ok) {
        const cmd = (await pollRes.json()) as {
          status: string;
          error?: string;
          created_at?: string;
          updated_at?: string;
        };
        status = cmd.status;
        error = cmd.error ?? "";
        createdAt = cmd.created_at ?? createdAt;
        updatedAt = cmd.updated_at ?? updatedAt;
      }
    }
    const rttMs = Date.now() - startedMs;
    if (!TERMINAL_STATUSES.has(status)) {
      error = error || "POLL_TIMEOUT";
    }
    return { status, error, createdAt, updatedAt, rttMs };
  };

  // Nhóm 1: An toàn HTTP & Xác thực
  await runCase(
    "SEC-01",
    "Bảo mật",
    "Chặn /api/auth/me khi chưa đăng nhập và gắn Cache-Control: no-store",
    async () => {
      const res = await fetchFn(`${origin}/api/auth/me`);
      const cacheControl = res.headers.get("cache-control") ?? "";
      const { code } = await readErrorCode(res);
      if (res.status !== 401 || code !== "UNAUTHORIZED") {
        throw new Error(`Kỳ vọng 401 UNAUTHORIZED, nhận ${res.status} ${code}`);
      }
      if (!cacheControl.toLowerCase().includes("no-store")) {
        throw new Error(`Thiếu Cache-Control: no-store (${cacheControl})`);
      }
      return `HTTP 401, Cache-Control=${cacheControl}`;
    },
  );

  await runCase(
    "SEC-02",
    "Bảo mật",
    "Chặn đăng nhập khi sai Origin",
    async () => {
      const res = await fetchFn(`${origin}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ username: opts.username, password: "invalid" }),
      });
      const { code } = await readErrorCode(res);
      if (res.status !== 403 || code !== "ORIGIN_INVALID") {
        throw new Error(`Kỳ vọng 403 ORIGIN_INVALID, nhận ${res.status} ${code}`);
      }
      return "HTTP 403 ORIGIN_INVALID";
    },
  );

  if (expectMqtt) {
    await runCase(
      "SEC-03",
      "Bảo mật",
      "Chặn đăng ký HTTP /api/v1/register ở chế độ MQTT",
      async () => {
        const res = await fetchFn(`${origin}/api/v1/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ device_id: "untrusted-probe" }),
        });
        const { code } = await readErrorCode(res);
        if (res.status !== 403 || code !== "MQTT_REGISTRATION_DISABLED") {
          throw new Error(
            `Kỳ vọng 403 MQTT_REGISTRATION_DISABLED, nhận ${res.status} ${code}`,
          );
        }
        return "HTTP 403 MQTT_REGISTRATION_DISABLED";
      },
    );
  } else {
    skipCase(
      "SEC-03",
      "Bảo mật",
      "Chặn đăng ký HTTP /api/v1/register ở chế độ MQTT",
      "Bỏ qua do chạy với --allow-ws",
    );
  }

  const loggedIn = await runCase(
    "AUTH-01",
    "Xác thực",
    "Đăng nhập hợp lệ nhận session cookie và CSRF token",
    async () => {
      const res = await fetchFn(`${origin}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
        },
        body: JSON.stringify({
          username: opts.username,
          password: opts.password,
        }),
      });
      if (!res.ok) {
        const { code, snippet } = await readErrorCode(res);
        throw new Error(`Đăng nhập thất bại (${res.status} ${code}): ${snippet}`);
      }
      const setCookies =
        typeof res.headers.getSetCookie === "function"
          ? res.headers.getSetCookie()
          : [res.headers.get("set-cookie") ?? ""].filter(Boolean);
      cookie = extractCookie(setCookies);
      const body = (await res.json()) as {
        csrf_token?: string;
        user?: { username?: string };
      };
      csrf = body.csrf_token ?? "";
      if (!cookie || !csrf) {
        throw new Error("Thiếu session cookie hoặc csrf_token");
      }
      return `Đăng nhập tài khoản ${body.user?.username ?? opts.username}`;
    },
  );

  if (loggedIn) {
    await runCase(
      "SEC-04",
      "Bảo mật",
      "Chặn gửi lệnh LCD khi thiếu X-CSRF-Token",
      async () => {
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: origin,
            },
            body: JSON.stringify({
              text: "CSRF probe",
              request_id: `csrf-${randomBytes(6).toString("hex")}`,
            }),
          },
        );
        const { code } = await readErrorCode(res);
        if (res.status !== 403 || code !== "CSRF_INVALID") {
          throw new Error(`Kỳ vọng 403 CSRF_INVALID, nhận ${res.status} ${code}`);
        }
        return "HTTP 403 CSRF_INVALID";
      },
    );

    await runCase(
      "SEC-05",
      "Bảo mật",
      "Chặn gửi lệnh LCD khi sai Origin dù có cookie và CSRF",
      async () => {
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: "https://evil.example",
              "X-CSRF-Token": csrf,
            },
            body: JSON.stringify({
              text: "Origin probe",
              request_id: `orig-${randomBytes(6).toString("hex")}`,
            }),
          },
        );
        const { code } = await readErrorCode(res);
        if (res.status !== 403 || code !== "ORIGIN_INVALID") {
          throw new Error(
            `Kỳ vọng 403 ORIGIN_INVALID, nhận ${res.status} ${code}`,
          );
        }
        return "HTTP 403 ORIGIN_INVALID";
      },
    );

    await runCase(
      "DEV-01",
      "Thiết bị",
      "Kiểm tra thiết bị thuộc tài khoản và trạng thái hiện tại",
      async () => {
        const res = await fetchFn(`${origin}/api/admin/devices`, {
          headers: { Cookie: cookie },
        });
        if (!res.ok) {
          throw new Error(`GET /api/admin/devices trả ${res.status}`);
        }
        const data = (await res.json()) as {
          devices?: Array<{
            id: string;
            presence?: string;
            online?: boolean;
            transport?: string;
            boot_id?: string | null;
            app_version?: string | null;
            ota_state?: string | null;
          }>;
        };
        const target = data.devices?.find((d) => d.id === opts.device);
        if (!target) {
          throw new Error(`Không tìm thấy thiết bị '${opts.device}'`);
        }
        deviceOnline = Boolean(target.online);
        deviceSnapshot = {
          presence: target.presence ?? null,
          online: target.online ?? null,
          transport: target.transport ?? null,
          bootId: target.boot_id ?? null,
          appVersion: target.app_version ?? null,
          otaState: target.ota_state ?? null,
        };
        return `presence=${target.presence ?? "unknown"}, online=${String(target.online)}, transport=${target.transport ?? "unknown"}, version=${target.app_version ?? "n/a"}`;
      },
    );

    // Nhóm 2: Kiểm tra biên & payload lỗi
    await runCase(
      "VAL-01",
      "Kiểm tra biên",
      "Từ chối nội dung LCD rỗng",
      async () => {
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: origin,
              "X-CSRF-Token": csrf,
            },
            body: JSON.stringify({
              text: "   ",
              request_id: `empty-${randomBytes(6).toString("hex")}`,
            }),
          },
        );
        const { code } = await readErrorCode(res);
        if (res.status !== 400 || code !== "INVALID_TEXT") {
          throw new Error(`Kỳ vọng 400 INVALID_TEXT, nhận ${res.status} ${code}`);
        }
        return "HTTP 400 INVALID_TEXT";
      },
    );

    await runCase(
      "VAL-02",
      "Kiểm tra biên",
      "Từ chối nội dung LCD vượt quá 128 byte UTF-8",
      async () => {
        const oversize = "Xin chào Thắng ".repeat(10);
        const byteLen = Buffer.byteLength(oversize, "utf8");
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: origin,
              "X-CSRF-Token": csrf,
            },
            body: JSON.stringify({
              text: oversize,
              request_id: `over-${randomBytes(6).toString("hex")}`,
            }),
          },
        );
        const { code } = await readErrorCode(res);
        if (res.status !== 400 || code !== "INVALID_TEXT") {
          throw new Error(`Kỳ vọng 400 INVALID_TEXT, nhận ${res.status} ${code}`);
        }
        return `Từ chối chuỗi ${byteLen} byte (HTTP 400 INVALID_TEXT)`;
      },
    );

    await runCase(
      "VAL-03",
      "Kiểm tra biên",
      "Từ chối request_id chứa ký tự không hợp lệ",
      async () => {
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: origin,
              "X-CSRF-Token": csrf,
            },
            body: JSON.stringify({
              text: "Xin chào",
              request_id: "invalid id!@#",
            }),
          },
        );
        const { code } = await readErrorCode(res);
        if (res.status !== 400 || code !== "INVALID_ID") {
          throw new Error(`Kỳ vọng 400 INVALID_ID, nhận ${res.status} ${code}`);
        }
        return "HTTP 400 INVALID_ID";
      },
    );

    await runCase(
      "VAL-04",
      "Kiểm tra biên",
      "Từ chối JSON sai cú pháp không gây crash backend",
      async () => {
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: origin,
              "X-CSRF-Token": csrf,
            },
            body: '{"text": "broken',
          },
        );
        if (res.status !== 400) {
          throw new Error(`Kỳ vọng HTTP 400, nhận ${res.status}`);
        }
        return "HTTP 400 (malformed JSON bị chặn an toàn)";
      },
    );

    // Nhóm 3: Lệnh mẫu, Duplicate, ID Conflict và Event Feed
    const sampleRequestId = `d7-sample-${randomBytes(8).toString("hex")}`;
    const sampleText = "Xin chào Thắng";

    const samplePassed = await runCase(
      "CMD-01",
      "Lệnh LCD",
      `Gửi lệnh mẫu "${sampleText}" và xác nhận hoàn tất`,
      async () => {
        const t0 = Date.now();
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookie,
              Origin: origin,
              "X-CSRF-Token": csrf,
            },
            body: JSON.stringify({
              text: sampleText,
              request_id: sampleRequestId,
            }),
          },
        );
        if (!res.ok) {
          const { code, snippet } = await readErrorCode(res);
          throw new Error(`Gửi lệnh thất bại (${res.status} ${code}): ${snippet}`);
        }
        const created = (await res.json()) as {
          status: string;
          error?: string;
          created_at?: string;
          updated_at?: string;
        };
        const finalState = await pollCommand(sampleRequestId, created, t0);
        if (
          finalState.status !== "flushed" &&
          finalState.status !== "acknowledged"
        ) {
          throw new Error(
            `Trạng thái cuối = ${finalState.status} (${finalState.error || "không rõ lỗi"}) sau ${finalState.rttMs} ms`,
          );
        }
        return `id=${sampleRequestId}, status=${finalState.status}, rtt=${finalState.rttMs}ms`;
      },
    );

    if (samplePassed) {
      await runCase(
        "CMD-02",
        "Lệnh LCD",
        "Gửi trùng request_id với cùng nội dung (idempotent)",
        async () => {
          const res = await fetchFn(
            `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Cookie: cookie,
                Origin: origin,
                "X-CSRF-Token": csrf,
              },
              body: JSON.stringify({
                text: sampleText,
                request_id: sampleRequestId,
              }),
            },
          );
          if (!res.ok) {
            const { code } = await readErrorCode(res);
            throw new Error(`Kỳ vọng 200 idempotent, nhận ${res.status} ${code}`);
          }
          const cmd = (await res.json()) as {
            request_id?: string;
            status?: string;
          };
          if (cmd.request_id !== sampleRequestId) {
            throw new Error(`request_id không khớp: ${cmd.request_id}`);
          }
          return `Giữ nguyên bản ghi id=${cmd.request_id}, status=${cmd.status}`;
        },
      );

      await runCase(
        "CMD-03",
        "Lệnh LCD",
        "Từ chối trùng request_id nhưng khác nội dung (409 ID_CONFLICT)",
        async () => {
          const res = await fetchFn(
            `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Cookie: cookie,
                Origin: origin,
                "X-CSRF-Token": csrf,
              },
              body: JSON.stringify({
                text: "Nội dung xung đột",
                request_id: sampleRequestId,
              }),
            },
          );
          const { code } = await readErrorCode(res);
          if (res.status !== 409 || code !== "ID_CONFLICT") {
            throw new Error(`Kỳ vọng 409 ID_CONFLICT, nhận ${res.status} ${code}`);
          }
          return "HTTP 409 ID_CONFLICT";
        },
      );
    } else {
      skipCase(
        "CMD-02",
        "Lệnh LCD",
        "Gửi trùng request_id với cùng nội dung (idempotent)",
        "Bỏ qua do CMD-01 không thành công",
      );
      skipCase(
        "CMD-03",
        "Lệnh LCD",
        "Từ chối trùng request_id nhưng khác nội dung (409 ID_CONFLICT)",
        "Bỏ qua do CMD-01 không thành công",
      );
    }

    await runCase(
      "EVT-01",
      "Sự kiện",
      "Đọc danh sách sự kiện thiết bị (Event Feed)",
      async () => {
        const res = await fetchFn(
          `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/events`,
          { headers: { Cookie: cookie } },
        );
        if (!res.ok) {
          throw new Error(`GET events trả ${res.status}`);
        }
        const data = (await res.json()) as { events?: unknown[] };
        if (!Array.isArray(data.events)) {
          throw new Error("Phản hồi thiếu mảng events");
        }
        return `Đọc thành công ${data.events.length} sự kiện`;
      },
    );

    // Nhóm 4: Soak / loạt lệnh LCD
    if (opts.soakCount > 0 && deviceOnline) {
      await runCase(
        "SOAK-01",
        "Ổn định",
        `Chạy loạt ${opts.soakCount} lệnh LCD (chu kỳ ${opts.soakIntervalSec}s)`,
        async () => {
          const csvPath = resolve(opts.outDir, "soak.csv");
          writeFileSync(
            csvPath,
            "index,request_id,text,submit_iso,status,error,rtt_ms,created_at,updated_at\n",
            { mode: 0o600 },
          );
          const records: SoakRecord[] = [];
          for (let i = 1; i <= opts.soakCount; i++) {
            const reqId = `soak-${String(i).padStart(3, "0")}-${randomBytes(6).toString("hex")}`;
            const text = buildSoakText(i);
            const t0 = Date.now();
            const submitIso = new Date(t0).toISOString();
            let status = "submit_error";
            let error = "";
            let createdAt = "";
            let updatedAt = "";
            let rttMs = 0;

            try {
              const postRes = await fetchFn(
                `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Cookie: cookie,
                    Origin: origin,
                    "X-CSRF-Token": csrf,
                  },
                  body: JSON.stringify({ text, request_id: reqId }),
                },
              );
              if (!postRes.ok) {
                const err = await readErrorCode(postRes);
                status = `http_${postRes.status}`;
                error = err.code || err.snippet;
                rttMs = Date.now() - t0;
              } else {
                const created = (await postRes.json()) as {
                  status: string;
                  error?: string;
                  created_at?: string;
                  updated_at?: string;
                };
                const polled = await pollCommand(reqId, created, t0);
                status = polled.status;
                error = polled.error;
                createdAt = polled.createdAt;
                updatedAt = polled.updatedAt;
                rttMs = polled.rttMs;
              }
            } catch (e) {
              rttMs = Date.now() - t0;
              status = "network_error";
              error = e instanceof Error ? e.message : String(e);
            }

            const rec: SoakRecord = {
              index: i,
              requestId: reqId,
              text,
              submitIso,
              status,
              error,
              rttMs,
              createdAt,
              updatedAt,
            };
            records.push(rec);
            appendFileSync(
              csvPath,
              [
                rec.index,
                rec.requestId,
                rec.text,
                rec.submitIso,
                rec.status,
                rec.error,
                rec.rttMs,
                rec.createdAt,
                rec.updatedAt,
              ]
                .map(csvEscape)
                .join(",") + "\n",
            );
            log(
              `  [SOAK ${i}/${opts.soakCount}] id=${reqId.slice(0, 14)} status=${status} rtt=${rttMs}ms${error ? ` err=${error}` : ""}`,
            );

            if (i < opts.soakCount && opts.soakIntervalSec > 0) {
              const waitMs = Math.max(
                0,
                opts.soakIntervalSec * 1000 - (Date.now() - t0),
              );
              if (waitMs > 0) await sleep(waitMs);
            }
          }

          const ok = records.filter(
            (r) => r.status === "flushed" || r.status === "acknowledged",
          );
          const timedOut = records.filter(
            (r) => r.status === "timed_out" || r.status === "expired",
          );
          const failed = records.length - ok.length - timedOut.length;
          const rtts = ok.map((r) => r.rttMs).sort((a, b) => a - b);
          const p50Ms = percentile(rtts, 50);
          const p95Ms = percentile(rtts, 95);
          captured.soak = {
            total: records.length,
            flushed: ok.length,
            timedOut: timedOut.length,
            failed,
            minMs: rtts[0] ?? 0,
            p50Ms,
            p95Ms,
            maxMs: rtts[rtts.length - 1] ?? 0,
            p95Within5s: rtts.length > 0 && p95Ms <= 5000,
            csvPath,
          };

          if (ok.length !== records.length) {
            throw new Error(
              `Chỉ đạt ${ok.length}/${records.length} (timeout=${timedOut.length}, lỗi khác=${failed}), p95=${p95Ms}ms`,
            );
          }
          return `${ok.length}/${records.length} flushed, p50=${p50Ms}ms, p95=${p95Ms}ms, max=${captured.soak.maxMs}ms`;
        },
      );
    } else if (opts.soakCount > 0) {
      skipCase(
        "SOAK-01",
        "Ổn định",
        `Chạy loạt ${opts.soakCount} lệnh LCD`,
        "Thiết bị chưa online",
      );
    }

    // Nhóm 5: Đăng xuất & kiểm tra thu hồi phiên
    await runCase(
      "AUTH-02",
      "Xác thực",
      "Đăng xuất và xác minh cookie cũ bị vô hiệu",
      async () => {
        const logoutRes = await fetchFn(`${origin}/api/auth/logout`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: origin,
            "X-CSRF-Token": csrf,
          },
        });
        if (logoutRes.status !== 204) {
          throw new Error(`Logout trả HTTP ${logoutRes.status}, kỳ vọng 204`);
        }
        const meRes = await fetchFn(`${origin}/api/auth/me`, {
          headers: { Cookie: cookie },
        });
        if (meRes.status !== 401) {
          throw new Error(
            `Cookie cũ vẫn được chấp nhận (HTTP ${meRes.status})`,
          );
        }
        return "Logout HTTP 204; cookie cũ bị chặn HTTP 401";
      },
    );
  } else {
    skipCase(
      "AUTH-FLOW",
      "Xác thực",
      "Các ca cần đăng nhập (SEC-04..AUTH-02)",
      "Bỏ qua do AUTH-01 đăng nhập thất bại",
    );
  }

  // Nhóm 6: Phân tích log UART nếu được cung cấp
  if (opts.uartLogPath) {
    await runCase(
      "UART-01",
      "Phần cứng",
      "Phân tích log UART (reboot, panic, watchdog, heap nội)",
      async () => {
        if (!existsSync(opts.uartLogPath!)) {
          throw new Error(`Không tìm thấy file log UART: ${opts.uartLogPath}`);
        }
        const raw = readFileSync(opts.uartLogPath!, "utf8");
        const parsedUart = parseUartLog(raw, opts.uartLogPath);
        captured.uart = parsedUart;
        const issues: string[] = [];
        if (parsedUart.panicCount > 0)
          issues.push(`panic=${parsedUart.panicCount}`);
        if (parsedUart.watchdogCount > 0)
          issues.push(`watchdog=${parsedUart.watchdogCount}`);
        if (parsedUart.bootCount > 1)
          issues.push(`boot_lặp=${parsedUart.bootCount}`);
        if (parsedUart.healthyHeapTarget === false)
          issues.push(`min_internal=${parsedUart.minInternalMin} < 81920`);
        if (parsedUart.memoryDeclining) issues.push("heap có xu hướng giảm");
        if (issues.length > 0) {
          throw new Error(`Phát hiện bất thường UART: ${issues.join(", ")}`);
        }
        return `samples=${parsedUart.memorySampleCount}, min_internal=${parsedUart.minInternalMin ?? "n/a"}B, boots=${parsedUart.bootCount}, panic=0`;
      },
    );
  }

  const finishedAt = new Date().toISOString();
  const report: VerifyReport = {
    startedAt,
    finishedAt,
    targetUrl: origin,
    deviceId: opts.device,
    expectMqtt,
    summary: {
      total: cases.length,
      passed: cases.filter((c) => c.status === "pass").length,
      failed: cases.filter((c) => c.status === "fail").length,
      skipped: cases.filter((c) => c.status === "skip").length,
    },
    deviceSnapshot,
    cases,
    soak: captured.soak,
    uart: captured.uart,
    artifacts: {
      outDir: opts.outDir,
      jsonPath,
      markdownPath,
      csvPath: captured.soak ? captured.soak.csvPath : null,
    },
  };

  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", {
    mode: 0o600,
  });
  writeFileSync(markdownPath, formatMarkdownReport(report), { mode: 0o600 });

  return report;
}

async function promptText(label: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question(label)).trim();
  } finally {
    rl.close();
  }
}

function parseCliArgs(argv: string[]) {
  const nowStamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const cfg = {
    url: "https://iot.vuquangthang.xyz",
    device: "kit-01",
    username: process.env.KIT_VERIFY_USER ?? process.env.KIT_SOAK_USER ?? "",
    soakCount: 5,
    soakIntervalSec: 2,
    pollMs: 250,
    timeoutSec: 20,
    outDir: resolve(
      process.cwd(),
      `../../.local/kit-console/verify-${nowStamp}`,
    ),
    uartLogPath: undefined as string | undefined,
    expectMqtt: true,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const val = argv[++i];
      if (val === undefined) throw new Error(`Thiếu giá trị cho ${arg}`);
      return val;
    };
    if (arg === "--url") cfg.url = next().replace(/\/+$/, "");
    else if (arg === "--device") cfg.device = next();
    else if (arg === "--user") cfg.username = next();
    else if (arg === "--soak-count") cfg.soakCount = Number(next());
    else if (arg === "--soak-interval") cfg.soakIntervalSec = Number(next());
    else if (arg === "--poll-ms") cfg.pollMs = Number(next());
    else if (arg === "--timeout") cfg.timeoutSec = Number(next());
    else if (arg === "--uart-log") cfg.uartLogPath = resolve(next());
    else if (arg === "--out-dir") cfg.outDir = resolve(next());
    else if (arg === "--allow-ws") cfg.expectMqtt = false;
    else if (arg === "--help" || arg === "-h") {
      console.log(`Cách dùng:
  npm run verify --prefix tools/kit-console -- [tùy chọn]

Tùy chọn:
  --url <base_url>        URL Kit Console (mặc định: https://iot.vuquangthang.xyz)
  --device <id>           ID thiết bị (mặc định: kit-01)
  --user <username>       Tên đăng nhập (hoặc KIT_VERIFY_USER / KIT_SOAK_USER)
  --soak-count <n>        Số lệnh trong loạt ổn định (mặc định: 5; D7 full: 100; 0 để tắt)
  --soak-interval <giây>  Khoảng cách giữa các lệnh (mặc định: 2; D7 2 giờ: 72)
  --poll-ms <ms>          Chu kỳ poll kết quả (mặc định: 250)
  --timeout <giây>        Timeout tối đa mỗi lệnh (mặc định: 20)
  --uart-log <file>       File log UART của ESP32-S3 để phân tích bộ nhớ/reboot
  --out-dir <dir>         Thư mục lưu report.json, report.md, soak.csv
  --allow-ws              Bỏ kiểm tra chặn /api/v1/register khi chạy chế độ WebSocket

Mật khẩu lấy từ KIT_VERIFY_PASSWORD / KIT_SOAK_PASSWORD hoặc nhập khi chạy.`);
      process.exit(0);
    } else {
      throw new Error(`Tham số không hợp lệ: ${arg}`);
    }
  }

  if (!Number.isInteger(cfg.soakCount) || cfg.soakCount < 0) {
    throw new Error("--soak-count phải là số nguyên >= 0");
  }
  if (!Number.isFinite(cfg.soakIntervalSec) || cfg.soakIntervalSec < 0) {
    throw new Error("--soak-interval phải >= 0");
  }
  return cfg;
}

async function main() {
  const cfg = parseCliArgs(process.argv.slice(2));
  const username =
    cfg.username || (await promptText("Tên đăng nhập Web Console: "));
  const password =
    process.env.KIT_VERIFY_PASSWORD ??
    process.env.KIT_SOAK_PASSWORD ??
    (await promptText("Mật khẩu Web Console (không lưu log): "));

  if (!username || !password) {
    throw new Error("Thiếu tên đăng nhập hoặc mật khẩu.");
  }

  const report = await runVerifySuite({
    ...cfg,
    username,
    password,
  });

  console.log("\n=== TỔNG KẾT KIỂM THỬ TỰ ĐỘNG ===");
  console.log(
    `Kết quả : ${report.summary.passed}/${report.summary.total} đạt, ${report.summary.failed} lỗi, ${report.summary.skipped} bỏ qua`,
  );
  console.log(`Báo cáo : ${report.artifacts.markdownPath}`);
  console.log(`JSON    : ${report.artifacts.jsonPath}`);
  if (report.artifacts.csvPath) {
    console.log(`CSV     : ${report.artifacts.csvPath}`);
  }
  if (report.summary.failed > 0) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error("Lỗi:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

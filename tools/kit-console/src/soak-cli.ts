import { randomBytes } from "node:crypto";
import { mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

interface Options {
  url: string;
  device: string;
  user: string;
  count: number;
  intervalSec: number;
  pollMs: number;
  timeoutSec: number;
  outPath: string;
}

interface CommandRecord {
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

function parseArgs(argv: string[]): Options {
  const nowStamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const opts: Options = {
    url: "https://iot.vuquangthang.xyz",
    device: "kit-01",
    user: process.env.KIT_SOAK_USER ?? "",
    count: 100,
    intervalSec: 72,
    pollMs: 250,
    timeoutSec: 20,
    outPath: resolve(process.cwd(), `../../.local/kit-console/soak-d7-${nowStamp}.csv`),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      if (i + 1 >= argv.length) throw new Error(`Thiếu giá trị cho ${arg}`);
      const val = argv[++i];
      if (val === undefined) throw new Error(`Thiếu giá trị cho ${arg}`);
      return val;
    };
    if (arg === "--url") opts.url = next().replace(/\/+$/, "");
    else if (arg === "--device") opts.device = next();
    else if (arg === "--user") opts.user = next();
    else if (arg === "--count") opts.count = Number(next());
    else if (arg === "--interval") opts.intervalSec = Number(next());
    else if (arg === "--poll-ms") opts.pollMs = Number(next());
    else if (arg === "--timeout") opts.timeoutSec = Number(next());
    else if (arg === "--out") opts.outPath = resolve(next());
    else if (arg === "--help" || arg === "-h") {
      console.log(`Cách dùng:
  npm run soak --prefix tools/kit-console -- [tùy chọn]

Tùy chọn:
  --url <base_url>      URL Web Console (mặc định: https://iot.vuquangthang.xyz)
  --device <id>         ID thiết bị (mặc định: kit-01)
  --user <username>     Tên đăng nhập Web Console (hoặc biến KIT_SOAK_USER)
  --count <n>           Số lệnh cần gửi (mặc định: 100)
  --interval <giây>     Khoảng cách giữa các lệnh (mặc định: 72)
  --poll-ms <ms>        Chu kỳ poll kết quả (mặc định: 250)
  --timeout <giây>      Thời gian chờ tối đa mỗi lệnh (mặc định: 20)
  --out <file.csv>      Đường dẫn lưu CSV (mặc định: .local/kit-console/soak-d7-<time>.csv)

Mật khẩu lấy từ biến môi trường KIT_SOAK_PASSWORD hoặc nhập khi chạy.`);
      process.exit(0);
    } else {
      throw new Error(`Tham số không hợp lệ: ${arg}`);
    }
  }

  if (!Number.isInteger(opts.count) || opts.count < 1) {
    throw new Error("--count phải là số nguyên >= 1");
  }
  if (!Number.isFinite(opts.intervalSec) || opts.intervalSec < 0) {
    throw new Error("--interval phải >= 0");
  }
  return opts;
}

async function promptText(label: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question(label)).trim();
  } finally {
    rl.close();
  }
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

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))] ?? 0;
}

function buildText(index: number): string {
  if (index === 1) return "Xin chào Thắng";
  const samples = [
    "Kiểm tra độ ổn định",
    "Thử nghiệm hệ thống",
    "Kết nối MQTT ổn định",
    "Đo thời gian phản hồi",
  ];
  const prefix = samples[(index - 2) % samples.length];
  const hhmmss = new Date().toISOString().slice(11, 19);
  return `${prefix} #${String(index).padStart(3, "0")} (${hhmmss})`;
}

const TERMINAL_STATUSES = new Set([
  "flushed",
  "acknowledged",
  "failed",
  "timed_out",
  "expired",
]);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const origin = new URL(opts.url).origin;

  const username = opts.user || (await promptText("Tên đăng nhập Web Console: "));
  const password =
    process.env.KIT_SOAK_PASSWORD ||
    (await promptText("Mật khẩu Web Console (sẽ không lưu log): "));

  if (!username || !password) {
    throw new Error("Thiếu tên đăng nhập hoặc mật khẩu.");
  }

  console.log(`Đang đăng nhập vào ${origin}...`);
  const loginRes = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
    },
    body: JSON.stringify({ username, password }),
  });

  if (!loginRes.ok) {
    const errText = await loginRes.text();
    throw new Error(`Đăng nhập thất bại (${loginRes.status}): ${errText}`);
  }

  const setCookies =
    typeof loginRes.headers.getSetCookie === "function"
      ? loginRes.headers.getSetCookie()
      : [loginRes.headers.get("set-cookie") ?? ""].filter(Boolean);
  const cookie = extractCookie(setCookies);
  const session = (await loginRes.json()) as { csrf_token?: string };
  const csrf = session.csrf_token ?? "";
  if (!cookie || !csrf) {
    throw new Error("Không nhận được session cookie hoặc CSRF token.");
  }

  const devRes = await fetch(`${origin}/api/admin/devices`, {
    headers: { Cookie: cookie },
  });
  if (!devRes.ok) {
    throw new Error(`Không lấy được danh sách thiết bị (${devRes.status})`);
  }
  const devData = (await devRes.json()) as {
    devices?: Array<{ id: string; status?: string }>;
  };
  const target = devData.devices?.find((d) => d.id === opts.device);
  if (!target) {
    throw new Error(`Không tìm thấy thiết bị '${opts.device}' trong tài khoản.`);
  }
  console.log(
    `Thiết bị ${opts.device}: trạng thái hiện tại = ${target.status ?? "unknown"}`,
  );

  mkdirSync(dirname(opts.outPath), { recursive: true, mode: 0o700 });
  writeFileSync(
    opts.outPath,
    "index,request_id,text,submit_iso,status,error,rtt_ms,created_at,updated_at\n",
    { mode: 0o600 },
  );

  const results: CommandRecord[] = [];
  let stopRequested = false;
  process.on("SIGINT", () => {
    if (!stopRequested) {
      stopRequested = true;
      console.log("\nĐang dừng sau lệnh hiện tại và tổng hợp kết quả...");
    }
  });

  for (let i = 1; i <= opts.count && !stopRequested; i++) {
    const requestId = randomBytes(16).toString("hex");
    const text = buildText(i);
    const t0 = Date.now();
    const submitIso = new Date(t0).toISOString();

    let status = "submit_error";
    let error = "";
    let createdAt = "";
    let updatedAt = "";
    let rttMs = 0;

    try {
      const postRes = await fetch(
        `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/display`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookie,
            Origin: origin,
            "X-CSRF-Token": csrf,
          },
          body: JSON.stringify({ text, request_id: requestId }),
        },
      );

      if (!postRes.ok) {
        const body = await postRes.text();
        status = `http_${postRes.status}`;
        error = body.slice(0, 160);
        rttMs = Date.now() - t0;
      } else {
        const created = (await postRes.json()) as {
          status: string;
          error?: string;
          created_at?: string;
          updated_at?: string;
        };
        status = created.status;
        error = created.error ?? "";
        createdAt = created.created_at ?? "";
        updatedAt = created.updated_at ?? "";

        const deadline = t0 + opts.timeoutSec * 1000;
        while (!TERMINAL_STATUSES.has(status) && Date.now() < deadline) {
          await sleep(opts.pollMs);
          const pollRes = await fetch(
            `${origin}/api/admin/devices/${encodeURIComponent(opts.device)}/commands/${requestId}`,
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
        rttMs = Date.now() - t0;
        if (!TERMINAL_STATUSES.has(status)) {
          error = error || "POLL_TIMEOUT";
        }
      }
    } catch (e) {
      rttMs = Date.now() - t0;
      status = "network_error";
      error = e instanceof Error ? e.message : String(e);
    }

    const rec: CommandRecord = {
      index: i,
      requestId,
      text,
      submitIso,
      status,
      error,
      rttMs,
      createdAt,
      updatedAt,
    };
    results.push(rec);

    const line = [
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
      .join(",");
    appendFileSync(opts.outPath, line + "\n");

    console.log(
      `[${i}/${opts.count}] ${submitIso} id=${requestId.slice(0, 8)} status=${status} rtt=${rttMs}ms${error ? ` err=${error}` : ""}`,
    );

    if (i < opts.count && !stopRequested && opts.intervalSec > 0) {
      const elapsed = Date.now() - t0;
      const waitMs = Math.max(0, opts.intervalSec * 1000 - elapsed);
      const step = 500;
      for (let waited = 0; waited < waitMs && !stopRequested; waited += step) {
        await sleep(Math.min(step, waitMs - waited));
      }
    }
  }

  try {
    await fetch(`${origin}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "X-CSRF-Token": csrf,
      },
    });
  } catch {
    // ignore logout failure on exit
  }

  const okList = results.filter(
    (r) => r.status === "flushed" || r.status === "acknowledged",
  );
  const timedOutList = results.filter(
    (r) => r.status === "timed_out" || r.status === "expired",
  );
  const failedList = results.filter(
    (r) =>
      r.status !== "flushed" &&
      r.status !== "acknowledged" &&
      r.status !== "timed_out" &&
      r.status !== "expired",
  );
  const rtts = okList.map((r) => r.rttMs).sort((a, b) => a - b);

  console.log("\n=== TỔNG KẾT SOAK TEST ===");
  console.log(`Tổng đã gửi : ${results.length}`);
  console.log(`Thành công  : ${okList.length}`);
  console.log(`Quá hạn     : ${timedOutList.length}`);
  console.log(`Lỗi khác    : ${failedList.length}`);
  if (rtts.length > 0) {
    console.log(
      `RTT (ms)    : min=${rtts[0]}, p50=${percentile(rtts, 50)}, p95=${percentile(rtts, 95)}, max=${rtts[rtts.length - 1]}`,
    );
  }
  console.log(`File CSV    : ${opts.outPath}`);
}

main().catch((err) => {
  console.error("Lỗi:", err instanceof Error ? err.message : err);
  process.exit(1);
});

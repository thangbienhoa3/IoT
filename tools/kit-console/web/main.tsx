import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type Session = {
  user: { id: string; username: string };
  csrf_token: string;
  expires_at: string;
};
type Device = {
  id: string;
  presence: "online" | "stale" | "offline";
  transport: "mqtt" | "ws";
  paired: number;
  ip: string;
  firmware: string;
  boot_id: string | null;
  last_seen: number;
  running_partition?: "ota_0" | "ota_1";
  app_version?: string;
  ota_state?: "disabled" | "valid" | "ready" | "pending_verify" | "busy";
};
type Command = {
  device_id: string;
  command_id: string;
  request_id: string;
  text: string;
  status: "pending" | "sent" | "flushed" | "failed" | "timed_out";
  error_code: string | null;
  created_at: string;
  updated_at: string;
};
type DeviceEvent = {
  event_id: string;
  device_id: string;
  boot_id: string;
  event_type: string;
  received_at: string;
  payload: unknown;
};
type Snapshot = {
  devices: Device[];
  commands: Command[];
  ota_enabled?: boolean;
};
type Release = { id: string; sha256: string; version: string; size: number };
type OtaJob = {
  id: string;
  version: string;
  status: string;
  progress: number;
  target_partition: string;
  error_code: string | null;
};

const commandLabels: Record<Command["status"], string> = {
  pending: "Đang xếp hàng",
  sent: "Đang gửi tới kit (chờ xác nhận)",
  flushed: "Kit đã flush LCD",
  failed: "Thất bại",
  timed_out: "Quá hạn",
};
const presenceLabels = { online: "Online", stale: "Stale", offline: "Offline" };
const showTime = (value: string | number) =>
  new Date(
    typeof value === "string" && !value.includes("T")
      ? value.replace(" ", "T") + "Z"
      : value,
  ).toLocaleString("vi-VN");
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Yêu cầu không thành công.";

async function api<T>(
  path: string,
  onUnauthorized: () => void,
  options?: {
    body: unknown;
    csrf?: string;
    binary?: { version: string; sha256: string; file: File };
  },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      credentials: "same-origin",
      method: options ? "POST" : "GET",
      headers: options
        ? {
            ...(options.binary
              ? {
                  "Content-Type": "application/octet-stream",
                  "X-Firmware-Version": options.binary.version,
                  "X-Firmware-Sha256": options.binary.sha256,
                }
              : { "Content-Type": "application/json" }),
            ...(options.csrf ? { "X-CSRF-Token": options.csrf } : {}),
          }
        : undefined,
      body:
        options?.binary?.file ??
        (options ? JSON.stringify(options.body) : undefined),
    });
  } catch {
    throw new Error("Không kết nối được với máy chủ.");
  }
  if (response.status === 401) onUnauthorized();
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.message ?? "Máy chủ không thể xử lý yêu cầu.");
  }
  if (response.status === 204) return undefined as T;
  return response.json().catch(() => {
    throw new Error("Máy chủ trả về dữ liệu không hợp lệ.");
  });
}

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function login(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onLogin(
        await api<Session>("auth/login", () => {}, {
          body: { username, password },
        }),
      );
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setPassword("");
      setBusy(false);
    }
  }
  return (
    <section className="login">
      <h2>Đăng nhập</h2>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <form onSubmit={login}>
        <label>
          Tên đăng nhập
          <input
            autoComplete="username"
            value={username}
            required
            maxLength={64}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label>
          Mật khẩu
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            required
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button disabled={busy}>
          {busy ? "Đang đăng nhập…" : "Đăng nhập"}
        </button>
      </form>
    </section>
  );
}

const otaLabels: Record<string, string> = {
  pending: "Đang xếp hàng",
  sent: "Đã gửi lệnh",
  accepted: "Kit đã nhận lệnh",
  downloading: "Đang tải",
  verified: "Đã xác minh ảnh",
  rebooting: "Đang khởi động lại",
  completed: "Đã chạy bản mới",
  failed: "Thất bại",
  timed_out: "Quá hạn",
};
const otaTerminal = new Set(["completed", "failed", "timed_out"]);

function OtaPanel({
  device,
  session,
  endSession,
  fresh,
}: {
  device: Device;
  session: Session;
  endSession: () => void;
  fresh: boolean;
}) {
  const path = `admin/devices/${device.id}/ota`;
  const [releases, setReleases] = useState<Release[]>([]);
  const [jobs, setJobs] = useState<OtaJob[]>([]);
  const [selected, setSelected] = useState("");
  const [version, setVersion] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sha256, setSha256] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const result = await api<{ jobs: OtaJob[] }>(path, endSession);
        if (!stopped) {
          setJobs(result.jobs);
          setPollError("");
        }
      } catch (e) {
        if (!stopped) setPollError(errorText(e));
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 1500);
      }
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, endSession, refresh]);

  useEffect(() => {
    let stopped = false;
    void api<{ releases: Release[] }>("admin/ota/releases", endSession)
      .then((result) => {
        if (!stopped) setReleases(result.releases);
      })
      .catch((e) => {
        if (!stopped) setError(errorText(e));
      });
    return () => {
      stopped = true;
    };
  }, [endSession]);

  useEffect(() => {
    let stopped = false;
    if (!file) return;
    async function digest(image: File) {
      try {
        if (image.size < 304 || image.size > 0x3f0000)
          throw new Error("Kích thước ảnh phải từ 304 đến 4.128.768 byte.");
        if (!crypto.subtle)
          throw new Error("Hãy mở Kit Console qua HTTPS để tính SHA-256.");
        const bytes = await crypto.subtle.digest(
          "SHA-256",
          await image.arrayBuffer(),
        );
        const hex = Array.from(new Uint8Array(bytes), (n) =>
          n.toString(16).padStart(2, "0"),
        ).join("");
        if (!stopped) setSha256(hex);
      } catch (e) {
        if (!stopped) setError(errorText(e));
      }
    }
    void digest(file);
    return () => {
      stopped = true;
    };
  }, [file]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy || !file || !sha256) return;
    setBusy(true);
    setError("");
    try {
      const release = await api<Release>("admin/ota/releases", endSession, {
        body: null,
        csrf: session.csrf_token,
        binary: { file, version, sha256 },
      });
      setReleases((previous) => [
        release,
        ...previous.filter((item) => item.id !== release.id),
      ]);
      setSelected(release.id);
      setFile(null);
      setSha256("");
      form.reset();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const release = releases.find((item) => item.id === selected);
  const canStart =
    !busy &&
    fresh &&
    !pollError &&
    device.paired &&
    device.presence === "online" &&
    device.ota_state === "ready" &&
    !!release &&
    release.version !== device.app_version &&
    !jobs.some((job) => !otaTerminal.has(job.status));
  async function start() {
    if (
      !canStart ||
      !release ||
      !confirm(
        `Cập nhật ${device.id} lên ${release.version}? Kit sẽ tự khởi động lại.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const job = await api<OtaJob>(path, endSession, {
        body: { release_id: release.id },
        csrf: session.csrf_token,
      });
      setJobs((previous) => [
        { ...job, progress: 0 },
        ...previous.filter((item) => item.id !== job.id),
      ]);
      setRefresh((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Cập nhật firmware (OTA)</h2>
      <p>
        Đang chạy {device.app_version ?? "chưa xác định"} ·{" "}
        {device.running_partition ?? "chưa rõ ô boot"}
      </p>
      {device.ota_state !== "ready" && (
        <p className="hint">
          {device.ota_state === "pending_verify"
            ? "Kit đang tự kiểm bản mới."
            : device.ota_state === "busy"
              ? "Kit đang cập nhật."
              : "Kit chưa cho phép kích hoạt OTA."}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {pollError && (
        <p className="error" role="alert">
          {pollError}
        </p>
      )}
      <form onSubmit={(event) => void upload(event)}>
        <label>
          Phiên bản nhúng trong ảnh
          <input
            required
            maxLength={31}
            value={version}
            onChange={(event) => setVersion(event.target.value)}
          />
        </label>
        <label>
          Ảnh ứng dụng ESP32-S3 (.bin)
          <input
            type="file"
            accept=".bin,application/octet-stream"
            disabled={busy}
            onChange={(event) => {
              setSha256("");
              setError("");
              setFile(event.target.files?.[0] ?? null);
            }}
          />
        </label>
        {sha256 && (
          <p className="ota-digest">
            SHA-256 <code>{sha256}</code>
          </p>
        )}
        <button disabled={busy || !sha256 || !version.trim()}>
          Lưu bản firmware
        </button>
      </form>
      <label>
        Bản firmware đã lưu
        <select
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">Chọn một phiên bản</option>
          {releases.map((item) => (
            <option key={item.id} value={item.id}>
              {item.version} · {item.size.toLocaleString("vi-VN")} byte
            </option>
          ))}
        </select>
      </label>
      {release && (
        <p className="ota-digest">
          SHA-256 <code>{release.sha256}</code>
        </p>
      )}
      <button type="button" disabled={!canStart} onClick={() => void start()}>
        Kích hoạt OTA
      </button>
      {jobs.length > 0 && (
        <ul className="ota-jobs" aria-label="Lịch sử cập nhật firmware">
          {jobs.map((job) => (
            <li key={job.id}>
              <strong>{job.version}</strong> · {job.target_partition} ·{" "}
              {otaLabels[job.status] ?? job.status} {job.progress}%{" "}
              {job.error_code && <code>{job.error_code}</code>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Dashboard({
  session,
  endSession,
}: {
  session: Session;
  endSession: () => void;
}) {
  const [data, setData] = useState<Snapshot>({ devices: [], commands: [] });
  const [eventFeed, setEventFeed] = useState<{
    path: string;
    events: DeviceEvent[];
  }>();
  const [onlySelected, setOnlySelected] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [pollError, setPollError] = useState("");
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [code, setCode] = useState("");
  const [content, setContent] = useState("");

  const device = data.devices.find((kit) => kit.id === selected);
  const eventPath =
    onlySelected && device
      ? `admin/devices/${device.id}/events`
      : "admin/device-events";
  const events = eventFeed?.path === eventPath ? eventFeed.events : undefined;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [snapshot, eventFeed] = await Promise.all([
          api<Snapshot>("admin/devices", endSession),
          api<{ events: DeviceEvent[] }>(eventPath, endSession),
        ]);
        if (stopped) return;
        setData(snapshot);
        setEventFeed({ path: eventPath, events: eventFeed.events });
        setFresh(true);
        setPollError("");
      } catch (failure) {
        if (stopped) return;
        setFresh(false);
        setPollError(errorText(failure));
      } finally {
        if (!stopped) timer = setTimeout(() => void refresh(), 1500);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [endSession, eventPath, refreshVersion]);

  async function perform(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(path, endSession, { body, csrf: session.csrf_token });
      if (path === "auth/logout") {
        endSession();
      } else {
        if (path === "admin/pair") setCode("");
        setRefreshVersion((version) => version + 1);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const byteLength = new TextEncoder().encode(content).length;
  const canSend =
    fresh &&
    !busy &&
    !!device?.paired &&
    device.presence === "online" &&
    device.ota_state !== "busy" &&
    !!content.trim() &&
    byteLength <= 128;

  return (
    <>
      <header className="account">
        <span>
          Tài khoản <strong>{session.user.username}</strong>
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void perform("auth/logout", {})}
        >
          Đăng xuất
        </button>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {pollError && (
        <p role="alert" className="error">
          {pollError}
        </p>
      )}
      <section>
        <h2>
          Thiết bị <small>{data.devices.length}</small>
        </h2>
        {!data.devices.length && (
          <p>
            {fresh
              ? "Tài khoản chưa có kit đã đăng ký."
              : "Đang tải danh sách kit…"}
          </p>
        )}
        <div className="devices">
          {data.devices.map((kit) => (
            <button
              type="button"
              className={selected === kit.id ? "device active" : "device"}
              key={kit.id}
              aria-pressed={selected === kit.id}
              onClick={() => {
                setSelected(kit.id);
                setCode("");
              }}
            >
              <strong>{kit.id}</strong>
              <span className={kit.paired ? kit.presence : "stale"}>
                {kit.paired ? presenceLabels[kit.presence] : "Chờ ghép nối"}
              </span>
              <span>
                {kit.transport === "mqtt" ? "MQTT" : "WebSocket"} · IP{" "}
                {kit.ip || "chưa có"}
              </span>
              <span>
                Firmware {kit.firmware || "chưa có"}
                {kit.boot_id && ` · Boot ID ${kit.boot_id}`}
              </span>
              <span>
                Liên lạc cuối{" "}
                {kit.last_seen ? showTime(kit.last_seen) : "chưa có"}
              </span>
            </button>
          ))}
        </div>
      </section>
      {device && (
        <section>
          <h2>{device.id}</h2>
          {!device.paired ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy)
                  void perform("admin/pair", { device_id: device.id, code });
              }}
            >
              <label>
                Mã ghép nối trên LCD
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  pattern="[0-9]{8}"
                  maxLength={8}
                  required
                  inputMode="numeric"
                />
              </label>
              <button disabled={busy}>Ghép nối kit</button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!canSend) return;
                const request_id = Array.from(
                  crypto.getRandomValues(new Uint8Array(16)),
                  (byte) => byte.toString(16).padStart(2, "0"),
                ).join("");
                void perform(`admin/devices/${device.id}/display`, {
                  request_id,
                  text: content,
                });
              }}
            >
              <label>
                Nội dung LCD
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  aria-describedby="byte-count"
                  required
                />
              </label>
              <p id="byte-count" className={byteLength > 128 ? "stale" : ""}>
                {byteLength}/128 byte UTF-8
              </p>
              <button disabled={!canSend}>Gửi lên LCD</button>
            </form>
          )}
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  "Xóa đăng ký kit? Sau đó mở portal trên kit và chọn ghép nối lại.",
                )
              )
                void perform(`admin/devices/${device.id}/reset`, {});
            }}
          >
            Xóa đăng ký / ghép nối lại
          </button>
        </section>
      )}
      {device?.transport === "mqtt" && data.ota_enabled && (
        <OtaPanel
          key={device.id}
          device={device}
          session={session}
          endSession={endSession}
          fresh={fresh}
        />
      )}
      <section>
        <h2>Lịch sử lệnh</h2>
        {!data.commands.length && <p>Chưa có lệnh LCD.</p>}
        {!!data.commands.length && (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Kit / mã lệnh</th>
                  <th>Nội dung</th>
                  <th>Thời gian</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {data.commands.map((command) => (
                  <tr key={command.command_id}>
                    <td>
                      {command.device_id}
                      <br />
                      <small>
                        Lệnh {command.command_id}
                        <br />
                        Yêu cầu {command.request_id}
                      </small>
                    </td>
                    <td>{command.text}</td>
                    <td>
                      {showTime(command.created_at)}
                      <br />
                      <small>Cập nhật {showTime(command.updated_at)}</small>
                    </td>
                    <td>
                      <span className={`command-status ${command.status}`}>
                        {commandLabels[command.status]}
                      </span>
                      {command.error_code && (
                        <p className="hint">
                          Mã lỗi <code>{command.error_code}</code>
                        </p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          Khi kit báo đã flush, hãy quan sát LCD thật để xác nhận nội dung hiển
          thị.
        </p>
      </section>
      <section>
        <h2>
          Sự kiện từ thiết bị (<code>device.test</code>)
        </h2>
        <label className="event-filter">
          <input
            type="checkbox"
            checked={onlySelected && !!device}
            disabled={!device}
            onChange={(event) => setOnlySelected(event.target.checked)}
          />
          {device
            ? `Chỉ xem sự kiện của kit ${device.id}`
            : "Chọn kit để lọc sự kiện"}
        </label>
        {!events && <p>Đang tải sự kiện…</p>}
        {events?.length === 0 && <p>Chưa có sự kiện thử.</p>}
        {!!events?.length && (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Mã sự kiện / loại</th>
                  <th>Kit / phiên khởi động</th>
                  <th>Thời gian nhận</th>
                  <th>Dữ liệu</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={`${event.device_id}:${event.event_id}`}>
                    <td>
                      {event.event_id}
                      <br />
                      <code>{event.event_type}</code>
                    </td>
                    <td>
                      {event.device_id}
                      <br />
                      <small>{event.boot_id}</small>
                    </td>
                    <td>{showTime(event.received_at)}</td>
                    <td>
                      <code>{JSON.stringify(event.payload)}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function Console() {
  const [session, setSession] = useState<Session | null>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const endSession = useCallback(() => {
    setSession((current) => (current === session ? null : current));
  }, [session]);
  useEffect(() => {
    let stopped = false;
    let unauthorized = false;
    setError("");
    void api<Session>("auth/me", () => {
      unauthorized = true;
    })
      .then((value) => {
        if (!stopped) setSession(value);
      })
      .catch((failure) => {
        if (stopped) return;
        setSession(null);
        if (!unauthorized) setError(errorText(failure));
      });
    return () => {
      stopped = true;
    };
  }, [attempt]);
  return (
    <main>
      <header className="brand">
        <span className="eyebrow">PHÒNG THỬ NGHIỆM · ESP32-S3</span>
        <h1>
          Kit Console<span className="dot">.</span>
        </h1>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}{" "}
          <button
            onClick={() => {
              setSession(undefined);
              setAttempt(attempt + 1);
            }}
          >
            Thử lại
          </button>
        </p>
      )}
      {session === undefined ? (
        <p>Đang kiểm tra phiên…</p>
      ) : session === null ? (
        <Login
          onLogin={(value) => {
            setError("");
            setSession(value);
          }}
        />
      ) : (
        <Dashboard session={session} endSession={endSession} />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Console />);

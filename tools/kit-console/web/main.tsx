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
type Snapshot = { devices: Device[]; commands: Command[] };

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
  options?: { body: unknown; csrf?: string },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      credentials: "same-origin",
      method: options ? "POST" : "GET",
      headers: options
        ? {
            "Content-Type": "application/json",
            ...(options.csrf ? { "X-CSRF-Token": options.csrf } : {}),
          }
        : undefined,
      body: options ? JSON.stringify(options.body) : undefined,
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

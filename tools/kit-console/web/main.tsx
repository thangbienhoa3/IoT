import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircleIcon,
  ClockIcon,
  CpuIcon,
  LogOutIcon,
  RefreshIcon,
  SendIcon,
  ShieldIcon,
  UploadIcon,
} from "./icons.js";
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
  sent: "Đang gửi tới kit",
  flushed: "Kit đã flush LCD",
  failed: "Thất bại",
  timed_out: "Quá hạn",
};

const presenceLabels: Record<Device["presence"], string> = {
  online: "Trực tuyến",
  stale: "Chậm tín hiệu",
  offline: "Ngoại tuyến",
};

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

function CommandStatusBadge({ status }: { status: Command["status"] }) {
  return (
    <span className={`badge badge-${status}`}>
      {status === "flushed" ? (
        <CheckCircleIcon width={13} height={13} />
      ) : status === "failed" || status === "timed_out" ? (
        <AlertCircleIcon width={13} height={13} />
      ) : (
        <ClockIcon width={13} height={13} />
      )}
      {commandLabels[status]}
    </span>
  );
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
    <div className="login-wrap">
      <section className="login-card" aria-labelledby="login-heading">
        <div className="login-header">
          <div className="brand-row">
            <span className="brand-mark">
              <ShieldIcon width={18} height={18} />
            </span>
            <span className="brand-tag">ESP32-S3 · ACCESS CONSOLE</span>
          </div>
          <h2 id="login-heading">Đăng nhập quản trị</h2>
          <p>Kết nối và điều khiển thiết bị thuộc tài khoản của bạn.</p>
        </div>
        {error && (
          <div className="alert alert-error" role="alert">
            <span className="alert-content">
              <AlertCircleIcon />
              <span>{error}</span>
            </span>
          </div>
        )}
        <form onSubmit={login}>
          <label className="field">
            <span className="field-label">Tên đăng nhập</span>
            <input
              autoComplete="username"
              value={username}
              required
              maxLength={64}
              placeholder="Nhập tên tài khoản"
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Mật khẩu</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              required
              placeholder="••••••••"
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <button className="btn btn-primary btn-full" disabled={busy}>
            {busy ? "Đang xác thực…" : "Đăng nhập"}
          </button>
        </form>
      </section>
    </div>
  );
}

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
    <section className="panel" aria-labelledby="ota-heading">
      <div className="panel-header">
        <h2 id="ota-heading" className="panel-title">
          <UploadIcon />
          Cập nhật firmware (OTA)
        </h2>
        <div className="device-chips" style={{ marginBottom: 0 }}>
          <span className="mono-chip">
            App {device.app_version ?? "chưa rõ"}
          </span>
          <span className="mono-chip">
            Ô boot {device.running_partition ?? "chưa rõ"}
          </span>
        </div>
      </div>

      {device.ota_state !== "ready" && (
        <div className="alert alert-warn">
          <span className="alert-content">
            <AlertCircleIcon />
            <span>
              {device.ota_state === "pending_verify"
                ? "Kit đang tự kiểm bản firmware mới (60 giây)."
                : device.ota_state === "busy"
                  ? "Kit đang trong quá trình cập nhật OTA."
                  : "Kit chưa cho phép kích hoạt OTA."}
            </span>
          </span>
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          <span className="alert-content">
            <AlertCircleIcon />
            <span>{error}</span>
          </span>
        </div>
      )}
      {pollError && (
        <div className="alert alert-error" role="alert">
          <span className="alert-content">
            <AlertCircleIcon />
            <span>{pollError}</span>
          </span>
        </div>
      )}

      <div className="ota-grid">
        <form
          className="ota-subcard"
          onSubmit={(event) => void upload(event)}
        >
          <h3>1. Tải &amp; lưu ảnh firmware</h3>
          <label className="field">
            <span className="field-label">Phiên bản nhúng trong ảnh</span>
            <input
              required
              maxLength={31}
              placeholder="Ví dụ: 0.2.2"
              value={version}
              onChange={(event) => setVersion(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Ảnh ứng dụng ESP32-S3 (.bin)</span>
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
              SHA-256 đã tính trên trình duyệt
              <code>{sha256}</code>
            </p>
          )}
          <button
            className="btn btn-secondary btn-full"
            disabled={busy || !sha256 || !version.trim()}
          >
            <UploadIcon />
            Lưu bản firmware
          </button>
        </form>

        <div className="ota-subcard">
          <h3>2. Chọn bản &amp; kích hoạt</h3>
          <label className="field">
            <span className="field-label">Bản firmware đã lưu</span>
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
              SHA-256 của bản chọn
              <code>{release.sha256}</code>
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary btn-full"
            disabled={!canStart}
            onClick={() => void start()}
          >
            Kích hoạt OTA
          </button>
        </div>
      </div>

      {jobs.length > 0 && (
        <ul className="ota-jobs" aria-label="Lịch sử cập nhật firmware">
          {jobs.map((job) => (
            <li key={job.id} className="ota-job-item">
              <div className="ota-job-top">
                <span>
                  <strong className="mono">{job.version}</strong>{" "}
                  <span className="sub-text" style={{ display: "inline" }}>
                    → {job.target_partition}
                  </span>
                </span>
                <span className={`badge badge-${job.status}`}>
                  {otaLabels[job.status] ?? job.status} · {job.progress}%
                </span>
              </div>
              <div className="progress-track" aria-hidden="true">
                <div
                  className={`progress-fill ${
                    job.status === "failed" || job.status === "timed_out"
                      ? "over"
                      : ""
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                />
              </div>
              {job.error_code && (
                <span className="sub-text">
                  Mã lỗi <code className="mono">{job.error_code}</code>
                </span>
              )}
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
  const [notice, setNotice] = useState("");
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

  // Auto-select first device for immediate workspace readiness
  useEffect(() => {
    const first = data.devices[0];
    if (!selected && first) {
      setSelected(first.id);
    }
  }, [data.devices, selected]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [snapshot, feed] = await Promise.all([
          api<Snapshot>("admin/devices", endSession),
          api<{ events: DeviceEvent[] }>(eventPath, endSession),
        ]);
        if (stopped) return;
        setData(snapshot);
        setEventFeed({ path: eventPath, events: feed.events });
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

  async function perform(path: string, body: unknown, okMessage?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, endSession, { body, csrf: session.csrf_token });
      if (path === "auth/logout") {
        endSession();
      } else {
        if (path === "admin/pair") setCode("");
        if (okMessage) setNotice(okMessage);
        setRefreshVersion((version) => version + 1);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const byteLength = new TextEncoder().encode(content).length;
  const byteRatio = Math.min(100, Math.round((byteLength / 128) * 100));
  const canSend =
    fresh &&
    !busy &&
    !!device?.paired &&
    device.presence === "online" &&
    device.ota_state !== "busy" &&
    !!content.trim() &&
    byteLength <= 128;

  const onlineCount = data.devices.filter(
    (d) => d.paired && d.presence === "online",
  ).length;
  const flushedCount = data.commands.filter(
    (c) => c.status === "flushed",
  ).length;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-row">
            <span className="brand-mark">
              <CpuIcon width={18} height={18} />
            </span>
            <h1 className="brand-title">
              Kit Console
              <span className="brand-tag">ESP32-S3</span>
            </h1>
          </div>
          <div className="topbar-actions">
            <span
              className={`sync-pill ${pollError ? "degraded" : ""}`}
              role="status"
              aria-atomic="true"
            >
              <span className="sync-dot" aria-hidden="true" />
              {pollError
                ? "Mất đồng bộ"
                : fresh
                  ? "Đồng bộ trực tiếp"
                  : "Đang kết nối…"}
            </span>
            <span className="account-chip">
              Tài khoản <strong>{session.user.username}</strong>
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={() => void perform("auth/logout", {})}
            >
              <LogOutIcon width={15} height={15} />
              Đăng xuất
            </button>
          </div>
        </div>
      </header>

      <main className="container">
        {error && (
          <div role="alert" className="alert alert-error">
            <span className="alert-content">
              <AlertCircleIcon />
              <span>{error}</span>
            </span>
          </div>
        )}
        {pollError && (
          <div role="alert" className="alert alert-warn">
            <span className="alert-content">
              <AlertCircleIcon />
              <span>{pollError}</span>
            </span>
          </div>
        )}
        {notice && (
          <div role="status" className="alert alert-success">
            <span className="alert-content">
              <CheckCircleIcon />
              <span>{notice}</span>
            </span>
          </div>
        )}

        <section className="kpi-grid" aria-label="Tổng quan trạng thái">
          <div className="kpi-card">
            <span className="kpi-label">Thiết bị sở hữu</span>
            <span className="kpi-value">{data.devices.length}</span>
            <span className="kpi-sub">Đã gán cho tài khoản</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Đang trực tuyến</span>
            <span className="kpi-value accent">{onlineCount}</span>
            <span className="kpi-sub">Heartbeat còn tươi</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Lệnh gần đây</span>
            <span className="kpi-value">{data.commands.length}</span>
            <span className="kpi-sub">{flushedCount} đã flush LCD</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Sự kiện device.test</span>
            <span className="kpi-value">{events ? events.length : "—"}</span>
            <span className="kpi-sub">
              {onlySelected && device ? `Lọc theo ${device.id}` : "Toàn bộ kit"}
            </span>
          </div>
        </section>

        <div className="workspace">
          <section className="panel" aria-labelledby="devices-heading">
            <div className="panel-header">
              <h2 id="devices-heading" className="panel-title">
                <CpuIcon />
                Thiết bị
              </h2>
              <span className="count-pill">{data.devices.length}</span>
            </div>

            {!fresh && !data.devices.length ? (
              <div
                className="skeleton-stack"
                role="status"
                aria-busy="true"
                aria-label="Đang tải danh sách kit"
              >
                <div className="skeleton" />
                <div className="skeleton" />
              </div>
            ) : !data.devices.length ? (
              <div className="empty-state">
                <CpuIcon />
                <p>Tài khoản chưa có kit đã đăng ký.</p>
              </div>
            ) : (
              <div className="device-list">
                {data.devices.map((kit) => {
                  const statusClass = kit.paired ? kit.presence : "stale";
                  const statusLabel = kit.paired
                    ? presenceLabels[kit.presence]
                    : "Chờ ghép nối";
                  return (
                    <button
                      type="button"
                      className={
                        selected === kit.id
                          ? "device-card active"
                          : "device-card"
                      }
                      key={kit.id}
                      aria-pressed={selected === kit.id}
                      onClick={() => {
                        setSelected(kit.id);
                        setCode("");
                        setNotice("");
                      }}
                    >
                      <div className="device-card-top">
                        <span className="device-id">{kit.id}</span>
                        <span className={`badge badge-${statusClass}`}>
                          <span className="badge-dot" aria-hidden="true" />
                          {statusLabel}
                        </span>
                      </div>
                      <div className="device-meta">
                        <div className="device-meta-item">
                          <span>Giao thức</span>
                          <strong>
                            {kit.transport === "mqtt" ? "MQTT/TLS" : "WebSocket"}
                          </strong>
                        </div>
                        <div className="device-meta-item">
                          <span>Địa chỉ IP</span>
                          <strong>{kit.ip || "chưa có"}</strong>
                        </div>
                        <div className="device-meta-item">
                          <span>Firmware</span>
                          <strong>{kit.app_version || kit.firmware || "chưa có"}</strong>
                        </div>
                        <div className="device-meta-item">
                          <span>Boot ID</span>
                          <strong>{kit.boot_id || "—"}</strong>
                        </div>
                        <div className="device-meta-item device-meta-full">
                          <span>Liên lạc cuối</span>
                          <strong>
                            {kit.last_seen ? showTime(kit.last_seen) : "chưa có"}
                          </strong>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <div className="control-stack">
            {device ? (
              <>
                <section className="panel" aria-labelledby="control-heading">
                  <div className="panel-header">
                    <h2 id="control-heading" className="panel-title mono">
                      {device.id}
                    </h2>
                    <span
                      className={`badge badge-${
                        device.paired ? device.presence : "stale"
                      }`}
                    >
                      <span className="badge-dot" aria-hidden="true" />
                      {device.paired
                        ? presenceLabels[device.presence]
                        : "Chờ ghép nối"}
                    </span>
                  </div>

                  <div className="device-chips">
                    <span className="mono-chip">
                      {device.transport === "mqtt" ? "MQTT/TLS" : "WebSocket"}
                    </span>
                    <span className="mono-chip">
                      IP {device.ip || "chưa có"}
                    </span>
                    <span className="mono-chip">
                      FW {device.app_version || device.firmware || "chưa có"}
                    </span>
                    {device.running_partition && (
                      <span className="mono-chip">
                        {device.running_partition}
                      </span>
                    )}
                    {device.ota_state && (
                      <span className="mono-chip">OTA: {device.ota_state}</span>
                    )}
                  </div>

                  {!device.paired ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!busy)
                          void perform(
                            "admin/pair",
                            { device_id: device.id, code },
                            `Đã ghép nối thành công với ${device.id}.`,
                          );
                      }}
                    >
                      <label className="field">
                        <span className="field-label">
                          Mã ghép nối 8 chữ số trên LCD
                        </span>
                        <input
                          className="otp-input"
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                          pattern="[0-9]{8}"
                          maxLength={8}
                          placeholder="00000000"
                          required
                          inputMode="numeric"
                        />
                      </label>
                      <button className="btn btn-primary" disabled={busy}>
                        Ghép nối kit
                      </button>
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
                        void perform(
                          `admin/devices/${device.id}/display`,
                          { request_id, text: content },
                          `Đã gửi lệnh hiển thị LCD tới ${device.id}.`,
                        );
                      }}
                    >
                      <label className="field">
                        <span className="field-label">
                          Nội dung hiển thị lên LCD
                        </span>
                        <textarea
                          value={content}
                          onChange={(e) => setContent(e.target.value)}
                          aria-describedby="byte-count"
                          placeholder="Nhập văn bản tiếng Việt tối đa 128 byte UTF-8…"
                          required
                        />
                      </label>
                      <div
                        id="byte-count"
                        className={`byte-meter-row ${byteLength > 128 ? "over" : ""}`}
                      >
                        <div className="progress-track" aria-hidden="true">
                          <div
                            className={`progress-fill ${
                              byteLength > 128
                                ? "over"
                                : byteLength > 100
                                  ? "warn"
                                  : ""
                            }`}
                            style={{ width: `${byteRatio}%` }}
                          />
                        </div>
                        <span>{byteLength}/128 byte UTF-8</span>
                      </div>
                      <div className="form-actions">
                        <button
                          className="btn btn-primary"
                          disabled={!canSend}
                        >
                          <SendIcon width={15} height={15} />
                          Gửi lên LCD
                        </button>
                        {device.presence !== "online" && (
                          <span className="sub-text">
                            Kit cần trạng thái trực tuyến để nhận lệnh mới.
                          </span>
                        )}
                      </div>
                    </form>
                  )}

                  <div className="danger-zone">
                    <p>
                      Thu hồi token và đặt lại ghép nối cho thiết bị này.
                    </p>
                    <button
                      className="btn btn-danger-ghost btn-sm"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (
                          confirm(
                            "Xóa đăng ký kit? Sau đó mở portal trên kit và chọn ghép nối lại.",
                          )
                        )
                          void perform(
                            `admin/devices/${device.id}/reset`,
                            {},
                            `Đã xóa đăng ký cho ${device.id}.`,
                          );
                      }}
                    >
                      Xóa đăng ký / ghép nối lại
                    </button>
                  </div>
                </section>

                {device.transport === "mqtt" && data.ota_enabled && (
                  <OtaPanel
                    key={device.id}
                    device={device}
                    session={session}
                    endSession={endSession}
                    fresh={fresh}
                  />
                )}
              </>
            ) : (
              <section className="panel">
                <div className="empty-state">
                  <CpuIcon />
                  <p>Chọn một thiết bị ở danh sách bên trái để điều khiển.</p>
                </div>
              </section>
            )}
          </div>
        </div>

        <div className="logs-section">
          <section className="panel" aria-labelledby="commands-heading">
            <div className="panel-header">
              <h2 id="commands-heading" className="panel-title">
                <SendIcon />
                Lịch sử lệnh LCD
              </h2>
              <span className="count-pill">{data.commands.length}</span>
            </div>
            {!data.commands.length ? (
              <div className="empty-state">
                <SendIcon />
                <p>Chưa có lệnh LCD nào được gửi.</p>
              </div>
            ) : (
              <div className="table-wrap">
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
                          <strong className="mono">{command.device_id}</strong>
                          <span className="sub-text mono">
                            CMD {command.command_id}
                          </span>
                          <span className="sub-text mono">
                            REQ {command.request_id}
                          </span>
                        </td>
                        <td>{command.text}</td>
                        <td>
                          <span className="mono">
                            {showTime(command.created_at)}
                          </span>
                          <span className="sub-text">
                            Cập nhật {showTime(command.updated_at)}
                          </span>
                        </td>
                        <td>
                          <CommandStatusBadge status={command.status} />
                          {command.error_code && (
                            <span className="sub-text">
                              Mã lỗi{" "}
                              <code className="mono">{command.error_code}</code>
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="hint">
              Khi kit báo đã flush, hãy quan sát LCD thật để xác nhận nội dung
              hiển thị vật lý.
            </p>
          </section>

          <section className="panel" aria-labelledby="events-heading">
            <div className="panel-header">
              <h2 id="events-heading" className="panel-title">
                <ActivityIcon />
                Sự kiện từ thiết bị (<code className="mono">device.test</code>)
              </h2>
              <label className="event-filter">
                <input
                  type="checkbox"
                  checked={onlySelected && !!device}
                  disabled={!device}
                  onChange={(event) => setOnlySelected(event.target.checked)}
                />
                {device
                  ? `Chỉ xem kit ${device.id}`
                  : "Chọn kit để lọc sự kiện"}
              </label>
            </div>
            {!events ? (
              <div
                className="skeleton-stack"
                role="status"
                aria-busy="true"
                aria-label="Đang tải sự kiện"
              >
                <div className="skeleton" />
              </div>
            ) : events.length === 0 ? (
              <div className="empty-state">
                <ActivityIcon />
                <p>Chưa có sự kiện thử nào được ghi nhận.</p>
              </div>
            ) : (
              <div className="table-wrap">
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
                          <span className="mono">{event.event_id}</span>
                          <span className="sub-text mono">
                            {event.event_type}
                          </span>
                        </td>
                        <td>
                          <strong className="mono">{event.device_id}</strong>
                          <span className="sub-text mono">{event.boot_id}</span>
                        </td>
                        <td className="mono">{showTime(event.received_at)}</td>
                        <td>
                          <code className="payload-code">
                            {JSON.stringify(event.payload)}
                          </code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </main>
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

  if (session) {
    return (
      <div className="app-shell">
        <Dashboard session={session} endSession={endSession} />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-row">
            <span className="brand-mark">
              <CpuIcon width={18} height={18} />
            </span>
            <h1 className="brand-title">
              Kit Console
              <span className="brand-tag">ESP32-S3</span>
            </h1>
          </div>
        </div>
      </header>
      <main className="container">
        {error && (
          <div role="alert" className="alert alert-error">
            <span className="alert-content">
              <AlertCircleIcon />
              <span>{error}</span>
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setSession(undefined);
                setAttempt(attempt + 1);
              }}
            >
              <RefreshIcon width={14} height={14} />
              Thử lại
            </button>
          </div>
        )}
        {session === undefined ? (
          <div className="login-wrap">
            <div
              className="login-card skeleton-stack"
              role="status"
              aria-busy="true"
              aria-label="Đang kiểm tra phiên đăng nhập"
            >
              <div className="skeleton" />
              <div className="skeleton" />
            </div>
          </div>
        ) : (
          <Login
            onLogin={(value) => {
              setError("");
              setSession(value);
            }}
          />
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Console />);

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircleIcon,
  ClockIcon,
  CpuIcon,
  FaceIcon,
  LogOutIcon,
  RefreshIcon,
  SendIcon,
  UploadIcon,
} from "./icons.js";
import { api, errorText, showTime } from "./api.js";
import { DoorPanel } from "./door-panel.js";
import type { DoorPresence } from "../src/mqtt-protocol.js";
import { FacePanel, type FaceDevice } from "./face-panel.js";

type Session = {
  user: { id: string; username: string };
  csrf_token: string;
  expires_at: string;
};
type Device = FaceDevice & {
  presence: "online" | "stale" | "offline";
  transport: "mqtt" | "ws";
  paired: number;
  door?: DoorPresence | null;
  ip: string;
  firmware: string;
  last_seen: number;
  running_partition?: "ota_0" | "ota_1";
  app_version?: string;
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

type WorkspaceTab = "control" | "face" | "ota" | "logs";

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
  const userId = useId();
  const passId = useId();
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
      <section className="login-surface" aria-labelledby="login-heading">
        <div className="login-header">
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
          <div className="field">
            <label className="field-label" htmlFor={userId}>
              Tên đăng nhập
            </label>
            <input
              id={userId}
              autoComplete="username"
              value={username}
              required
              maxLength={64}
              placeholder="Nhập tên tài khoản"
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={passId}>
              Mật khẩu
            </label>
            <input
              id={passId}
              type="password"
              autoComplete="current-password"
              value={password}
              required
              placeholder="Nhập mật khẩu"
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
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
  const versionId = useId();
  const fileId = useId();
  const releaseId = useId();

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
    <>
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

      <div className="section-block">
        <div className="section-head">
          <h3 className="section-title">Triển khai bản cập nhật</h3>
          <span className="section-count mono">
            Đang chạy: {device.app_version ?? "chưa rõ"} · Phân vùng:{" "}
            {device.running_partition ?? "chưa rõ"}
          </span>
        </div>

        <div className="ota-split">
          <form className="ota-col" onSubmit={(event) => void upload(event)}>
            <h3>Bước 1: Tải và lưu ảnh firmware</h3>
            <div className="field">
              <label className="field-label" htmlFor={versionId}>
                Phiên bản nhúng trong ảnh
              </label>
              <input
                id={versionId}
                required
                maxLength={31}
                placeholder="Ví dụ: 0.2.2"
                value={version}
                onChange={(event) => setVersion(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor={fileId}>
                Ảnh ứng dụng ESP32-S3 (.bin)
              </label>
              <input
                id={fileId}
                type="file"
                accept=".bin,application/octet-stream"
                disabled={busy}
                onChange={(event) => {
                  setSha256("");
                  setError("");
                  setFile(event.target.files?.[0] ?? null);
                }}
              />
            </div>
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
              <UploadIcon width={15} height={15} />
              Lưu bản firmware
            </button>
          </form>

          <div className="ota-col">
            <h3>Bước 2: Chọn bản và kích hoạt</h3>
            <div className="field">
              <label className="field-label" htmlFor={releaseId}>
                Bản firmware đã lưu
              </label>
              <select
                id={releaseId}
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
            </div>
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
      </div>

      <div className="section-block">
        <div className="section-head">
          <h3 className="section-title">
            Lịch sử cập nhật firmware
            <span className="section-count">({jobs.length})</span>
          </h3>
        </div>
        {jobs.length === 0 ? (
          <p className="hint">Chưa có phiên cập nhật OTA nào cho thiết bị này.</p>
        ) : (
          <ul className="ota-jobs" aria-label="Lịch sử cập nhật firmware">
            {jobs.map((job) => (
              <li key={job.id} className="ota-job-row">
                <div className="ota-job-top">
                  <span>
                    <strong className="mono">{job.version}</strong>{" "}
                    <span className="sub-text" style={{ display: "inline" }}>
                      → {job.target_partition}
                    </span>
                  </span>
                  <span className={`badge badge-${job.status} tabular`}>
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
                    style={{
                      width: `${Math.min(100, Math.max(0, job.progress))}%`,
                    }}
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
      </div>
    </>
  );
}

function LogsPanel({
  commands,
  events,
  device,
  onlySelected,
  setOnlySelected,
}: {
  commands: Command[];
  events: DeviceEvent[] | undefined;
  device: Device | undefined;
  onlySelected: boolean;
  setOnlySelected: (value: boolean) => void;
}) {
  return (
    <>
      <div className="section-block">
        <div className="section-head">
          <h3 id="commands-heading" className="section-title">
            Lịch sử lệnh LCD
            <span className="section-count">({commands.length})</span>
          </h3>
        </div>
        {!commands.length ? (
          <p className="hint">Chưa có lệnh LCD nào được gửi.</p>
        ) : (
          <div
            className="table-wrap table-wrap-scroll"
            tabIndex={0}
            role="region"
            aria-labelledby="commands-heading"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Kit / mã lệnh</th>
                  <th scope="col">Nội dung</th>
                  <th scope="col">Thời gian</th>
                  <th scope="col">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {commands.map((command) => (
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
                      <span className="mono tabular">
                        {showTime(command.created_at)}
                      </span>
                      <span className="sub-text tabular">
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
          Khi kit báo đã flush, hãy quan sát LCD thật để xác nhận nội dung hiển
          thị vật lý.
        </p>
      </div>

      <div className="section-block">
        <div className="section-head">
          <h3 id="events-heading" className="section-title">
            Sự kiện từ thiết bị (<code className="mono">device.test</code>)
            {events && <span className="section-count">({events.length})</span>}
          </h3>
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
          <p className="hint">Chưa có sự kiện thử nào được ghi nhận.</p>
        ) : (
          <div
            className="table-wrap table-wrap-scroll"
            tabIndex={0}
            role="region"
            aria-labelledby="events-heading"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Mã sự kiện / loại</th>
                  <th scope="col">Kit / phiên khởi động</th>
                  <th scope="col">Thời gian nhận</th>
                  <th scope="col">Dữ liệu</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={`${event.device_id}:${event.event_id}`}>
                    <td>
                      <span className="mono">{event.event_id}</span>
                      <span className="sub-text mono">{event.event_type}</span>
                    </td>
                    <td>
                      <strong className="mono">{event.device_id}</strong>
                      <span className="sub-text mono">{event.boot_id}</span>
                    </td>
                    <td className="mono tabular">
                      {showTime(event.received_at)}
                    </td>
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
      </div>
    </>
  );
}

function Dashboard({
  session,
  endSession,
}: {
  session: Session;
  endSession: () => void;
}) {
  const pairInputId = useId();
  const lcdInputId = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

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
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("control");
  const [code, setCode] = useState("");
  const [content, setContent] = useState("");

  const device = data.devices.find((kit) => kit.id === selected);
  const eventPath =
    onlySelected && device
      ? `admin/devices/${device.id}/events`
      : "admin/device-events";
  const events = eventFeed?.path === eventPath ? eventFeed.events : undefined;

  const otaAvailable =
    !!device && device.transport === "mqtt" && !!data.ota_enabled;
  const effectiveTab: WorkspaceTab =
    activeTab === "ota" && !otaAvailable ? "control" : activeTab;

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

  const tabs: {
    id: WorkspaceTab;
    label: string;
    icon: ReactNode;
    alert?: "danger" | "warn";
  }[] = [
    {
      id: "control",
      label: "Điều khiển & LCD",
      icon: <SendIcon width={15} height={15} />,
    },
    {
      id: "face",
      label: "Face AI",
      icon: <FaceIcon width={15} height={15} />,
      alert: device?.face_state?.rollback_detected
        ? "danger"
        : device?.face_state?.sync_required
          ? "warn"
          : undefined,
    },
    ...(otaAvailable
      ? [
          {
            id: "ota" as const,
            label: "Cập nhật OTA",
            icon: <UploadIcon width={15} height={15} />,
          },
        ]
      : []),
    {
      id: "logs",
      label: `Nhật ký (${data.commands.length})`,
      icon: <ActivityIcon width={15} height={15} />,
    },
  ];

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft")
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabs.length - 1;

    if (nextIndex !== null) {
      event.preventDefault();
      const target = tabs[nextIndex];
      if (target) {
        setActiveTab(target.id);
        tabRefs.current[target.id]?.focus();
      }
    }
  }

  return (
    <>
      <a href="#main-content" className="skip-link">
        Chuyển tới nội dung chính
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-row">
            <span className="brand-icon">
              <CpuIcon width={20} height={20} />
            </span>
            <h1 className="brand-title">Kit Console</h1>
            <span className="brand-sub">ESP32-S3</span>
          </div>
          <div className="topbar-meta">
            <span
              className={`sync-status${pollError ? " degraded" : ""}`}
              role="status"
              aria-atomic="true"
            >
              {pollError
                ? "Mất đồng bộ máy chủ"
                : fresh
                  ? "Đã đồng bộ"
                  : "Đang kết nối…"}
            </span>
            <span className="account-text">
              <strong>{session.user.username}</strong>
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

      <main id="main-content" className="container">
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

        <div className="summary-strip" aria-label="Tổng quan nhanh">
          <span className="summary-item">
            <span className="summary-label">Thiết bị trực tuyến</span>
            <span className="summary-value accent">
              {onlineCount} / {data.devices.length}
            </span>
          </span>
          <span className="summary-item">
            <span className="summary-label">Lệnh LCD</span>
            <span className="summary-value">
              {data.commands.length} ({flushedCount} đã flush)
            </span>
          </span>
          <span className="summary-item">
            <span className="summary-label">Sự kiện device.test</span>
            <span className="summary-value">
              {events ? events.length : "—"}
            </span>
          </span>
        </div>

        <div className="workspace">
          <aside className="surface" aria-labelledby="devices-heading">
            <div className="rail-header">
              <h2 id="devices-heading" className="rail-title">
                Thiết bị
              </h2>
              <span className="rail-count">{data.devices.length} kit</span>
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
                  const isActive = selected === kit.id;
                  return (
                    <button
                      type="button"
                      className={isActive ? "device-row active" : "device-row"}
                      key={kit.id}
                      aria-current={isActive ? "true" : undefined}
                      onClick={() => {
                        setSelected(kit.id);
                        setCode("");
                        setNotice("");
                      }}
                    >
                      <div className="device-row-top">
                        <span className="device-id">{kit.id}</span>
                        <span className={`badge badge-${statusClass}`}>
                          <span className="badge-dot" aria-hidden="true" />
                          {statusLabel}
                        </span>
                      </div>
                      <div className="device-row-meta mono">
                        {kit.transport === "mqtt" ? "MQTT/TLS" : "WebSocket"} ·{" "}
                        {kit.ip || "chưa có IP"} ·{" "}
                        {kit.app_version || kit.firmware || "chưa rõ FW"}
                      </div>
                      <div className="device-row-meta">
                        Liên lạc cuối:{" "}
                        {kit.last_seen ? showTime(kit.last_seen) : "chưa có"}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <section
            className="surface"
            aria-labelledby={device ? "control-heading" : undefined}
          >
            {device ? (
              <>
                <div className="workspace-header">
                  <div className="workspace-title-row">
                    <h2 id="control-heading" className="workspace-title mono">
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

                  <dl className="meta-strip">
                    <div className="meta-pair">
                      <dt>Giao thức</dt>
                      <dd className="mono">
                        {device.transport === "mqtt" ? "MQTT/TLS" : "WebSocket"}
                      </dd>
                    </div>
                    <div className="meta-pair">
                      <dt>Địa chỉ IP</dt>
                      <dd className="mono">{device.ip || "chưa có"}</dd>
                    </div>
                    <div className="meta-pair">
                      <dt>Firmware</dt>
                      <dd className="mono">
                        {device.app_version || device.firmware || "chưa rõ"}
                      </dd>
                    </div>
                    {device.running_partition && (
                      <div className="meta-pair">
                        <dt>Phân vùng</dt>
                        <dd className="mono">{device.running_partition}</dd>
                      </div>
                    )}
                    {device.ota_state && (
                      <div className="meta-pair">
                        <dt>OTA</dt>
                        <dd className="mono">{device.ota_state}</dd>
                      </div>
                    )}
                    <div className="meta-pair">
                      <dt>Face AI</dt>
                      <dd>
                        {device.face_supported ? "Hỗ trợ v1.1" : "Chưa bật"}
                      </dd>
                    </div>
                    {device.boot_id && (
                      <div className="meta-pair">
                        <dt>Boot ID</dt>
                        <dd className="mono">{device.boot_id}</dd>
                      </div>
                    )}
                  </dl>
                </div>

                <div
                  className="tab-bar"
                  role="tablist"
                  aria-label="Khu vực thao tác thiết bị"
                >
                  {tabs.map((tab, index) => (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        tabRefs.current[tab.id] = el;
                      }}
                      id={`tab-${tab.id}`}
                      type="button"
                      role="tab"
                      className="tab-btn"
                      aria-selected={effectiveTab === tab.id}
                      aria-controls={`panel-${tab.id}`}
                      tabIndex={effectiveTab === tab.id ? 0 : -1}
                      onClick={() => setActiveTab(tab.id)}
                      onKeyDown={(e) => onTabKeyDown(e, index)}
                    >
                      {tab.icon}
                      <span>{tab.label}</span>
                      {tab.alert && (
                        <span
                          className={`tab-alert-mark${tab.alert === "warn" ? " warn" : ""}`}
                          aria-label="Có cảnh báo cần xử lý"
                        />
                      )}
                    </button>
                  ))}
                </div>

                <div
                  id={`panel-${effectiveTab}`}
                  role="tabpanel"
                  aria-labelledby={`tab-${effectiveTab}`}
                  className="tab-panel"
                >
                  {effectiveTab === "control" && (
                    <>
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
                          <div className="field">
                            <label
                              className="field-label"
                              htmlFor={pairInputId}
                            >
                              Mã ghép nối 8 chữ số trên LCD
                            </label>
                            <input
                              id={pairInputId}
                              className="otp-input"
                              value={code}
                              onChange={(e) => setCode(e.target.value)}
                              pattern="[0-9]{8}"
                              maxLength={8}
                              placeholder="00000000"
                              required
                              inputMode="numeric"
                            />
                          </div>
                          <button
                            className="btn btn-primary"
                            disabled={busy}
                          >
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
                          <div className="field">
                            <label className="field-label" htmlFor={lcdInputId}>
                              Nội dung hiển thị lên LCD
                            </label>
                            <textarea
                              id={lcdInputId}
                              value={content}
                              onChange={(e) => setContent(e.target.value)}
                              aria-describedby="byte-count"
                              placeholder="Nhập văn bản tiếng Việt tối đa 128 byte UTF-8…"
                              required
                            />
                          </div>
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

                      <DoorPanel
                        key={device.id}
                        device={device}
                        fresh={fresh}
                        csrf={session.csrf_token}
                        endSession={endSession}
                      />

                      <div className="danger-strip">
                        <div className="danger-strip-text">
                          <h3>Đặt lại ghép nối thiết bị</h3>
                          <p>
                            Thu hồi token và yêu cầu ghép nối lại qua portal
                            trên kit.
                          </p>
                        </div>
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
                    </>
                  )}

                  {effectiveTab === "face" && (
                    <FacePanel
                      key={device.id}
                      device={device}
                      fresh={fresh}
                      csrf={session.csrf_token}
                      endSession={endSession}
                    />
                  )}

                  {effectiveTab === "ota" && otaAvailable && (
                    <OtaPanel
                      key={device.id}
                      device={device}
                      session={session}
                      endSession={endSession}
                      fresh={fresh}
                    />
                  )}

                  {effectiveTab === "logs" && (
                    <LogsPanel
                      commands={data.commands}
                      events={events}
                      device={device}
                      onlySelected={onlySelected}
                      setOnlySelected={setOnlySelected}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="tab-panel">
                <div className="empty-state">
                  <CpuIcon />
                  <p>Chọn một thiết bị ở danh sách bên trái để điều khiển.</p>
                </div>
                {(data.commands.length > 0 || (events && events.length > 0)) && (
                  <LogsPanel
                    commands={data.commands}
                    events={events}
                    device={undefined}
                    onlySelected={false}
                    setOnlySelected={setOnlySelected}
                  />
                )}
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
            <span className="brand-icon">
              <CpuIcon width={20} height={20} />
            </span>
            <h1 className="brand-title">Kit Console</h1>
            <span className="brand-sub">ESP32-S3</span>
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
              className="login-surface skeleton-stack"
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

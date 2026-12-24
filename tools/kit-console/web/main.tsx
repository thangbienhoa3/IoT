import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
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
  DoorIcon,
  FaceIcon,
  LogOutIcon,
  RefreshIcon,
  UploadIcon,
} from "./icons.js";
import { ApiError, api, errorText, pollVisible, showTime } from "./api.js";
import { AccessPanel } from "./access-panel.js";
import { DoorPanel } from "./door-panel.js";
import { OverviewPanel } from "./overview-panel.js";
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
  profile?: "mqtt" | "face" | "secure";
  security_floor?: number;
};
type Snapshot = {
  devices: Device[];
  ota_enabled?: boolean;
};
type Release = {
  id: string;
  sha256: string;
  version: string;
  size: number;
  profile?: "mqtt" | "face" | "secure" | null;
  floor?: number | null;
  signer_digest?: string | null;
};
type OtaJob = {
  id: string;
  version: string;
  status: string;
  progress: number;
  target_partition: string;
  error_code: string | null;
};
type OtaStateResponse = {
  jobs: OtaJob[];
  cooldown_remaining_s?: number;
  cooldown_until?: string | null;
};

type WorkspaceTab = "overview" | "access" | "face" | "door" | "ota" | "device";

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
const otaErrorLabels: Record<string, string> = {
  OTA_SIGNATURE_MISSING: "Thiếu khối chữ ký Secure Boot v2",
  OTA_SIGNER_UNKNOWN: "Khóa ký không nằm trong danh sách cho phép",
  OTA_IMAGE_INCOMPATIBLE: "Ảnh không tương thích hoặc lệch profile",
  OTA_DOWNGRADE_REJECTED: "Sàn bảo mật thấp hơn bản đang chạy",
  OTA_COOLDOWN: "Kit đang chờ 5 phút sau lần OTA lỗi",
  OTA_IMAGE_VALIDATION_FAILED: "Kit không xác thực được chữ ký hoặc cấu trúc ảnh",
  OTA_ROLLED_BACK: "Kit đã tự quay về phân vùng cũ",
  REVOKED: "Lệnh bị hủy khi gỡ ghép nối",
};

function formatCooldown(seconds: number) {
  const safe = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return m > 0 ? `${m} phút ${s} giây` : `${s} giây`;
}

function releaseCompatibilityIssue(item: Release, device: Device) {
  if (!item.profile || item.floor === null || item.floor === undefined)
    return "Thiếu descriptor v2";
  if (device.profile && item.profile !== device.profile)
    return `Lệch profile (${item.profile} ≠ ${device.profile})`;
  if (
    device.security_floor !== undefined &&
    item.floor < device.security_floor
  )
    return `Sàn thấp hơn (${item.floor} < ${device.security_floor})`;
  return "";
}

type Enrollment = { enrollment: string; qr: string; manual: string };

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const userId = useId();
  const passId = useId();
  const codeId = useId();
  const codeHintId = useId();
  const codeRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<Enrollment>();
  const [totpRequired, setTotpRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (totpRequired) codeRef.current?.focus();
  }, [totpRequired]);

  useEffect(() => {
    if (!setup) return;
    const timeout = window.setTimeout(() => {
      resetStep();
      setError("Mã QR đã hết hạn. Hãy đăng nhập lại.");
    }, 300_000);
    return () => window.clearTimeout(timeout);
  }, [setup]);

  function resetStep() {
    setSetup(undefined);
    setTotpRequired(false);
    setCode("");
    setPassword("");
    setNotice("");
    setError("");
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    if (totpRequired && !/^[0-9]{6}$/.test(code)) {
      setNotice("");
      setError("Mã xác thực phải gồm đúng 6 chữ số.");
      codeRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    let keepPassword = false;
    try {
      const result = await api<Session | Enrollment>("auth/login", () => {}, {
        body: {
          username, password,
          setup: window.isSecureContext,
          enrollment: setup?.enrollment,
          code: totpRequired ? code : undefined,
        },
      });
      if ("qr" in result) {
        keepPassword = true;
        setSetup(result);
        setTotpRequired(true);
      } else onLogin(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "TOTP_REQUIRED") {
        keepPassword = true;
        setTotpRequired(true);
        setNotice(failure.message);
      } else {
        if (totpRequired && failure instanceof ApiError && failure.code === "UNAUTHORIZED") {
          keepPassword = true;
          setCode("");
        }
        if (!keepPassword) resetStep();
        setError(errorText(failure));
      }
    } finally {
      if (!keepPassword) setPassword("");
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
        {notice && (
          <div className="alert alert-info" role="status">
            <span className="alert-content">
              <AlertCircleIcon />
              <span>{notice}</span>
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
        <form onSubmit={login}>
          <div className="field">
            <label className="field-label" htmlFor={userId}>
              Tên đăng nhập
            </label>
            <input
              readOnly={busy || totpRequired}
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
              readOnly={busy || totpRequired}
              id={passId}
              type="password"
              autoComplete="current-password"
              value={password}
              required
              placeholder="Nhập mật khẩu"
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {setup && (
            <div className="totp-setup">
              <h3>Thiết lập Google Authenticator</h3>
              <p>Trong ứng dụng, nhấn dấu + rồi chọn Quét mã QR. Nhập mã bên dưới trong 5 phút để bật xác thực hai lớp.</p>
              <img width="256" height="256" src={setup.qr} alt="Mã QR thiết lập Google Authenticator" />
              <details>
                <summary>Không quét được? Nhập khóa thủ công</summary>
                <p>Chọn khóa dựa trên thời gian. Giữ kín khóa này.</p>
                <code>{setup.manual}</code>
              </details>
            </div>
          )}
          {totpRequired && (
            <div className="field">
              <label className="field-label" htmlFor={codeId}>
                Mã xác thực
              </label>
              <input
                ref={codeRef}
                id={codeId}
                className="otp-input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                minLength={6}
                maxLength={6}
                value={code}
                required
                aria-describedby={codeHintId}
                placeholder="000000"
                onChange={(e) =>
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
              />
              <span id={codeHintId} className="hint">
                Nhập 6 chữ số từ ứng dụng. Nếu vừa dùng mã này, hãy chờ mã mới.
              </span>
            </div>
          )}
          <div className="login-actions">
            <button className="btn btn-primary btn-full" disabled={busy}>
              {busy ? "Đang xác thực…" : setup ? "Bật 2FA và đăng nhập" : totpRequired ? "Xác nhận mã" : "Đăng nhập"}
            </button>
            {totpRequired && (
              <button
                type="button"
                className="btn btn-secondary btn-full"
                disabled={busy}
                onClick={resetStep}
              >
                Nhập lại tài khoản
              </button>
            )}
          </div>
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
  const activationNoteId = useId();
  const [releaseState, setReleaseState] = useState<
    "loading" | "loaded" | "error"
  >("loading");
  const [jobsLoaded, setJobsLoaded] = useState(false);

  const [releases, setReleases] = useState<Release[]>([]);
  const [jobs, setJobs] = useState<OtaJob[]>([]);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selected, setSelected] = useState("");
  const [version, setVersion] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sha256, setSha256] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(
    () =>
      pollVisible(async (signal) => {
        try {
          const result = await api<OtaStateResponse>(
            path,
            endSession,
            undefined,
            signal,
          );
          if (!signal.aborted) {
            setJobs(result.jobs);
            const remaining = result.cooldown_remaining_s ?? 0;
            const fetchedAt = Date.now();
            setNowMs(fetchedAt);
            setCooldownUntilMs(
              remaining > 0 ? fetchedAt + remaining * 1000 : null,
            );
            setJobsLoaded(true);
            setPollError("");
          }
        } catch (e) {
          if (!signal.aborted) setPollError(errorText(e));
        }
      }),
    [path, endSession, refresh],
  );

  useEffect(() => {
    if (cooldownUntilMs === null) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= cooldownUntilMs) setCooldownUntilMs(null);
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownUntilMs]);

  const cooldownRemainingS =
    cooldownUntilMs !== null
      ? Math.max(0, Math.ceil((cooldownUntilMs - nowMs) / 1000))
      : 0;

  useEffect(() => {
    let stopped = false;
    void api<{ releases: Release[] }>("admin/ota/releases", endSession)
      .then((result) => {
        if (!stopped) {
          setReleases(result.releases);
          setReleaseState("loaded");
        }
      })
      .catch((e) => {
        if (!stopped) {
          setReleaseState("error");
          setError(errorText(e));
        }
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
      setReleaseState("loaded");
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
  const releaseIssue = release
    ? releaseCompatibilityIssue(release, device)
    : "";
  function activationBlock() {
    if (!fresh || pollError)
      return "Chờ đồng bộ lại trạng thái kit trước khi kích hoạt.";
    if (!device.paired)
      return "Ghép nối kit trong mục Thiết bị trước khi kích hoạt.";
    if (device.presence !== "online")
      return "Chờ kit trực tuyến để kích hoạt bản cập nhật.";
    if (device.ota_state === "pending_verify")
      return "Kit đang tự kiểm firmware mới (60 giây).";
    if (
      device.ota_state === "busy" ||
      jobs.some((job) => !otaTerminal.has(job.status))
    )
      return "Kit đang trong quá trình cập nhật OTA.";
    if (device.ota_state !== "ready") return "Kit chưa cho phép kích hoạt OTA.";
    if (!jobsLoaded) return "Đang kiểm tra các phiên cập nhật…";
    if (cooldownRemainingS > 0)
      return `Kit vừa lỗi OTA; chờ thêm ${formatCooldown(cooldownRemainingS)} để thử lại.`;
    if (release && release.version === device.app_version)
      return "Kit đang chạy phiên bản này. Hãy chọn phiên bản khác.";
    if (releaseIssue)
      return `Bản firmware không tương thích: ${releaseIssue}.`;
    return "";
  }
  const blocked = activationBlock();
  const canStart = !busy && !blocked && !!release;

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
          <h3 className="section-title">Cập nhật firmware</h3>
          {(device.app_version ||
            device.running_partition ||
            device.profile ||
            device.security_floor !== undefined) && (
            <span className="section-count">
              {[
                device.app_version && `Đang chạy: ${device.app_version}`,
                device.running_partition &&
                  `Phân vùng: ${device.running_partition}`,
                `Profile: ${device.profile ?? "chưa rõ"}`,
                device.security_floor !== undefined &&
                  `Sàn: ${device.security_floor}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </div>

        <div className="ota-split">
          <form className="ota-col" onSubmit={(event) => void upload(event)}>
            <h4>1. Lưu firmware mới</h4>
            <div className="field">
              <label className="field-label" htmlFor={versionId}>
                Phiên bản trong tệp firmware
              </label>
              <input
                id={versionId}
                required
                disabled={busy}
                maxLength={31}
                placeholder="Ví dụ: 0.2.2"
                value={version}
                onChange={(event) => setVersion(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor={fileId}>
                Tệp firmware ESP32-S3 (.bin)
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
              disabled={
                busy || releaseState === "loading" || !sha256 || !version.trim()
              }
            >
              <UploadIcon width={15} height={15} />
              Lưu bản firmware
            </button>
          </form>

          <div className="ota-col">
            <h4>2. Kích hoạt firmware</h4>
            <div className="field">
              <label className="field-label" htmlFor={releaseId}>
                Bản firmware đã lưu
              </label>
              <select
                id={releaseId}
                disabled={busy || !releases.length}
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">
                  {releaseState === "loading"
                    ? "Đang tải danh sách…"
                    : releaseState === "error"
                      ? "Không tải được danh sách"
                      : releases.length
                        ? "Chọn một phiên bản"
                        : "Chưa có firmware đã lưu"}
                </option>
                {releases.map((item) => {
                  const issue = releaseCompatibilityIssue(item, device);
                  const meta = [
                    item.profile ? `profile ${item.profile}` : null,
                    item.floor !== null && item.floor !== undefined
                      ? `sàn ${item.floor}`
                      : null,
                    `${item.size.toLocaleString("vi-VN")} byte`,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <option
                      key={item.id}
                      value={item.id}
                      disabled={Boolean(issue)}
                      className={issue ? "ota-option-incompatible" : undefined}
                    >
                      {item.version} · {meta}
                      {issue ? ` — ${issue}` : ""}
                    </option>
                  );
                })}
              </select>
            </div>
            {release && (
              <p className="ota-digest">
                Thông tin bản chọn
                <code>
                  {release.profile ?? "chưa rõ"} · sàn{" "}
                  {release.floor ?? "chưa rõ"}
                </code>
                <span style={{ display: "block", marginTop: "6px" }}>
                  SHA-256 của bản chọn
                </span>
                <code>{release.sha256}</code>
                {release.signer_digest && (
                  <>
                    <span style={{ display: "block", marginTop: "6px" }}>
                      Digest khóa ký SBv2
                    </span>
                    <code>{release.signer_digest}</code>
                  </>
                )}
              </p>
            )}
            {blocked && (
              <div
                id={activationNoteId}
                className="alert alert-warn"
                role="status"
              >
                <span className="alert-content">
                  <AlertCircleIcon />
                  <span>{blocked}</span>
                </span>
              </div>
            )}
            <button
              type="button"
              className="btn btn-primary btn-full"
              aria-describedby={blocked ? activationNoteId : undefined}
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
            {jobsLoaded && (
              <span className="section-count">({jobs.length})</span>
            )}
          </h3>
        </div>
        {!jobsLoaded ? (
          !pollError && (
            <p className="hint" role="status">
              Đang tải lịch sử cập nhật…
            </p>
          )
        ) : jobs.length === 0 ? (
          <p className="hint">
            Chưa có phiên cập nhật OTA nào cho thiết bị này.
          </p>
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
                    {otaErrorLabels[job.error_code]
                      ? ` — ${otaErrorLabels[job.error_code]}`
                      : ""}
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

const compactNav = window.matchMedia("(max-width: 768px)");
function watchLayout(update: () => void) {
  compactNav.addEventListener("change", update);
  return () => compactNav.removeEventListener("change", update);
}

function Dashboard({
  session,
  endSession,
}: {
  session: Session;
  endSession: () => void;
}) {
  const compact = useSyncExternalStore(
    watchLayout,
    () => compactNav.matches && "showPopover" in HTMLElement.prototype,
  );
  const more = useRef<HTMLDivElement>(null);
  const pairInputId = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [data, setData] = useState<Snapshot>({ devices: [] });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [pollError, setPollError] = useState("");
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("overview");
  const [code, setCode] = useState("");

  const device = data.devices.find((kit) => kit.id === selected);

  const otaAvailable =
    !!device && device.transport === "mqtt" && !!data.ota_enabled;
  const effectiveTab: WorkspaceTab =
    activeTab === "ota" && !otaAvailable ? "overview" : activeTab;

  // Auto-select first device for immediate workspace readiness
  useEffect(() => {
    const first = data.devices[0];
    if (!selected && first) {
      setSelected(first.id);
    }
  }, [data.devices, selected]);

  useEffect(
    () =>
      pollVisible(async (signal) => {
        try {
          const snapshot = await api<Snapshot>(
            "admin/devices",
            endSession,
            undefined,
            signal,
          );
          if (signal.aborted) return;
          setData(snapshot);
          setFresh(true);
          setPollError("");
        } catch (failure) {
          if (signal.aborted) return;
          setFresh(false);
          setPollError(errorText(failure));
        }
      }),
    [endSession, refreshVersion],
  );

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

  const tabs: {
    id: WorkspaceTab;
    label: string;
    icon: ReactNode;
    alert?: "danger" | "warn";
  }[] = [
    {
      id: "overview",
      label: "Tổng quan",
      icon: <ActivityIcon width={15} height={15} />,
    },
    {
      id: "access",
      label: "Lịch sử ra vào",
      icon: <ClockIcon width={15} height={15} />,
    },
    {
      id: "face",
      label: "Khuôn mặt",
      icon: <FaceIcon width={15} height={15} />,
      alert: device?.face_state?.rollback_detected
        ? "danger"
        : device?.face_state?.sync_required
          ? "warn"
          : undefined,
    },
    {
      id: "door",
      label: "Cửa",
      icon: <DoorIcon width={15} height={15} />,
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
      id: "device",
      label: "Thiết bị",
      icon: <CpuIcon width={15} height={15} />,
    },
  ];

  const mainTabs = tabs.filter(({ id }) =>
    ["overview", "access", "door"].includes(id),
  );
  const moreTabs = tabs.filter((tab) => !mainTabs.includes(tab));
  const currentMore = moreTabs.find((tab) => tab.id === effectiveTab);
  function openMobileTab(id: WorkspaceTab) {
    more.current?.hidePopover();
    setActiveTab(id);
    window.scrollTo(0, 0);
  }

  function onTabKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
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

  const kitPicker = (
    <div className="kit-choice">
      <span aria-hidden="true">{device?.id ?? "Chọn kit"}</span>
      <select
        aria-label="Chọn kit"
        value={device?.id ?? ""}
        onChange={(event) => {
          setSelected(event.target.value);
          setCode("");
          setNotice("");
        }}
      >
        {!device && (
          <option disabled value="">
            Chọn kit
          </option>
        )}
        {data.devices.map((kit) => (
          <option key={kit.id} value={kit.id}>
            {kit.id}
            {kit.id !== device?.id &&
              " · " +
                (kit.paired ? presenceLabels[kit.presence] : "Chờ ghép nối")}
          </option>
        ))}
      </select>
    </div>
  );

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
              aria-label="Đăng xuất"
              onClick={() => void perform("auth/logout", {})}
            >
              <LogOutIcon width={15} height={15} />
              <span>Đăng xuất</span>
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

        {!device && data.devices.length ? (
          <>
            <p role="status">Chọn kit để tiếp tục.</p>
            <div className="kit-picker">{kitPicker}</div>
          </>
        ) : !device ? (
          <div className="empty-state" role="status">
            <CpuIcon />
            <p>
              {!fresh
                ? pollError
                  ? "Chưa tải được danh sách kit."
                  : "Đang tải danh sách kit…"
                : "Tài khoản chưa có kit đã đăng ký."}
            </p>
          </div>
        ) : (
          <section className="surface" aria-labelledby="control-heading">
            <div className="kit-picker">
              <h2 id="control-heading" className="sr-only">
                Điều khiển {device.id}
              </h2>
              {kitPicker}
              <span
                className={`badge badge-${device.paired ? device.presence : "stale"}`}
              >
                <span className="badge-dot" aria-hidden="true" />
                {device.paired
                  ? presenceLabels[device.presence]
                  : "Chờ ghép nối"}
              </span>
            </div>
            {compact ? (
              <nav className="mobile-nav" aria-label="Thao tác thiết bị">
                {mainTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-current={effectiveTab === tab.id ? "page" : undefined}
                    onClick={() => openMobileTab(tab.id)}
                  >
                    {tab.icon}
                    {tab.id === "access" ? "Lịch sử" : tab.label}
                  </button>
                ))}
                <button
                  type="button"
                  popoverTarget="more-tabs"
                  aria-current={currentMore ? "true" : undefined}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 10l5-5 5 5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                    />
                  </svg>
                  Thêm
                  {moreTabs.some((tab) => tab.alert) && (
                    <span
                      className={`tab-alert-mark${moreTabs.some((tab) => tab.alert === "danger") ? "" : " warn"}`}
                      aria-label="Có cảnh báo"
                    />
                  )}
                </button>
                <div popover="auto" ref={more} id="more-tabs">
                  {moreTabs.map((tab) => (
                    <button
                      type="button"
                      key={tab.id}
                      onClick={() => openMobileTab(tab.id)}
                      aria-current={
                        tab.id === effectiveTab ? "page" : undefined
                      }
                    >
                      {tab.icon}
                      {tab.label}
                      {tab.alert && (
                        <span
                          className={`tab-alert-mark${tab.alert === "warn" ? " warn" : ""}`}
                          aria-label="Có cảnh báo"
                        />
                      )}
                    </button>
                  ))}
                </div>
              </nav>
            ) : (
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
                    aria-controls={
                      effectiveTab === tab.id ? `panel-${tab.id}` : undefined
                    }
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
            )}
            <div
              id={`panel-${effectiveTab}`}
              role={compact ? "region" : "tabpanel"}
              aria-labelledby={compact ? undefined : `tab-${effectiveTab}`}
              aria-label={
                compact
                  ? tabs.find((tab) => tab.id === effectiveTab)?.label
                  : undefined
              }
              className="tab-panel"
            >
              {effectiveTab === "overview" && (
                <OverviewPanel
                  online={fresh && device.presence === "online"}
                  key={device.id}
                  deviceId={device.id}
                  endSession={endSession}
                />
              )}

              {effectiveTab === "access" && (
                <AccessPanel
                  key={device.id}
                  deviceId={device.id}
                  endSession={endSession}
                />
              )}

              {effectiveTab === "door" && (
                <DoorPanel
                  key={device.id}
                  device={device}
                  fresh={fresh}
                  csrf={session.csrf_token}
                  endSession={endSession}
                />
              )}

              {effectiveTab === "device" && (
                <>
                  <h3 className="section-title">Thông tin thiết bị</h3>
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
                    {device.profile && (
                      <div className="meta-pair">
                        <dt>Profile</dt>
                        <dd className="mono">{device.profile}</dd>
                      </div>
                    )}
                    {device.security_floor !== undefined && (
                      <div className="meta-pair">
                        <dt>Sàn bảo mật</dt>
                        <dd className="mono">{device.security_floor}</dd>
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
                    <div className="meta-pair">
                      <dt>Liên lạc cuối</dt>
                      <dd>
                        {device.last_seen
                          ? showTime(device.last_seen)
                          : "Chưa có"}
                      </dd>
                    </div>
                  </dl>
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
                        <label className="field-label" htmlFor={pairInputId}>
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
                      <button className="btn btn-primary" disabled={busy}>
                        Ghép nối kit
                      </button>
                    </form>
                  ) : (
                    <p className="hint">
                      Kit đã ghép nối và được quản lý bởi tài khoản này.
                    </p>
                  )}
                  <div className="danger-strip">
                    <div className="danger-strip-text">
                      <h3>Đặt lại ghép nối thiết bị</h3>
                      <p>
                        Thu hồi token và yêu cầu ghép nối lại qua portal trên
                        kit.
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
            </div>
          </section>
        )}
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

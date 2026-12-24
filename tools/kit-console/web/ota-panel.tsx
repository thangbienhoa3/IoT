import { useEffect, useId, useState, type FormEvent } from "react";
import { api, errorText, pollVisible } from "./api.js";
import type { Device, Session } from "./types.js";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHead,
  Cell,
  Field,
  Hash,
  Input,
  Modal,
  ModalActions,
  PageHead,
  Row,
  Select,
  Skeleton,
  Sub,
  Table,
  cx,
} from "./ui.js";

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

const otaStates: Record<string, string> = {
  disabled: "Đang tắt",
  valid: "Đã xác minh bản đang chạy",
  ready: "Sẵn sàng",
  pending_verify: "Đang tự kiểm bản mới",
  busy: "Đang bận",
};
export const otaStateLabel = (state?: string) => (state ? (otaStates[state] ?? state) : "Chưa rõ");

const steps = ["sent", "accepted", "downloading", "verified", "rebooting", "completed"];
const cols = [
  ["Phiên bản", "w-[18%]"],
  ["Phân vùng đích", "w-[18%]"],
  ["Tiến độ", "w-[26%]"],
  ["Kết quả", "w-[38%]"],
] as const;

function Progress({ job, tall }: { job: OtaJob; tall?: boolean }) {
  const failed = job.status === "failed" || job.status === "timed_out";
  return (
    <div className="flex items-center gap-2.5">
      <div className={cx("flex-1 overflow-hidden rounded-full bg-line", tall ? "h-2.5" : "h-1.5")} aria-hidden="true">
        <div
          className={cx("h-full rounded-full", failed ? "bg-alert" : "bg-ok")}
          style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
        />
      </div>
      <span className="w-10 text-xs">{job.progress}%</span>
    </div>
  );
}

export function OtaPanel({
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
  const [asking, setAsking] = useState(false);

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
    setAsking(false);
    if (!canStart || !release) return;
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

  const active = jobs.find((job) => !otaTerminal.has(job.status));
  const activeStep = active ? steps.indexOf(active.status) : -1;
  const facts: [string, string][] = [
    ["Đang chạy", device.app_version || device.firmware || "Chưa rõ"],
    ["Phân vùng", device.running_partition ?? "Chưa rõ"],
    ["Profile", device.profile ?? "Chưa rõ"],
    ["Sàn bảo mật", device.security_floor === undefined ? "Chưa rõ" : String(device.security_floor)],
    ["Trạng thái OTA", otaStateLabel(device.ota_state)],
  ];

  return (
    <>
      <PageHead title="Cập nhật OTA" />
      {error && <Alert tone="error">{error}</Alert>}
      {pollError && <Alert tone="error">{pollError}</Alert>}
      <Card>
        <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          {facts.map(([term, text]) => (
            <div key={term}>
              <dt className="text-xs text-muted">{term}</dt>
              <dd className="font-semibold wrap-anywhere">{text}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {active && (
        <Card>
          <CardHead title={`Đang cập nhật lên ${active.version}`} sub={`Phân vùng đích ${active.target_partition}`} />
          <Progress job={active} tall />
          <ol className="mt-5 grid grid-cols-2 gap-x-3 gap-y-3.5 md:grid-cols-6">
            {steps.map((step, i) => (
              <li
                key={step}
                aria-current={i === activeStep ? "step" : undefined}
                className={cx(
                  "border-t-3 pt-2 text-sm",
                  i <= activeStep ? "border-ok" : "border-edge text-muted",
                  i === activeStep && "font-semibold",
                )}
              >
                {otaLabels[step]}
                <Sub className="font-normal">
                  {i < activeStep ? "Xong" : i === activeStep ? "Đang làm" : "Chờ"}
                </Sub>
              </li>
            ))}
          </ol>
        </Card>
      )}

      <div className="grid gap-3.5 lg:gap-5 xl:grid-cols-2">
        <Card>
          <CardHead title="1. Lưu firmware mới" />
          <form className="flex flex-col gap-4" onSubmit={(event) => void upload(event)}>
            <Field label="Phiên bản trong tệp firmware">
              {(id) => (
                <Input
                  id={id}
                  required
                  disabled={busy}
                  maxLength={31}
                  placeholder="Ví dụ: 0.2.2"
                  value={version}
                  onChange={(event) => setVersion(event.target.value)}
                />
              )}
            </Field>
            <Field label="Tệp firmware ESP32-S3 (.bin)" hint={file ? `${file.size.toLocaleString("vi-VN")} byte` : undefined}>
              {(id) => (
                <input
                  id={id}
                  type="file"
                  accept=".bin,application/octet-stream"
                  disabled={busy}
                  className="block w-full min-w-0 rounded-lg border border-dashed border-control p-2.5 text-sm file:mr-3 file:min-h-10 file:rounded-lg file:border file:border-solid file:border-edge file:bg-white file:px-4 file:font-semibold file:text-ink"
                  onChange={(event) => {
                    setSha256("");
                    setError("");
                    setFile(event.target.files?.[0] ?? null);
                  }}
                />
              )}
            </Field>
            {sha256 && <Hash label="SHA-256 đã tính trên trình duyệt">{sha256}</Hash>}
            <Button type="submit" disabled={busy || releaseState === "loading" || !sha256 || !version.trim()}>
              Lưu bản firmware
            </Button>
          </form>
        </Card>

        <Card>
          <CardHead title="2. Kích hoạt firmware" />
          <div className="flex flex-col gap-4">
            <Field label="Bản firmware đã lưu">
              {(id) => (
                <Select
                  id={id}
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
                    return (
                      <option key={item.id} value={item.id} disabled={!!issue}>
                        {[
                          item.version,
                          item.profile && `profile ${item.profile}`,
                          item.floor != null && `sàn ${item.floor}`,
                          `${item.size.toLocaleString("vi-VN")} byte`,
                          issue,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </option>
                    );
                  })}
                </Select>
              )}
            </Field>
            {release && (
              <>
                <p className="text-sm text-muted">
                  Profile {release.profile ?? "chưa rõ"}, sàn {release.floor ?? "chưa rõ"}
                </p>
                <Hash label="SHA-256 của bản chọn">{release.sha256}</Hash>
                {release.signer_digest && <Hash label="Digest khóa ký SBv2">{release.signer_digest}</Hash>}
              </>
            )}
            {blocked ? (
              <Alert id={activationNoteId} tone="warn">{blocked}</Alert>
            ) : (
              <p id={activationNoteId} className="text-sm text-muted">
                Kit sẽ tự khởi động lại. Trong lúc cập nhật, camera và lệnh mở cửa tạm dừng.
              </p>
            )}
            <Button variant="primary" aria-describedby={activationNoteId} disabled={!canStart} onClick={() => setAsking(true)}>
              Kích hoạt OTA
            </Button>
          </div>
        </Card>
      </div>

      <Card>
        <CardHead title="Lịch sử cập nhật firmware" sub={jobsLoaded ? `${jobs.length} lần` : undefined} />
        {!jobsLoaded ? (
          !pollError && <Skeleton label="Đang tải lịch sử cập nhật" rows={3} />
        ) : jobs.length === 0 ? (
          <p className="text-muted">Chưa có phiên cập nhật OTA nào cho thiết bị này.</p>
        ) : (
          <Table label="Lịch sử cập nhật firmware" cols={cols}>
            {jobs.map((job) => (
              <Row key={job.id}>
                <Cell at="main" className="font-semibold">{job.version}</Cell>
                <Cell at="sub">{job.target_partition}</Cell>
                <Cell at="sub" className="max-md:mt-1 md:pr-6"><Progress job={job} /></Cell>
                <Cell at="end">
                  <Badge tone={job.status === "completed" ? "ok" : otaTerminal.has(job.status) ? "alert" : "info"}>
                    {otaLabels[job.status] ?? job.status}
                  </Badge>
                  {job.error_code && (
                    <Sub className="mt-1">
                      {otaErrorLabels[job.error_code] ? `${otaErrorLabels[job.error_code]}. ` : ""}
                      <code className="font-mono">{job.error_code}</code>
                    </Sub>
                  )}
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Card>

      <Modal
        open={asking && !!release}
        title={`Cập nhật ${device.id} lên ${release?.version ?? ""}?`}
        onClose={() => setAsking(false)}
      >
        <p>
          Kit đang chạy {device.app_version || "phiên bản chưa rõ"} và sẽ tự khởi động lại. Nếu bản
          mới lỗi, kit tự quay về phân vùng cũ.
        </p>
        {blocked && <p role="alert" className="font-semibold text-bad">{blocked}</p>}
        <ModalActions>
          <Button onClick={() => setAsking(false)}>Hủy</Button>
          <Button variant="primary" disabled={!canStart} onClick={() => void start()}>
            Xác nhận cập nhật
          </Button>
        </ModalActions>
      </Modal>
    </>
  );
}

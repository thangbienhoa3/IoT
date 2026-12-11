import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type {
  FaceCommandType,
  FaceEnrollMode,
  FaceHealth,
  FacePoseTag,
  FacePresence,
} from "../src/mqtt-protocol.js";
import { api, ApiError, errorText, showTime } from "./api.js";
import { AlertCircleIcon, RefreshIcon } from "./icons.js";
import { InfoTip, type InfoTipItem } from "./info-tip.js";

const storeMetricGlossary: readonly InfoTipItem[] = [
  {
    term: "Trạng thái kho",
    description:
      'Tình trạng xác thực toàn vẹn dữ liệu sinh trắc học (HMAC-SHA256) trên phân vùng flash face_store của ESP32-S3. Chỉ khi "Bình thường" kit mới cho phép nhận diện.',
  },
  {
    term: "Số mẫu",
    description:
      "Số mẫu khuôn mặt lưu cục bộ trên kit (tối đa 32 mẫu, mỗi người tối đa 5 mẫu). Chỉ lưu vector đặc trưng trên bo, không gửi ảnh mặt lên máy chủ.",
  },
  {
    term: "Chu kỳ kho (epoch)",
    description:
      "Tự động tăng thêm 1 sau mỗi lần xóa trắng toàn bộ kho để tránh nhầm mã mẫu mới với mẫu đã xóa trước đó.",
  },
  {
    term: "Phiên bản dữ liệu (generation)",
    description:
      "Tăng dần sau mỗi lần thêm hoặc xóa mẫu trong cùng chu kỳ kho. Dùng để chặn thao tác lỗi thời (STALE_STATE) và phát hiện lùi kho.",
  },
  {
    term: "Camera",
    description:
      "Trạng thái cảm biến OV3660 trên kit. Camera tự tạm tắt trong lúc cập nhật OTA để nhường RAM và tự bật lại nếu OTA hủy.",
  },
  {
    term: "Sự kiện chờ gửi (outbox)",
    description:
      "Số sự kiện nhận diện hoặc kết quả lệnh đang lưu bền trên flash KFEO chờ máy chủ ghi DB và xác nhận.",
  },
  {
    term: "Sự kiện bị bỏ (outbox)",
    description:
      "Số sự kiện nhận diện bị bỏ do hàng đợi đầy, quá hạn 24 giờ hoặc vượt giới hạn ghi offline trong ngày. Kết quả lệnh đăng ký/xóa có 4 ô riêng nên không bị đẩy mất.",
  },
];

const faceTips = {
  sync: {
    label: "Đối soát kho (face.sync)",
    text: 'Khi mất kết nối lúc kit đang ghi flash, lệnh chuyển sang "Chưa xác nhận" và khóa gửi lại mù. Bấm "Đối soát kho" để đọc lại danh sách metadata thực tế từ kit và mở khóa.',
  },
  rollback: {
    label: "Cảnh báo lùi kho (STORE_ROLLBACK_DETECTED)",
    text: "Hệ thống phát hiện chu kỳ (epoch) hoặc phiên bản dữ liệu mà kit báo về thấp hơn mốc máy chủ đã ghi nhận trước đó (nghi ngờ khôi phục ảnh flash cũ).",
  },
  recovery: {
    label: "Xóa phục hồi (allow_recovery)",
    text: "Chế độ chỉ dùng khi kho mẫu gặp lỗi hoặc cần chuyển đổi cưỡng bức từ định dạng cũ sang bản bảo mật mới.",
  },
} as const;

type StoreStamp = { epoch: number; generation: number };
type FaceFlags = { rollback_detected: boolean; sync_required: boolean };
type FaceSubView = "directory" | "history";

export type FaceDevice = {
  id: string;
  boot_id: string | null;
  presence: string;
  ota_state?: "disabled" | "valid" | "ready" | "pending_verify" | "busy";
  face_supported?: boolean;
  face?: FacePresence | null;
  face_state?:
    | (StoreStamp & FaceFlags & { health: string; count: number })
    | null;
};

type FaceCommand = {
  id: string;
  command_type: FaceCommandType;
  user_id: string | null;
  status:
    | "pending"
    | "sent"
    | "capturing"
    | "completed"
    | "failed"
    | "unconfirmed"
    | "timed_out";
  error_code: string | null;
  enroll_mode?: FaceEnrollMode | null;
  result_template_id: number | null;
  result_template_count?: number | null;
  result_removed: number | null;
  issued_at: string;
  finished_at: string | null;
};

type KitUser = {
  user_id: string;
  display_name: string;
  status: string;
  template_count: number;
};

type FaceTemplate = {
  store_epoch: number;
  template_id: number;
  user_id: string;
  pose_tag: FacePoseTag | null;
  display_name: string | null;
  enrolled_at: string | null;
};

const poseLabels: Record<FacePoseTag, string> = {
  front: "Thẳng",
  left: "Trái",
  right: "Phải",
  up: "Ngẩng",
  down: "Cúi",
};
// Giới hạn thời gian chờ theo chế độ, khớp firmware và backend.
const enrollTimeouts: Record<FaceEnrollMode, { initial: string; max: number }> =
  {
    multi_5: { initial: "60", max: 90 },
    single: { initial: "30", max: 60 },
  };

type FaceEvent = {
  event_id: string;
  event_type: "face.recognized" | "face.unknown" | "face.ambiguous";
  user_id: string | null;
  display_name: string | null;
  template_id: number | null;
  score: number | null;
  margin: number | null;
  occurred_at: string | null;
  received_at: string;
};

type FaceStatus = FaceFlags & {
  capability: { supported: boolean; online: boolean; boot_id: string | null };
  presence_face: FacePresence | null;
  state: { last_known_epoch: number; last_known_generation: number } | null;
  templates: FaceTemplate[];
  commands: FaceCommand[];
};

const healthLabels: Record<FaceHealth, string> = {
  healthy: "Bình thường",
  recovered_untrusted: "Đã phục hồi, chưa xác minh",
  commit_unknown: "Chưa xác nhận lần ghi",
  wipe_pending: "Đang chờ hoàn tất xóa kho",
  model_mismatch: "Mẫu không khớp mô hình nhận diện",
  corrupt: "Kho bị hỏng",
  io_error: "Lỗi đọc hoặc ghi kho",
  legacy_migration_required: "Cần chuyển đổi kho B4",
  key_missing: "Thiếu khóa xác thực kho",
};

const commandLabels: Record<FaceCommandType, string> = {
  "face.enroll": "Đăng ký khuôn mặt",
  "face.delete_template": "Xóa mẫu",
  "face.delete_user": "Xóa toàn bộ mẫu của người dùng",
  "face.wipe": "Xóa trắng kho",
  "face.sync": "Đối soát kho",
};

const statusLabels: Record<FaceCommand["status"], string> = {
  pending: "Đang xếp hàng",
  sent: "Đã gửi tới kit",
  capturing: "Đang chụp trên kit",
  completed: "Hoàn tất",
  failed: "Thất bại",
  unconfirmed: "Chưa xác nhận",
  timed_out: "Quá hạn",
};

const errorLabels = new Map(
  Object.entries({
    OTA_BUSY: "Kit đang cập nhật firmware.",
    OTA_PENDING_VERIFY: "Kit đang xác minh firmware mới.",
    FACE_BUSY: "Kit đang xử lý một lệnh Face AI khác.",
    STATE_CONFLICT: "Kho đã thay đổi. Hãy kiểm tra lại dữ liệu hiện tại.",
    STORE_UNHEALTHY: "Kho đang gặp lỗi và không thể thực hiện lệnh.",
    CAMERA_ERROR: "Kit không mở được camera hoặc không đọc được khung hình.",
    invalid_command: "Lệnh không hợp lệ.",
    wrong_boot_id: "Kit đã đổi phiên khởi động.",
    clock_unsynced: "Kit chưa đồng bộ giờ SNTP.",
    expired: "Lệnh đã hết hạn trước khi kit xử lý.",
    duplicate_conflict: "Mã lệnh trùng với một lệnh có nội dung khác.",
    unsupported_type: "Kit chưa hỗ trợ loại lệnh này.",
    capture_timeout: "Đã hết thời gian chờ chụp.",
    commit_unknown: "Chưa xác nhận được kết quả ghi kho.",
    cleanup_failed: "Chưa xác nhận đã dọn xong dữ liệu cũ.",
    invalid_embedding: "Kit không tạo được mẫu hợp lệ.",
    no_space: "Kho không còn chỗ trống.",
    database_full: "Kho đã đủ số mẫu tối đa.",
    user_limit: "Người dùng đã đủ số mẫu tối đa.",
    not_found: "Kit không tìm thấy mẫu cần xử lý.",
    io_error: "Kit gặp lỗi đọc hoặc ghi kho.",
    verify_failed: "Kit không xác minh được dữ liệu vừa ghi.",
    outbox_full: "Kit không còn chỗ lưu kết quả đang chờ gửi.",
    cancelled: "Lệnh đã bị hủy.",
    counter_exhausted: "Bộ đếm phiên bản kho đã chạm giới hạn.",
    COMMAND_EXPIRED: "Lệnh hết hạn trước khi gửi.",
    RESULT_TIMEOUT: "Máy chủ chưa nhận được kết quả từ kit.",
    SYNC_STAMP_CHANGED: "Kho đổi phiên bản giữa các trang.",
    STORE_ROLLBACK_DETECTED: "Phát hiện thế hệ kho lùi so với lịch sử.",
    OWNER_REVOKED: "Tài khoản đã mất quyền quản lý kit.",
    REVOKED: "Kit đã bị thu hồi ghép nối.",
    BOOT_CHANGED: "Kit đã đổi phiên khởi động.",
    FACE_UNSUPPORTED: "Kit chưa hỗ trợ Face AI v1.1.",
    UNSUPPORTED_ENROLL_MODE: "Firmware kit chưa hỗ trợ đăng ký 5 góc.",
    MULTI_5_REQUIRED: "Kit này chỉ nhận đăng ký 5 góc.",
    FACE_SCHEMA_REQUIRED:
      "Cơ sở dữ liệu chưa chạy migration 008 cho đăng ký nhiều góc.",
    DATABASE_FULL: "Kho trên kit không đủ chỗ cho số mẫu cần đăng ký.",
    USER_LIMIT: "Người dùng sẽ vượt quá 5 mẫu khuôn mặt.",
    MQTT_OFFLINE: "Kit chưa có tín hiệu trực tuyến.",
    MQTT_KIT_UNCLAIMED: "Kit chưa được ghép nối.",
  }),
);

const eventLabels = {
  "face.recognized": { label: "Đã nhận diện", tone: "completed" },
  "face.unknown": { label: "Người lạ", tone: "failed" },
  "face.ambiguous": { label: "Không rõ danh tính", tone: "warn" },
};

const activeStatuses = new Set<FaceCommand["status"]>([
  "pending",
  "sent",
  "capturing",
]);
const shortId = (id: string) =>
  id.length > 12 ? id.slice(0, 8) + "…" + id.slice(-4) : id;
const byteLength = (value: string) => new TextEncoder().encode(value).length;
const sameStamp = (a: StoreStamp, b: StoreStamp) =>
  a.epoch === b.epoch && a.generation === b.generation;

function snapshotStamp(
  face: FacePresence,
  state: FaceStatus["state"],
): StoreStamp {
  if (
    state &&
    (state.last_known_epoch > face.epoch ||
      (state.last_known_epoch === face.epoch &&
        state.last_known_generation > face.generation))
  )
    return {
      epoch: state.last_known_epoch,
      generation: state.last_known_generation,
    };
  return { epoch: face.epoch, generation: face.generation };
}

function FaceTable({
  title,
  count,
  headers,
  empty,
  children,
}: {
  title: string;
  count?: number;
  headers: string[];
  empty: string;
  children: ReactNode[];
}) {
  return (
    <div className="section-block">
      <div className="section-head">
        <h3 className="section-title">
          {title}
          {typeof count === "number" && (
            <span className="section-count">({count})</span>
          )}
        </h3>
      </div>
      {children.length > 0 ? (
        <div
          className="table-wrap table-wrap-scroll"
          tabIndex={0}
          role="region"
          aria-label={title}
        >
          <table>
            <thead>
              <tr>
                {headers.map((header) => (
                  <th key={header} scope="col">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      ) : (
        <p className="hint">{empty}</p>
      )}
    </div>
  );
}

type PanelProps = {
  device: FaceDevice;
  fresh: boolean;
  csrf: string;
  endSession: () => void;
};

export function FacePanel(props: PanelProps) {
  const { device } = props;
  const supported =
    device.face_supported === true && device.presence === "online";

  if (!supported) {
    return (
      <div className="empty-state">
        <p>
          Kit chưa bật Face AI v1.1 hoặc đang ở firmware cũ.
          {device.presence !== "online" && " Kit hiện không trực tuyến."}
        </p>
      </div>
    );
  }

  return <FaceControls key={device.boot_id} {...props} />;
}

function FaceControls({ device, fresh, csrf, endSession }: PanelProps) {
  const path = `kits/${encodeURIComponent(device.id)}`;
  const nameInputId = useId();
  const timeoutInputId = useId();
  const wipeInputId = useId();

  const [data, setData] = useState<{
    status: FaceStatus;
    users: KitUser[];
    events: FaceEvent[];
    revision: number;
  }>();
  const [subView, setSubView] = useState<FaceSubView>("directory");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitted, setSubmitted] = useState<FaceCommand>();
  const [name, setName] = useState("");
  const [enrollUser, setEnrollUser] = useState<KitUser>();
  const [timeout, setTimeoutValue] = useState("30");
  const [enrollMode, setEnrollMode] = useState<FaceEnrollMode>("multi_5");
  const [wipe, setWipe] = useState<
    StoreStamp & { count: number; health: FaceHealth }
  >();
  const [confirmation, setConfirmation] = useState("");
  const [recovery, setRecovery] = useState(false);

  const status = data?.status;
  const submittedInHistory = status?.commands.find(
    (command) => command.id === submitted?.id,
  );
  const commands = [
    ...(submitted && !submittedInHistory ? [submitted] : []),
    ...(status?.commands ?? []),
  ];
  const working = commands.find((command) =>
    activeStatuses.has(command.status),
  );
  const pollInterval = working ? 2000 : 7500;
  const syncing = commands.some(
    (command) =>
      command.command_type === "face.sync" &&
      activeStatuses.has(command.status),
  );
  const enrollProgress = commands.find(
    (command) =>
      command.command_type === "face.enroll" &&
      (command.id === submitted?.id || activeStatuses.has(command.status)),
  );

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [statusRes, usersRes, eventsRes] = await Promise.all([
          api<FaceStatus>(`${path}/face`, endSession, undefined, abort.signal),
          api<{ users: KitUser[] }>(
            `${path}/users`,
            endSession,
            undefined,
            abort.signal,
          ),
          api<{ events: FaceEvent[] }>(
            `${path}/face/events`,
            endSession,
            undefined,
            abort.signal,
          ),
        ]);
        if (abort.signal.aborted) return;
        setData({
          status: statusRes,
          users: usersRes.users,
          events: eventsRes.events,
          revision: reload,
        });
        setLoadError("");
      } catch (failure) {
        if (!abort.signal.aborted) setLoadError(errorText(failure));
      } finally {
        if (!abort.signal.aborted)
          timer = setTimeout(() => void refresh(), pollInterval);
      }
    }
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [path, endSession, reload, pollInterval]);

  const face = status?.presence_face;
  const stamp = face && status ? snapshotStamp(face, status.state) : null;
  const rollback =
    status?.rollback_detected || device.face_state?.rollback_detected;
  const syncRequired =
    status?.sync_required || device.face_state?.sync_required;
  const canSend =
    fresh &&
    !busy &&
    !loadError &&
    data?.revision === reload &&
    status?.capability.supported === true &&
    status.capability.online &&
    status.capability.boot_id === device.boot_id;
  const otaBlocked =
    device.ota_state === "busy" || device.ota_state === "pending_verify";
  const canMutate =
    canSend && !rollback && !syncRequired && !working && !otaBlocked;
  const normalStore = canMutate && face?.health === "healthy";
  const canEnroll = normalStore && face.camera_ok;
  const canWipe = canMutate && !!face && face.health !== "key_missing";
  const nameBytes = byteLength(name);
  const validName = name.trim().length > 0 && nameBytes <= 64;
  const multiSupported = (face?.proto_v ?? 1) >= 2;
  // Tra lại bản mới nhất sau mỗi lần poll; enrollUser chỉ là bản chụp lúc mở drawer.
  const enrollTarget =
    data?.users.find((u) => u.user_id === enrollUser?.user_id) ?? enrollUser;
  const multiBlock =
    enrollMode !== "multi_5"
      ? ""
      : !multiSupported
        ? "Cần cập nhật firmware hỗ trợ đăng ký 5 góc."
        : enrollTarget && enrollTarget.template_count > 0
          ? `Người dùng đang có ${enrollTarget.template_count}/5 mẫu — cần xóa mẫu cũ trước khi đăng ký đủ 5 góc.`
          : face && face.capacity - face.count < 5
            ? `Kho trên kit chỉ còn trống ${face.capacity - face.count}/5 chỗ cần cho 5 góc.`
            : "";
  const chooseMode = (mode: FaceEnrollMode) => {
    setEnrollMode(mode);
    setTimeoutValue(enrollTimeouts[mode].initial);
  };
  const seconds = Number(timeout);
  const validTimeout =
    Number.isInteger(seconds) &&
    seconds >= 10 &&
    seconds <= enrollTimeouts[enrollMode].max;

  async function post<T>(
    suffix: string,
    body: unknown,
    onSuccess: (response: T) => void,
  ) {
    if (!canSend) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const response = await api<T>(`${path}/${suffix}`, endSession, {
        csrf,
        body,
      });
      onSuccess(response);
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        failure.status === 409 &&
        failure.code === "STALE_STATE"
      ) {
        setWipe(undefined);
        setActionError(
          "Kho đã thay đổi. Đang tải lại dữ liệu. Hãy kiểm tra phiên bản kho và xác nhận lại thao tác.",
        );
      } else {
        setActionError(errorText(failure));
      }
    } finally {
      setReload((value) => value + 1);
      setBusy(false);
    }
  }

  function mutate(
    suffix: string,
    details: object,
    viewed: StoreStamp | null = stamp,
  ) {
    if (!canMutate || !viewed) return;
    void post<FaceCommand>(
      `face/${suffix}`,
      {
        ...details,
        expected_epoch: viewed.epoch,
        expected_generation: viewed.generation,
      },
      (command) => {
        setSubmitted(command);
        setEnrollUser(undefined);
        setWipe(undefined);
      },
    );
  }

  function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validName) return;
    void post<KitUser>("users", { display_name: name }, () => {
      setName("");
      setNotice("Đã thêm người dùng vào danh bạ kit.");
    });
  }

  function startWipe() {
    if (!canWipe || !stamp || !face) return;
    setWipe({ ...stamp, count: face.count, health: face.health });
    setConfirmation("");
    setRecovery(false);
  }

  const wipeMatches =
    !!wipe &&
    !!stamp &&
    sameStamp(wipe, stamp) &&
    wipe.health === face?.health &&
    wipe.count === face.count;
  const recoveryAvailable = !!face && face.health !== "healthy";
  const wipeConfirmed =
    canWipe &&
    wipeMatches &&
    confirmation === device.id &&
    (!recoveryAvailable || recovery);

  const syncStateLabel = rollback
    ? "Phát hiện lùi kho"
    : syncRequired
      ? "Cần đối soát"
      : face && stamp && !sameStamp(stamp, face)
        ? "Chênh lệch mốc"
        : "Đã khớp";

  const syncStateTone = rollback
    ? "metric-danger"
    : syncRequired || (face && stamp && !sameStamp(stamp, face))
      ? "metric-warn"
      : "metric-ok";

  return (
    <>
      <div aria-live="polite">
        {actionError && <div className="alert alert-error">{actionError}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}
      </div>
      {loadError && (
        <div className="alert alert-error" role="alert">
          {loadError}
        </div>
      )}
      {!data && !loadError && (
        <div className="skeleton-stack" role="status" aria-busy="true">
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      )}
      {status && !status.capability.supported && (
        <p className="hint">Kit hiện không có tín hiệu Face AI v1.1.</p>
      )}

      {face && stamp && (
        <div className="section-block">
          <div className="face-toolbar">
            <div className="face-toolbar-left">
              <h3 className="section-title">Trạng thái kho sinh trắc học</h3>
              <InfoTip
                label="Giải thích chỉ số kho Face AI"
                items={storeMetricGlossary}
                buttonLabel="Giải thích chỉ số"
              />
            </div>
            <div className="face-toolbar-right">
              <InfoTip {...faceTips.sync} />
              <button
                type="button"
                className={`btn btn-sm ${syncRequired ? "btn-primary" : "btn-secondary"}`}
                disabled={!canSend || !!working || otaBlocked}
                onClick={() =>
                  void post<FaceCommand>("face/sync", {}, setSubmitted)
                }
              >
                <RefreshIcon width={14} height={14} />
                {syncing ? "Đang đối soát kho…" : "Đối soát kho (face.sync)"}
              </button>
            </div>
          </div>

          <dl className="metric-grid">
            <div className="metric-cell">
              <dt>Trạng thái kho</dt>
              <dd
                className={
                  face.health === "healthy" ? "metric-ok" : "metric-danger"
                }
              >
                {healthLabels[face.health]}
              </dd>
            </div>
            <div className="metric-cell">
              <dt>Số mẫu</dt>
              <dd className="tabular">
                {face.count} / {face.capacity}
              </dd>
            </div>
            <div className="metric-cell">
              <dt>Chu kỳ kho (epoch)</dt>
              <dd className="mono tabular">{face.epoch}</dd>
            </div>
            <div className="metric-cell">
              <dt>Phiên bản dữ liệu</dt>
              <dd className="mono tabular">{face.generation}</dd>
            </div>
            <div className="metric-cell">
              <dt>Camera</dt>
              <dd className={face.camera_ok ? "metric-ok" : "metric-warn"}>
                {face.camera_ok ? "Sẵn sàng" : "Chưa sẵn sàng"}
              </dd>
            </div>
            <div className="metric-cell">
              <dt>Sự kiện chờ gửi</dt>
              <dd className="tabular">{face.outbox_pending}</dd>
            </div>
            <div className="metric-cell">
              <dt>Sự kiện bị bỏ</dt>
              <dd
                className={`tabular${face.outbox_dropped > 0 ? " metric-warn" : ""}`}
              >
                {face.outbox_dropped}
              </dd>
            </div>
            <div className="metric-cell">
              <dt>Đối soát máy chủ</dt>
              <dd className={syncStateTone}>{syncStateLabel}</dd>
            </div>
          </dl>

          {!sameStamp(stamp, face) && (
            <p className="hint tabular">
              Mốc đã ghi nhận trên máy chủ: Epoch {stamp.epoch} · Thế hệ{" "}
              {stamp.generation}
            </p>
          )}
          {rollback && (
            <div className="alert alert-error" style={{ marginTop: 14 }}>
              <div>
                <strong className="alert-title-row">
                  <AlertCircleIcon width={16} height={16} />
                  <span>STORE_ROLLBACK_DETECTED</span>
                  <InfoTip {...faceTips.rollback} />
                </strong>
                <p>
                  Phát hiện thế hệ kho lùi so với lịch sử máy chủ. Mọi thao tác
                  sửa kho đang bị khóa. Sau khi xác minh, hãy chạy Đối soát kho.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-danger-ghost btn-sm"
                disabled={!canSend || status?.rollback_detected !== true}
                onClick={() => {
                  if (
                    window.confirm(
                      "Bạn đã xác minh phiên bản kho hiện tại của kit và muốn mở khóa cảnh báo?",
                    )
                  )
                    void post("face/acknowledge-rollback", {}, () =>
                      setNotice(
                        "Đã xác minh cảnh báo. Hãy chạy Đối soát kho (face.sync).",
                      ),
                    );
                }}
              >
                Xác minh mở khóa
              </button>
            </div>
          )}
          {syncRequired && (
            <div className="alert alert-warn" style={{ marginTop: 14 }}>
              <div>
                <strong className="alert-title-row">
                  <span>Chưa xác nhận kết quả ghi kho</span>
                  <InfoTip {...faceTips.sync} />
                </strong>
                <p>
                  Chưa có kết quả cuối của một lệnh sửa kho. Hãy chạy Đối soát
                  kho (face.sync) để cập nhật danh mục và mở lại thao tác.
                </p>
              </div>
            </div>
          )}
          {otaBlocked && (
            <p className="hint">
              Kit đang cập nhật hoặc xác minh firmware. Các lệnh Face đang tạm
              khóa.
            </p>
          )}
        </div>
      )}

      {data && (
        <div className="section-block">
          <div className="section-head">
            <div
              className="segmented"
              role="group"
              aria-label="Chế độ xem Face AI"
            >
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={subView === "directory"}
                onClick={() => setSubView("directory")}
              >
                Danh bạ &amp; mẫu ({data.users.length} /{" "}
                {data.status.templates.length})
              </button>
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={subView === "history"}
                onClick={() => setSubView("history")}
              >
                Lịch sử nhận diện &amp; lệnh ({data.events.length} /{" "}
                {commands.length})
              </button>
            </div>
          </div>

          {subView === "directory" ? (
            <>
              <form className="face-inline-form" onSubmit={createUser}>
                <div className="field">
                  <label className="field-label" htmlFor={nameInputId}>
                    Thêm người dùng vào danh bạ kit
                  </label>
                  <input
                    id={nameInputId}
                    required
                    value={name}
                    placeholder="Ví dụ: Nguyễn Văn A"
                    onChange={(event) => setName(event.target.value)}
                    aria-describedby="face-name-bytes"
                  />
                  <span
                    className={`byte-meter-row${nameBytes > 64 ? " over" : ""}`}
                    id="face-name-bytes"
                  >
                    {nameBytes} / 64 byte UTF-8
                  </span>
                </div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!canSend || !validName}
                >
                  Thêm người dùng
                </button>
              </form>

              {enrollUser && (
                <form
                  className="face-drawer"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (canEnroll && validTimeout && !multiBlock)
                      mutate("enroll", {
                        user_id: enrollUser.user_id,
                        enroll_mode: enrollMode,
                        capture_timeout_s: seconds,
                      });
                  }}
                >
                  <h4>Đăng ký khuôn mặt cho {enrollUser.display_name}</h4>
                  <div
                    className="segmented face-mode"
                    role="group"
                    aria-label="Chế độ đăng ký khuôn mặt"
                  >
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={enrollMode === "multi_5"}
                      disabled={!multiSupported}
                      onClick={() => chooseMode("multi_5")}
                    >
                      5 góc có hướng dẫn (mặc định)
                    </button>
                    <button
                      type="button"
                      className="segmented-btn"
                      aria-pressed={enrollMode === "single"}
                      disabled={multiSupported}
                      onClick={() => chooseMode("single")}
                    >
                      1 góc nhanh
                    </button>
                  </div>
                  {multiBlock && (
                    <p className="alert alert-warn" role="alert">
                      {multiBlock}
                    </p>
                  )}
                  <div className="field face-timeout">
                    <label className="field-label" htmlFor={timeoutInputId}>
                      Thời gian chờ chụp (giây)
                    </label>
                    <input
                      id={timeoutInputId}
                      type="number"
                      min={10}
                      max={enrollTimeouts[enrollMode].max}
                      step={1}
                      required
                      value={timeout}
                      onChange={(event) => setTimeoutValue(event.target.value)}
                    />
                  </div>
                  <div className="face-actions">
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={!canEnroll || !validTimeout || !!multiBlock}
                    >
                      Gửi lệnh đăng ký
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setEnrollUser(undefined)}
                    >
                      Đóng
                    </button>
                  </div>
                </form>
              )}

              {enrollProgress && (
                <div
                  className={`alert ${
                    enrollProgress.status === "unconfirmed"
                      ? "alert-warn"
                      : enrollProgress.status === "failed"
                        ? "alert-error"
                        : enrollProgress.status === "completed"
                          ? "alert-success"
                          : "alert-info"
                  }`}
                  role="status"
                >
                  <div>
                    <strong>
                      Đăng ký khuôn mặt: {statusLabels[enrollProgress.status]}
                    </strong>
                    {enrollProgress.status === "capturing" &&
                      (enrollProgress.enroll_mode === "multi_5" ? (
                        <p>
                          Nhìn thẳng vào camera tới khi LCD báo tốt, nhấn ngắn
                          nút BOOT một lần rồi xoay đầu theo mũi tên trên LCD
                          qua 5 góc: thẳng, trái, phải, ngẩng, cúi.
                        </p>
                      ) : (
                        <p>
                          Hãy nhìn vào camera, căn khoảng cách theo LCD rồi nhấn
                          ngắn nút BOOT và giữ yên 3 giây.
                        </p>
                      ))}
                    {enrollProgress.error_code && (
                      <p>
                        {errorLabels.get(enrollProgress.error_code) ??
                          "Kit trả về lỗi."}{" "}
                        <code className="mono">
                          {enrollProgress.error_code}
                        </code>
                      </p>
                    )}
                  </div>
                </div>
              )}

              <FaceTable
                title="Danh bạ của kit"
                count={data.users.length}
                headers={["Người dùng", "Số mẫu", "Thao tác"]}
                empty="Danh bạ chưa có người dùng."
              >
                {data.users.map((user) => (
                  <tr key={user.user_id}>
                    <td>
                      <strong>{user.display_name}</strong>
                      <span className="sub-text mono" title={user.user_id}>
                        {shortId(user.user_id)}
                      </span>
                    </td>
                    <td className="tabular">{user.template_count}</td>
                    <td>
                      <div className="face-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!canEnroll || user.status !== "active"}
                          onClick={() => {
                            const mode = multiSupported ? "multi_5" : "single";
                            setEnrollUser(user);
                            setEnrollMode(mode);
                            setTimeoutValue(enrollTimeouts[mode].initial);
                          }}
                        >
                          Đăng ký khuôn mặt
                        </button>
                        {user.template_count > 0 && (
                          <button
                            type="button"
                            className="btn btn-danger-ghost btn-sm"
                            disabled={!normalStore}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Xóa toàn bộ mẫu của ${user.display_name} trên kit này?`,
                                )
                              )
                                mutate(
                                  `users/${encodeURIComponent(user.user_id)}/delete`,
                                  {},
                                );
                            }}
                          >
                            Xóa toàn bộ mẫu
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </FaceTable>

              <FaceTable
                title="Mẫu khuôn mặt đang lưu"
                count={data.status.templates.length}
                headers={[
                  "Mẫu",
                  "Người dùng",
                  "Góc mặt",
                  "Epoch",
                  "Đăng ký lúc",
                  "Thao tác",
                ]}
                empty="Chưa có mẫu khuôn mặt trong danh mục."
              >
                {data.status.templates.map((template) => (
                  <tr key={`${template.store_epoch}-${template.template_id}`}>
                    <td className="mono tabular">#{template.template_id}</td>
                    <td>
                      {template.display_name ?? "Người dùng ngoài danh bạ"}
                      <span className="sub-text mono" title={template.user_id}>
                        {shortId(template.user_id)}
                      </span>
                    </td>
                    <td>
                      {template.pose_tag ? poseLabels[template.pose_tag] : "—"}
                    </td>
                    <td className="mono tabular">{template.store_epoch}</td>
                    <td className="tabular">
                      {template.enrolled_at
                        ? showTime(template.enrolled_at)
                        : "—"}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-sm"
                        disabled={
                          !normalStore || template.store_epoch !== stamp?.epoch
                        }
                        onClick={() => {
                          if (
                            window.confirm(
                              `Xóa mẫu #${template.template_id} khỏi kit này?`,
                            )
                          )
                            mutate(
                              `templates/${template.template_id}/delete`,
                              {},
                            );
                        }}
                      >
                        Xóa mẫu
                      </button>
                    </td>
                  </tr>
                ))}
              </FaceTable>

              <section
                className="face-danger"
                aria-labelledby="face-wipe-heading"
              >
                <div className="face-danger-head">
                  <div>
                    <h3 id="face-wipe-heading">
                      <span>Khu vực nguy hiểm: Xóa trắng kho</span>
                      <InfoTip {...faceTips.recovery} />
                    </h3>
                    <p>
                      Xóa tất cả mẫu khuôn mặt trên kit. Thao tác này không thể
                      hoàn tác.
                    </p>
                  </div>
                  {!wipe && (
                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-sm"
                      disabled={!canWipe}
                      onClick={startWipe}
                    >
                      Mở xác nhận xóa trắng
                    </button>
                  )}
                </div>
                {wipe && (
                  <form
                    className="face-danger-confirm"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (wipeConfirmed)
                        mutate(
                          "wipe",
                          {
                            confirm: confirmation,
                            allow_recovery: recoveryAvailable && recovery,
                          },
                          wipe,
                        );
                    }}
                  >
                    <p className="tabular">
                      <strong>{wipe.count} mẫu</strong> · Epoch {wipe.epoch} ·
                      Thế hệ {wipe.generation}
                    </p>
                    {!wipeMatches && (
                      <p className="alert alert-error" role="alert">
                        Kho đã thay đổi. Hãy đóng và mở lại bước xác nhận.
                      </p>
                    )}
                    <div className="field">
                      <label className="field-label" htmlFor={wipeInputId}>
                        Nhập đúng mã kit{" "}
                        <code className="mono">{device.id}</code> để xác nhận
                      </label>
                      <input
                        id={wipeInputId}
                        value={confirmation}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) =>
                          setConfirmation(event.target.value)
                        }
                      />
                    </div>
                    {recoveryAvailable && (
                      <div className="face-checkbox-row">
                        <label className="face-checkbox">
                          <input
                            type="checkbox"
                            checked={recovery}
                            onChange={(event) =>
                              setRecovery(event.target.checked)
                            }
                          />
                          <span>Xóa phục hồi kho lỗi / chuyển đổi từ B4</span>
                        </label>
                        <InfoTip {...faceTips.recovery} />
                      </div>
                    )}
                    <div className="face-actions">
                      <button
                        type="submit"
                        className="btn btn-danger-ghost"
                        disabled={!wipeConfirmed}
                      >
                        Xác nhận xóa trắng kho
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setWipe(undefined)}
                      >
                        Hủy
                      </button>
                    </div>
                  </form>
                )}
              </section>
            </>
          ) : (
            <>
              <FaceTable
                title="Lịch sử nhận diện"
                count={data.events.length}
                headers={[
                  "Sự kiện",
                  "Kết quả",
                  "Xảy ra trên kit",
                  "Máy chủ nhận",
                ]}
                empty="Chưa có sự kiện nhận diện."
              >
                {data.events.map((event) => (
                  <tr key={event.event_id}>
                    <td>
                      <span
                        className={`badge badge-${eventLabels[event.event_type].tone}`}
                      >
                        {eventLabels[event.event_type].label}
                      </span>
                    </td>
                    <td>
                      {event.user_id && (
                        <span title={event.user_id}>
                          {event.display_name ?? shortId(event.user_id)}{" "}
                        </span>
                      )}
                      {event.template_id !== null && (
                        <span className="mono tabular">
                          Mẫu #{event.template_id}
                        </span>
                      )}
                      {(event.score !== null || event.margin !== null) && (
                        <span className="sub-text tabular">
                          {event.score !== null && (
                            <span>Điểm {event.score.toFixed(3)} </span>
                          )}
                          {event.margin !== null && (
                            <span>· Chênh lệch {event.margin.toFixed(3)}</span>
                          )}
                        </span>
                      )}
                      {!event.user_id &&
                        event.score === null &&
                        event.margin === null &&
                        "—"}
                    </td>
                    <td className="tabular">
                      {event.occurred_at
                        ? showTime(event.occurred_at)
                        : "Chưa đồng bộ giờ SNTP"}
                    </td>
                    <td className="tabular">{showTime(event.received_at)}</td>
                  </tr>
                ))}
              </FaceTable>

              <FaceTable
                title="Lịch sử thao tác Face AI"
                count={commands.length}
                headers={[
                  "Lệnh",
                  "Trạng thái",
                  "Kết quả / lỗi",
                  "Tạo lúc",
                  "Kết thúc lúc",
                ]}
                empty="Chưa có thao tác nào được ghi nhận."
              >
                {commands.map((command) => (
                  <tr key={command.id}>
                    <td>{commandLabels[command.command_type]}</td>
                    <td>
                      <span
                        className={`badge badge-${command.status === "unconfirmed" ? "warn" : command.status === "capturing" ? "info" : command.status}`}
                      >
                        {statusLabels[command.status]}
                      </span>
                    </td>
                    <td>
                      {command.result_template_id !== null && (
                        <div className="tabular">
                          Mẫu #{command.result_template_id}
                        </div>
                      )}
                      {command.result_removed !== null && (
                        <div className="tabular">
                          Đã xóa {command.result_removed} mẫu
                        </div>
                      )}
                      {command.error_code && (
                        <div>
                          {errorLabels.get(command.error_code) ??
                            "Kit trả về lỗi."}{" "}
                          <code className="mono">{command.error_code}</code>
                        </div>
                      )}
                      {command.result_template_id === null &&
                        command.result_removed === null &&
                        !command.error_code &&
                        "—"}
                    </td>
                    <td className="tabular">{showTime(command.issued_at)}</td>
                    <td className="tabular">
                      {command.finished_at
                        ? showTime(command.finished_at)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </FaceTable>
            </>
          )}
        </div>
      )}
    </>
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { FaceEnrollMode, FaceHealth, FacePresence } from "../src/mqtt-protocol.js";
import { api, ApiError, errorText, pollVisible, sampleTime } from "./api.js";
import {
  activeStatuses,
  byteLength,
  enrollTimeouts,
  faceTips,
  healthLabels,
  poseLabels,
  sameStamp,
  snapshotStamp,
  storeMetricGlossary,
  type FaceCommand,
  type FaceEvent,
  type FaceFlags,
  type FaceStatus,
  type KitUser,
  type StoreStamp,
} from "./face-labels.js";
import { FaceLog } from "./face-log.js";
import { EnrollProgress, PersonCard, PoseBadge, PoseRow, type Person } from "./face-person.js";
import { groupTemplates, type FaceTemplate } from "./face-templates.js";
import {
  Alert,
  Button,
  Card,
  CardHead,
  Cell,
  Checkbox,
  Field,
  InfoTip,
  Input,
  Modal,
  ModalActions,
  PageHead,
  Row,
  Segmented,
  Skeleton,
  Table,
  cx,
} from "./ui.js";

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

const peopleCols = [
  ["Tên", "w-[42%]"],
  ["Mẫu khuôn mặt", "w-[30%]"],
  ["Đăng ký gần nhất", "w-[28%]"],
] as const;
function lastEnrolled(templates: FaceTemplate[]) {
  const latest = templates.reduce((max, t) => (t.enrolled_at && t.enrolled_at > max ? t.enrolled_at : max), "");
  return latest ? sampleTime(latest) : "Chưa có";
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

  if (!supported)
    return (
      <>
        <PageHead title="Khuôn mặt" />
        <Card>
          <p>
            Kit chưa bật Face AI v1.1 hoặc đang ở firmware cũ.
            {device.presence !== "online" && " Kit hiện không trực tuyến."}
          </p>
        </Card>
      </>
    );

  return <FaceControls key={device.boot_id} {...props} />;
}

function FaceControls({ device, fresh, csrf, endSession }: PanelProps) {
  const path = `kits/${encodeURIComponent(device.id)}`;
  const detail = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [incompleteOnly, setIncompleteOnly] = useState(false);
  const [asking, setAsking] = useState<"delete" | "rollback">();
  const [deletion, setDeletion] = useState<{
    stamp: StoreStamp;
    name: string;
    id: string;
    count: number;
    template?: FaceTemplate;
  }>();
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
  const directory = new Map<
    string,
    { user?: KitUser; templates: FaceTemplate[] }
  >();
  for (const user of data?.users ?? [])
    directory.set(user.user_id, { user, templates: [] });
  for (const template of status?.templates ?? []) {
    const group = directory.get(template.user_id);
    if (group) group.templates.push(template);
    else directory.set(template.user_id, { templates: [template] });
  }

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

  useEffect(
    () =>
      pollVisible(async (signal) => {
        try {
          const [statusRes, usersRes, eventsRes] = await Promise.all([
            api<FaceStatus>(`${path}/face`, endSession, undefined, signal),
            api<{ users: KitUser[] }>(
              `${path}/users`,
              endSession,
              undefined,
              signal,
            ),
            api<{ events: FaceEvent[] }>(
              `${path}/face/events`,
              endSession,
              undefined,
              signal,
            ),
          ]);
          if (signal.aborted) return;
          setData({
            status: statusRes,
            users: usersRes.users,
            events: eventsRes.events,
            revision: reload,
          });
          setLoadError("");
        } catch (failure) {
          if (!signal.aborted) setLoadError(errorText(failure));
        }
      }, pollInterval),
    [path, endSession, reload, pollInterval],
  );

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
  const canDelete =
    normalStore && deletion && stamp && sameStamp(deletion.stamp, stamp);
  const search = query.trim().toLowerCase();
  const filtered = !!search || incompleteOnly;
  const everyone = Array.from(directory, ([id, { user, templates }]) => ({
    id,
    user,
    templates,
    name:
      user?.display_name ??
      templates[0]?.display_name ??
      "Người dùng chưa liên kết",
    ...groupTemplates(templates, stamp?.epoch),
  }));
  const people = everyone.filter(
    (person) =>
      person.name.toLowerCase().includes(search) &&
      (!incompleteOnly || person.poseCount < 5),
  );
  const selected = everyone.find((person) => person.id === selectedId) ?? people[0];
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
          ? `Người dùng đang có ${enrollTarget.template_count}/5 mẫu, cần xóa mẫu cũ trước khi đăng ký đủ 5 góc.`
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
        if (command.command_type === "face.enroll") showDetail();
        setEnrollUser(undefined);
        setWipe(undefined);
      },
    );
  }

  // Khi hai cột xếp chồng, chi tiết nằm dưới danh sách nên phải cuộn tới.
  function showDetail() {
    requestAnimationFrame(() => {
      if (window.matchMedia("(max-width: 1279px)").matches)
        detail.current?.scrollIntoView({ block: "start" });
    });
  }

  function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validName) return;
    void post<KitUser>("users", { display_name: name }, (user) => {
      setName("");
      setQuery("");
      setIncompleteOnly(false);
      setSelectedId(user.user_id);
      setNotice("Đã thêm người dùng.");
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
  const drift = !!face && !!stamp && !sameStamp(stamp, face);
  const headline = !face
    ? ""
    : face.health !== "healthy"
      ? healthLabels[face.health]
      : rollback
        ? "Kho khuôn mặt cần xác minh"
        : "Kho khuôn mặt bình thường";
  const syncText = rollback
    ? "phát hiện lùi kho"
    : syncRequired
      ? "cần đối soát"
      : drift
        ? "chênh lệch mốc với máy chủ"
        : "đã khớp với máy chủ";
  const deletePose = deletion?.template?.pose_tag && poseLabels[deletion.template.pose_tag].toLowerCase();

  function askDelete(person: Person, template?: FaceTemplate) {
    if (!stamp) return;
    setDeletion({
      stamp,
      name: person.name,
      count: person.templates.length - person.pending.length,
      id: person.id,
      template,
    });
    setAsking("delete");
  }

  function askEnroll(user: KitUser) {
    setEnrollUser(user);
    chooseMode(multiSupported ? "multi_5" : "single");
    showDetail();
  }

  return (
    <>
      <PageHead title="Khuôn mặt" />
      <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
        {actionError && <Alert tone="error">{actionError}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
      </div>
      {loadError && <Alert tone="error">{loadError}</Alert>}
      {!data && !loadError && <Card><Skeleton label="Đang tải dữ liệu khuôn mặt" rows={6} /></Card>}
      {status && !status.capability.supported && (
        <Alert tone="info">Kit hiện không có tín hiệu Face AI v1.1.</Alert>
      )}
      {rollback && (
        <Alert
          tone="error"
          title={
            <>
              Phiên bản kho trên kit thấp hơn máy chủ đã ghi <InfoTip {...faceTips.rollback} />
            </>
          }
          action={
            <Button
              variant="danger"
              disabled={!canSend || status?.rollback_detected !== true}
              onClick={() => setAsking("rollback")}
            >
              Xác minh mở khóa
            </Button>
          }
        >
          Có thể bộ nhớ kit vừa được khôi phục từ bản cũ. Xác minh rồi chạy Đối soát kho để mở lại
          thao tác.
        </Alert>
      )}
      {syncRequired && (
        <Alert
          tone="warn"
          title={
            <>
              Chưa xác nhận kết quả ghi kho <InfoTip {...faceTips.sync} />
            </>
          }
        >
          Chưa có kết quả cuối của một lệnh sửa kho. Hãy chạy Đối soát kho để cập nhật danh mục và
          mở lại thao tác.
        </Alert>
      )}
      {otaBlocked && (
        <Alert tone="warn">
          Kit đang cập nhật hoặc xác minh firmware. Các lệnh khuôn mặt đang tạm khóa.
        </Alert>
      )}

      {face && stamp && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
            <div className="min-w-0">
              <h2
                className={cx(
                  "text-lg font-semibold tracking-tight",
                  (face.health !== "healthy" || rollback) && "text-bad",
                )}
              >
                {headline}
              </h2>
              <p className="text-muted">
                {face.count} trên {face.capacity} mẫu, {syncText}.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5 max-md:w-full max-md:*:flex-1">
              <InfoTip label="Giải thích chỉ số kho" items={storeMetricGlossary} button="Giải thích chỉ số" />
              <Button
                variant={syncRequired ? "primary" : "secondary"}
                disabled={!canSend || !!working || otaBlocked}
                onClick={() => void post<FaceCommand>("face/sync", {}, setSubmitted)}
              >
                {syncing ? "Đang đối soát kho…" : "Đối soát kho"}
              </Button>
            </div>
          </div>
          <div aria-hidden="true" className="my-4 h-2 overflow-hidden rounded-full bg-line">
            <div
              className={cx("h-full rounded-full", face.count >= face.capacity ? "bg-alert" : "bg-ok")}
              style={{ width: `${Math.min(100, (face.count / face.capacity) * 100)}%` }}
            />
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-3 xl:grid-cols-5">
            {(
              [
                ["Camera", face.camera_ok ? "Sẵn sàng" : "Chưa sẵn sàng", !face.camera_ok],
                ["Sự kiện chờ gửi", face.outbox_pending, false],
                ["Sự kiện bị bỏ", face.outbox_dropped, face.outbox_dropped > 0],
                ["Chu kỳ kho (epoch)", face.epoch, false],
                ["Phiên bản dữ liệu", face.generation, false],
              ] as const
            ).map(([term, text, warn]) => (
              <div key={term}>
                <dt className="text-xs text-muted">{term}</dt>
                <dd className={cx("font-semibold", warn && "text-alert-deep")}>{text}</dd>
              </div>
            ))}
          </dl>
          {drift && (
            <p className="mt-3 text-sm text-muted">
              Mốc máy chủ đã ghi: epoch {stamp.epoch}, thế hệ {stamp.generation}.
            </p>
          )}
        </Card>
      )}

      {data && (
        <Segmented
          label="Chế độ xem khuôn mặt"
          options={[
            ["directory", "Quản lý người dùng"],
            ["history", "Lịch sử nhận diện và lệnh"],
          ]}
          value={subView}
          onChange={setSubView}
        />
      )}
      {data && subView === "history" && (
        <FaceLog
          events={data.events}
          commands={commands}
          users={data.users}
          templates={data.status.templates}
        />
      )}
      {data && subView === "directory" && (
        <>
          <div className="grid items-start gap-3.5 lg:gap-5 xl:grid-cols-[3fr_2fr]">
            <Card>
              <CardHead
                title="Người dùng"
                sub={`${data.users.length} người, ${data.status.templates.length} mẫu`}
              />
              <form className="flex flex-wrap items-start gap-3 border-b border-line pb-5" onSubmit={createUser}>
                <Field
                  label="Thêm người dùng"
                  className="flex-[1_1_220px]"
                  hint={`${nameBytes} / 64 byte UTF-8`}
                  hintBad={nameBytes > 64}
                >
                  {(id, hintId) => (
                    <Input
                      id={id}
                      required
                      value={name}
                      placeholder="Ví dụ: Nguyễn Văn A"
                      autoComplete="off"
                      aria-describedby={hintId}
                      aria-invalid={nameBytes > 64 || undefined}
                      onChange={(event) => setName(event.target.value)}
                    />
                  )}
                </Field>
                <Button type="submit" variant="primary" className="max-md:w-full md:mt-6.5" disabled={!canSend || !validName}>
                  Thêm người dùng
                </Button>
              </form>
              <div className="flex flex-wrap items-end gap-x-5 gap-y-2 py-4">
                <Field label="Tìm theo tên" className="flex-[1_1_220px]">
                  {(id) => <Input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} />}
                </Field>
                <Checkbox checked={incompleteOnly} onChange={(e) => setIncompleteOnly(e.target.checked)}>
                  Chỉ hiện người thiếu mẫu
                </Checkbox>
              </div>
              {directory.size === 0 && !filtered && <p className="text-muted">Kit chưa có người dùng.</p>}
              {filtered && !people.length && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p>Không có người phù hợp</p>
                  <Button
                    onClick={() => {
                      setQuery("");
                      setIncompleteOnly(false);
                    }}
                  >
                    Xóa bộ lọc
                  </Button>
                </div>
              )}
              {people.length > 0 && (
                <Table label="Danh sách người dùng" cols={peopleCols}>
                  {people.map((person) => {
                    const current = person.id === selected?.id;
                    return (
                      <Row key={person.id} selected={current}>
                        <Cell at="main" className="md:py-1!">
                          <button
                            type="button"
                            aria-pressed={current}
                            onClick={() => {
                              setSelectedId(person.id);
                              setEnrollUser(undefined);
                              showDetail();
                            }}
                            className="flex min-h-11 w-full items-center px-3 text-left font-semibold wrap-anywhere hover:text-ok focus-visible:-outline-offset-2"
                          >
                            {person.name}
                          </button>
                        </Cell>
                        <Cell at="end" className="max-md:pr-3"><PoseBadge count={person.poseCount} /></Cell>
                        <Cell at="sub" className="text-muted max-md:hidden">{lastEnrolled(person.templates)}</Cell>
                      </Row>
                    );
                  })}
                </Table>
              )}
            </Card>

            <div ref={detail} className="flex min-w-0 scroll-mt-20 flex-col gap-3.5">
              {enrollProgress && <EnrollProgress
                  command={enrollProgress}
                  name={data.users.find((u) => u.user_id === enrollProgress.user_id)?.display_name}
                />}
              {enrollUser ? (
                <Card>
                  <CardHead title={`Đăng ký khuôn mặt cho ${enrollUser.display_name}`} />
                  <form
                    className="flex flex-col gap-4"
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
                    <fieldset>
                      <legend className="text-sm font-semibold">Chế độ đăng ký</legend>
                      {(
                        [
                          ["multi_5", "5 góc có hướng dẫn (mặc định)", !multiSupported],
                          ["single", "1 góc nhanh", multiSupported],
                        ] as const
                      ).map(([mode, text, disabled]) => (
                        <label key={mode} className={cx("flex min-h-11 items-center gap-2.5", disabled && "text-control")}>
                          <input
                            type="radio"
                            name="enroll-mode"
                            className="size-4.5 accent-ok"
                            checked={enrollMode === mode}
                            disabled={disabled}
                            onChange={() => chooseMode(mode)}
                          />
                          {text}
                        </label>
                      ))}
                    </fieldset>
                    {enrollMode === "multi_5" && <PoseRow />}
                    {multiBlock && <Alert tone="warn">{multiBlock}</Alert>}
                    <Field
                      label="Thời gian chờ chụp (giây)"
                      hint={`Từ 10 đến ${enrollTimeouts[enrollMode].max} giây.`}
                      hintBad={!validTimeout}
                    >
                      {(id, hintId) => (
                        <Input
                          id={id}
                          type="number"
                          min={10}
                          max={enrollTimeouts[enrollMode].max}
                          step={1}
                          required
                          aria-describedby={hintId}
                          value={timeout}
                          onChange={(event) => setTimeoutValue(event.target.value)}
                        />
                      )}
                    </Field>
                    <ModalActions>
                      <Button onClick={() => setEnrollUser(undefined)}>Đóng</Button>
                      <Button type="submit" variant="primary" disabled={!canEnroll || !validTimeout || !!multiBlock}>
                        Gửi lệnh đăng ký
                      </Button>
                    </ModalActions>
                  </form>
                </Card>
              ) : (
                selected && (
                  <PersonCard
                    person={selected}
                    sample={(template) => {
                      const waiting = template.store_epoch !== stamp?.epoch;
                      return {
                        waiting: !waiting
                          ? ""
                          : face?.health === "healthy" &&
                              face.count === 0 &&
                              stamp &&
                              template.store_epoch < stamp.epoch
                            ? "Cần đăng ký lại"
                            : "Chờ đối soát",
                        canDelete: normalStore && !waiting,
                      };
                    }}
                    canEnroll={canEnroll}
                    canDelete={normalStore}
                    onEnroll={askEnroll}
                    onDelete={(template) => askDelete(selected, template)}
                    onCopied={(ok) => {
                      if (ok) setNotice("Đã sao chép ID.");
                      else setActionError("Không thể sao chép ID.");
                    }}
                  />
                )
              )}
            </div>
          </div>

          <Card danger aria-labelledby="face-wipe-heading">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <div className="min-w-0 flex-[1_1_300px]">
                <h2 id="face-wipe-heading" className="font-semibold text-bad">
                  Xóa trắng kho <InfoTip {...faceTips.recovery} />
                </h2>
                <p>Xóa tất cả mẫu khuôn mặt trên kit. Thao tác này không thể hoàn tác.</p>
              </div>
              {!wipe && (
                <Button variant="danger" disabled={!canWipe} onClick={startWipe}>
                  Mở xác nhận xóa trắng
                </Button>
              )}
            </div>
            {wipe && (
              <form
                className="mt-4 flex max-w-110 flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (wipeConfirmed)
                    mutate(
                      "wipe",
                      { confirm: confirmation, allow_recovery: recoveryAvailable && recovery },
                      wipe,
                    );
                }}
              >
                <p>
                  Sẽ xóa <strong className="font-semibold">{wipe.count} mẫu</strong>, epoch {wipe.epoch},
                  thế hệ {wipe.generation}.
                </p>
                {!wipeMatches && (
                  <Alert tone="error">Kho đã thay đổi. Hãy đóng và mở lại bước xác nhận.</Alert>
                )}
                <Field label={`Nhập đúng mã kit ${device.id} để xác nhận`}>
                  {(id) => (
                    <Input
                      id={id}
                      value={confirmation}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  )}
                </Field>
                {recoveryAvailable && (
                  <Checkbox checked={recovery} onChange={(event) => setRecovery(event.target.checked)}>
                    Xóa phục hồi kho lỗi hoặc chuyển đổi từ B4
                  </Checkbox>
                )}
                <div className="flex flex-wrap gap-2.5">
                  <Button type="submit" variant="danger-solid" disabled={!wipeConfirmed}>
                    Xác nhận xóa trắng kho
                  </Button>
                  <Button onClick={() => setWipe(undefined)}>Hủy</Button>
                </div>
              </form>
            )}
          </Card>
        </>
      )}

      <Modal open={asking === "delete" && !!deletion} title="Xác nhận xóa mẫu" onClose={() => setAsking(undefined)}>
        {deletion?.template ? (
          <>
            <p>
              Xóa mẫu #{deletion.template.template_id}
              {deletePose && ` góc ${deletePose}`} của {deletion.name} khỏi kit này?
            </p>
            {deletePose && (
              <Alert tone="warn" title="Không thể đăng ký bù riêng góc này">
                Muốn đủ 5 góc phải xóa hết và đăng ký lại.
              </Alert>
            )}
          </>
        ) : (
          <p>
            Xóa {deletion?.count} mẫu của {deletion?.name}? Người này sẽ không mở cửa bằng khuôn mặt
            trên kit này cho đến khi đăng ký lại.
          </p>
        )}
        {!canDelete && (
          <p role="alert" className="font-semibold text-bad">
            Kho đã thay đổi hoặc chưa sẵn sàng. Hãy đóng và kiểm tra lại.
          </p>
        )}
        <ModalActions>
          <Button onClick={() => setAsking(undefined)}>Hủy</Button>
          <Button
            variant="danger-solid"
            disabled={!canDelete}
            onClick={() => {
              if (!deletion || !canDelete) return;
              setAsking(undefined);
              mutate(
                deletion.template
                  ? `templates/${deletion.template.template_id}/delete`
                  : `users/${encodeURIComponent(deletion.id)}/delete`,
                {},
              );
            }}
          >
            Xác nhận xóa
          </Button>
        </ModalActions>
      </Modal>

      <Modal open={asking === "rollback"} title="Mở khóa cảnh báo lùi kho?" onClose={() => setAsking(undefined)}>
        <p>
          Chỉ mở khóa khi bạn đã xác minh phiên bản kho hiện tại của kit. Sau đó hãy chạy Đối soát
          kho.
        </p>
        <ModalActions>
          <Button onClick={() => setAsking(undefined)}>Hủy</Button>
          <Button
            variant="danger-solid"
            disabled={!canSend || status?.rollback_detected !== true}
            onClick={() => {
              setAsking(undefined);
              void post("face/acknowledge-rollback", {}, () =>
                setNotice("Đã xác minh cảnh báo. Hãy chạy Đối soát kho."),
              );
            }}
          >
            Đã xác minh, mở khóa
          </Button>
        </ModalActions>
      </Modal>
    </>
  );
}

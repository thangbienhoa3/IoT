import { Pager } from "./pager.js";
import { AutoUnlockPanel } from "./auto-unlock-panel.js";
import { useEffect, useId, useRef, useState } from "react";
import type { DoorPresence } from "../src/mqtt-protocol.js";
import { api, atTime, errorText, pollVisible } from "./api.js";

type DoorStatus =
  | "pending"
  | "sent"
  | "triggered"
  | "completed"
  | "failed"
  | "unconfirmed"
  | "timed_out";
type DoorCommand = {
  id: string;
  action: "unlock" | "lock";
  duration_ms: number | null;
  status: DoorStatus;
  error_code: string | null;
  issued_at: string;
  trigger_source?: "manual" | "face_auto";
};
type DoorHistory = {
  has_more: boolean;
  commands: DoorCommand[];
  block_reason: string | null;
  lock_block_reason: string | null;
  opened_at: string | null;
  opened_by: string | null;
  simulation: { opened_at: string } | null;
};

const statusLabels: Record<DoorStatus, string> = {
  pending: "Đang chờ gửi",
  sent: "Đã gửi",
  triggered: "Đã mở khóa",
  completed: "Hoàn tất",
  failed: "Thất bại",
  unconfirmed: "Chưa xác nhận",
  timed_out: "Hết thời gian chờ",
};
export const reasons: Record<string, string> = {
  MQTT_OFFLINE: "Chưa nhận được tín hiệu mới từ kit. Kiểm tra kết nối MQTT.",
  MQTT_KIT_UNCLAIMED: "Cần ghép nối kit trước khi mở khóa.",
  DOOR_DISABLED: "Kit chưa bật ngõ ra khóa cửa.",
  DOOR_FIRMWARE_REQUIRED: "Cần cập nhật firmware để điều khiển cửa.",
  DOOR_BUSY: "Chờ kit xử lý lệnh cửa.",
  DOOR_COOLDOWN: "Kit đang nghỉ 2 giây sau khi khóa lại.",
  DOOR_RATE_LIMITED: "Đã đạt 6 lệnh cùng loại trong một phút.",
  OTA_BUSY: "Kit đang cập nhật firmware.",
  OTA_PENDING_VERIFY: "Kit đang chờ xác minh firmware.",
  clock_unsynced: "Đồng hồ của kit chưa đồng bộ.",
  expired: "Lệnh đã hết hạn.",
  wrong_boot_id: "Kit đã đổi phiên khởi động.",
  invalid_command: "Lệnh không hợp lệ.",
  duplicate_conflict: "Mã lệnh đã được sử dụng.",
  unsupported_type: "Kit không hỗ trợ loại lệnh này.",
  busy: "Bộ đệm lệnh của kit đang đầy.",
  // Lệnh tự mở cửa bị hủy ở bước kiểm tra lại ngay trước khi gửi.
  PERMISSION_DENIED: "Quyền mở cửa đã bị thu hồi trước khi gửi lệnh.",
  PERMISSION_EXPIRED: "Quyền mở cửa đã hết hạn trước khi gửi lệnh.",
  EVENT_STALE: "Sự kiện quá 10 giây trước khi gửi lệnh.",
  FACE_STORE_UNTRUSTED: "Kho khuôn mặt trên kit thay đổi trước khi gửi lệnh.",
  BOOT_MISMATCH: "Kit vừa khởi động lại trước khi gửi lệnh.",
  COMMAND_EXPIRED: "Lệnh hết hạn trước khi gửi.",
  DISPATCH_ERROR: "Lỗi cơ sở dữ liệu trước khi gửi, lệnh chưa được gửi.",
};

const isActive = (command: DoorCommand) =>
  ["pending", "sent"].includes(command.status);

export function DoorPanel({
  device,
  fresh,
  csrf,
  endSession,
}: {
  device: {
    id: string;
    paired: number;
    presence: string;
    ota_state?: string;
    door?: DoorPresence | null;
  };
  fresh: boolean;
  csrf: string;
  endSession: () => void;
}) {
  const path = `kits/${device.id}/door`;
  const heading = useId(),
    dialogTitle = useId(),
    confirmId = useId();
  const reasonId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(5);
  const key = `${path}/commands?limit=${pageSize}&offset=${page * pageSize}`;
  const [data, setData] = useState<{ key: string; history: DoorHistory }>();
  const history = data?.key === key ? data.history : undefined;
  const [historyError, setHistoryError] = useState("");
  const [actionError, setActionError] = useState("");
  const [awaitingId, setAwaitingId] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [confirmation, setConfirmation] = useState("");

  useEffect(
    () =>
      pollVisible(async (signal) => {
        let interval = 1500;
        try {
          const next = await api<DoorHistory>(
            key,
            endSession,
            undefined,
            signal,
          );
          if (signal.aborted) return;
          setData({ key, history: next });
          setHistoryError("");
          if (next.commands.some(isActive)) interval = 650;
          setAwaitingId((id) =>
            next.commands.some((command) => command.id === id) ? "" : id,
          );
        } catch (failure) {
          if (!signal.aborted) setHistoryError(errorText(failure));
        }
        return interval;
      }),
    [key, endSession, refresh],
  );

  const online = fresh && device.presence === "online";
  const simulation = online && !device.door?.enabled && history?.simulation;
  const known = online && device.door?.enabled && device.door.proto_v === 2;
  const open = known && device.door?.state === "unlocked";
  const since = simulation
    ? simulation.opened_at
    : open
      ? history?.opened_at
      : null;
  const prolonged = since && Date.now() - Date.parse(since) > 600000;
  const common =
    (busy ? "Đang gửi lệnh." : "") ||
    (!device.paired ? reasons.MQTT_KIT_UNCLAIMED : "") ||
    (!online ? reasons.MQTT_OFFLINE : "") ||
    (device.door && device.door.proto_v !== 2
      ? reasons.DOOR_FIRMWARE_REQUIRED
      : "") ||
    (!device.door?.enabled && !simulation ? reasons.DOOR_DISABLED : "") ||
    (awaitingId ? reasons.DOOR_BUSY : "") ||
    historyError ||
    (!history ? "Đang kiểm tra trạng thái lệnh." : "");
  const reason =
    common ||
    (open || simulation ? "Đang mở khóa." : "") ||
    (device.ota_state === "busy" ? reasons.OTA_BUSY : "") ||
    (device.ota_state === "pending_verify" ? reasons.OTA_PENDING_VERIFY : "") ||
    (history?.block_reason
      ? (reasons[history.block_reason] ?? "Chưa thể mở khóa.")
      : "");
  const lockReason =
    common ||
    (!open && !simulation ? "Đã khóa." : "") ||
    (history?.lock_block_reason
      ? (reasons[history.lock_block_reason] ?? "Chưa thể khóa.")
      : "");

  async function send(action: "unlock" | "lock") {
    if (action === "lock" ? lockReason : reason || confirmation !== "MO-CUA")
      return;
    setBusy(true);
    setActionError("");
    try {
      const accepted = await api<{ id?: string }>(
        path + "/" + action,
        endSession,
        {
          csrf,
          body: action === "unlock" ? { confirm: confirmation } : {},
        },
      );
      setPage(0);
      setAwaitingId(accepted.id ?? "");
      dialog.current?.close();
    } catch (failure) {
      setActionError(errorText(failure));
    } finally {
      setBusy(false);
      setRefresh((value) => value + 1);
    }
  }

  return (
    <>
      <section className="door-control" aria-labelledby={heading}>
        <div>
          <h3
            id={heading}
            className={"door-state" + (prolonged ? " door-warning" : "")}
            aria-live="polite"
          >
            {simulation
              ? "Mô phỏng đang mở"
              : open
                ? "Đang mở"
                : known
                  ? "Đã khóa"
                  : "Chưa rõ trạng thái khóa"}
            {since && " từ " + atTime(since).slice(0, 5)}
            {open && history?.opened_by && ", bởi " + history.opened_by}
            {prolonged && " · Đã quá 10 phút"}
          </h3>
          <p
            id={reasonId}
            role="status"
            ref={status}
            tabIndex={-1}
            className="sub-text"
          >
            {(open || simulation ? lockReason : reason) ||
              "Kit giữ mở kể cả khi mất mạng."}
          </p>
          {actionError && !dialog.current?.open && (
            <p role="alert">{actionError}</p>
          )}
        </div>
        <div className="door-actions">
          <button
            ref={opener}
            className={reason ? "btn btn-secondary" : "btn btn-primary"}
            title={reason || undefined}
            type="button"
            disabled={!!reason}
            aria-describedby={reasonId}
            onClick={() => {
              setConfirmation("");
              setActionError("");
              dialog.current?.showModal();
            }}
          >
            Mở khóa
          </button>
          <button
            type="button"
            className={lockReason ? "btn btn-secondary" : "btn btn-primary"}
            disabled={!!lockReason}
            title={lockReason || undefined}
            aria-describedby={reasonId}
            onClick={() => void send("lock")}
          >
            {simulation ? "Khóa mô phỏng" : "Khóa cửa"}
          </button>
        </div>
      </section>
      <AutoUnlockPanel
        outputDisabled={device.door?.enabled === false}
        deviceId={device.id}
        csrf={csrf}
        endSession={endSession}
      />
      <section className="door-panel">
        <h3 className="section-title">Lịch sử lệnh cửa</h3>
        {historyError && <p role="alert">{historyError}</p>}
        {!historyError && !history?.commands.length && (
          <p className="hint">
            {history ? "Chưa có lệnh cửa." : "Đang tải lịch sử…"}
          </p>
        )}
        {!!history?.commands.length && (
          <div className="table-wrap">
            <table className="stack-table" aria-label="Lịch sử lệnh cửa">
              <thead>
                <tr>
                  <th scope="col">Thời điểm</th>
                  <th scope="col">Hành động</th>
                  <th scope="col">Kết quả</th>
                </tr>
              </thead>
              <tbody>
                {history.commands.map((command) => (
                  <tr key={command.id}>
                    <td className="tabular">{atTime(command.issued_at)}</td>
                    <td>
                      {command.action === "lock" ? "Khóa" : "Mở"} ·{" "}
                      {command.trigger_source === "face_auto"
                        ? "Khuôn mặt"
                        : "Từ xa"}
                      {command.duration_ms != null &&
                        " · " +
                          (command.duration_ms / 1000).toLocaleString("vi-VN") +
                          " giây"}
                    </td>
                    <td>
                      <span
                        className={`badge badge-${command.status === "triggered" ? "info" : command.status}`}
                      >
                        {statusLabels[command.status]}
                      </span>
                      {command.error_code && (
                        <div className="sub-text">
                          {reasons[command.error_code] ?? command.error_code}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {history &&
          !awaitingId &&
          (page > 0 || history.commands.length > 0) && (
            <Pager
              page={page}
              pageSize={pageSize}
              hasMore={history.has_more}
              setPage={setPage}
              setPageSize={setPageSize}
            />
          )}
      </section>
      <dialog
        ref={dialog}
        className="door-dialog"
        aria-labelledby={dialogTitle}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          if (opener.current && !opener.current.disabled)
            opener.current.focus();
          else status.current?.focus();
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send("unlock");
          }}
        >
          <h3 id={dialogTitle} className="section-title">
            Xác nhận mở khóa cửa
          </h3>
          <p className="sub-text">Kit {device.id}</p>
          <p>
            Kit sẽ giữ mở cho đến khi có lệnh khóa. Nếu mất mạng, bạn sẽ không
            thể khóa từ xa.
          </p>
          <div className="field">
            <label htmlFor={confirmId} className="field-label">
              Nhập MO-CUA để xác nhận
            </label>
            <input
              id={confirmId}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </div>
          {(actionError || reason) && (
            <p role="alert">{actionError || reason}</p>
          )}
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => dialog.current?.close()}
            >
              Hủy
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!!reason || confirmation !== "MO-CUA"}
            >
              Xác nhận mở khóa
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

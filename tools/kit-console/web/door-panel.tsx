import { Pager } from "./pager.js";
import { AutoUnlockPanel } from "./auto-unlock-panel.js";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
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
  duration_ms: number;
  status: DoorStatus;
  error_code: string | null;
  issued_at: string;
  trigger_source?: "manual" | "face_auto";
};
type DoorHistory = { has_more: boolean; commands: DoorCommand[]; block_reason: string | null };

const statusLabels: Record<DoorStatus, string> = {
  pending: "Đang chờ gửi",
  sent: "Đã gửi",
  triggered: "Đã bật ngõ ra",
  completed: "Hoàn tất",
  failed: "Thất bại",
  unconfirmed: "Chưa xác nhận",
  timed_out: "Hết thời gian chờ",
};
export const reasons: Record<string, string> = {
  MQTT_OFFLINE: "Chưa nhận được tín hiệu mới từ kit. Kiểm tra kết nối MQTT.",
  MQTT_KIT_UNCLAIMED: "Cần ghép nối kit trước khi mở khóa.",
  DOOR_DISABLED: "Kit chưa bật ngõ ra khóa cửa.",
  DOOR_BUSY: "Chờ lệnh mở khóa kết thúc.",
  DOOR_COOLDOWN: "Kit đang nghỉ 2 giây sau khi khóa lại.",
  DOOR_RATE_LIMITED: "Đã đạt 6 lượt mở khóa trong một phút.",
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
  ["pending", "sent", "triggered"].includes(command.status);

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
    durationId = useId(),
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
  const [duration, setDuration] = useState(3);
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

  const reason =
    (busy ? "Đang gửi lệnh mở khóa." : "") ||
    (!device.paired ? reasons.MQTT_KIT_UNCLAIMED : "") ||
    (!fresh || device.presence !== "online" ? reasons.MQTT_OFFLINE : "") ||
    (!device.door?.enabled ? reasons.DOOR_DISABLED : "") ||
    (device.ota_state === "busy" ? reasons.OTA_BUSY : "") ||
    (device.ota_state === "pending_verify" ? reasons.OTA_PENDING_VERIFY : "") ||
    (device.door?.state === "unlocked" ? "Đang mở khóa." : "") ||
    (awaitingId ? reasons.DOOR_BUSY : "") ||
    historyError ||
    (!history ? "Đang kiểm tra trạng thái lệnh." : "") ||
    (history?.block_reason
      ? (reasons[history.block_reason] ?? "Chưa thể mở khóa.")
      : "");

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reason || confirmation !== "MO-CUA") return;
    setBusy(true);
    setActionError("");
    try {
      const accepted = await api<{ id: string }>(path + "/unlock", endSession, {
        csrf,
        body: { duration_ms: duration * 1000, confirm: confirmation },
      });
      setPage(0);
      setAwaitingId(accepted.id);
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
          <h3 id={heading} className="section-title">Mở cửa từ xa</h3>
          <p id={reasonId} role="status" ref={status} tabIndex={-1} className="sub-text">
            {reason}
          </p>
        </div>
        <button
          ref={opener}
          className="btn btn-primary"
          type="button"
          disabled={!!reason}
          aria-describedby={reasonId}
          onClick={() => {
            setConfirmation("");
            setActionError("");
            dialog.current?.showModal();
          }}
        >
          Mở cửa
        </button>
      </section>
      <AutoUnlockPanel
        outputDisabled={device.door?.enabled === false}
        deviceId={device.id}
        csrf={csrf}
        endSession={endSession}
      />
      <section className="door-panel">
        <h3 className="section-title">Lịch sử lệnh mở khóa</h3>
        {historyError && <p role="alert">{historyError}</p>}
        {!historyError && !history?.commands.length && (
          <p className="hint">{history ? "Chưa có lệnh mở khóa." : "Đang tải lịch sử…"}</p>
        )}
        {!!history?.commands.length && (
          <div className="table-wrap">
            <table className="stack-table" aria-label="Lịch sử lệnh mở khóa">
              <thead>
                <tr>
                  <th scope="col">Thời điểm</th>
                  <th scope="col">Nguồn và thời lượng</th>
                  <th scope="col">Kết quả</th>
                </tr>
              </thead>
              <tbody>
                {history.commands.map((command) => (
                  <tr key={command.id}>
                    <td className="tabular">{atTime(command.issued_at)}</td>
                    <td>
                      {command.trigger_source === "face_auto"
                        ? "Khuôn mặt"
                        : "Từ xa"}
                      {" · "}{(command.duration_ms / 1000).toLocaleString("vi-VN")} giây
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
        {history && !awaitingId && (page > 0 || history.commands.length > 0) && (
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
        <form onSubmit={(event) => void unlock(event)}>
          <h3 id={dialogTitle} className="section-title">
            Xác nhận mở khóa cửa
          </h3>
          <p className="sub-text">Kit {device.id}</p>
          <div className="field">
            <label htmlFor={durationId} className="field-label">
              Thời lượng mở khóa ({duration} giây)
            </label>
            <input
              id={durationId}
              type="range"
              min={1}
              max={5}
              step={1}
              value={duration}
              aria-valuetext={`${duration} giây`}
              onChange={(event) => setDuration(event.target.valueAsNumber)}
            />
          </div>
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

import { useEffect, useId, useRef, useState } from "react";
import type { DoorPresence } from "../src/mqtt-protocol.js";
import { api, atTime, errorText, pollVisible, sinceText } from "./api.js";
import { AutoUnlockPanel } from "./auto-unlock-panel.js";
import {
  Badge,
  Button,
  Card,
  CardHead,
  Cell,
  Field,
  Input,
  Modal,
  ModalActions,
  PageHead,
  Pager,
  Row,
  Skeleton,
  Sub,
  Table,
  cx,
  type Tone,
} from "./ui.js";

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

const statusTones: Record<DoorStatus, Tone> = {
  pending: "neutral",
  sent: "info",
  triggered: "info",
  completed: "ok",
  failed: "alert",
  unconfirmed: "alert",
  timed_out: "alert",
};

const isActive = (command: DoorCommand) =>
  ["pending", "sent"].includes(command.status);

type DoorProps = {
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
};

export function useDoor({ device, fresh, csrf, endSession }: DoorProps) {
  const path = `kits/${device.id}/door`;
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

  async function send(action: "unlock" | "lock", confirmation = "") {
    if (action === "lock" ? lockReason : reason || confirmation !== "MO-CUA")
      return false;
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
      return true;
    } catch (failure) {
      setActionError(errorText(failure));
      return false;
    } finally {
      setBusy(false);
      setRefresh((value) => value + 1);
    }
  }


  // Chỉ suy ra giờ khóa khi lệnh mới nhất là lệnh khóa đã xong.
  const newest = page === 0 ? history?.commands[0] : undefined;
  const lockedAt =
    known && !open && newest?.action === "lock" && newest.status === "completed"
      ? newest.issued_at
      : null;
  return {
    deviceId: device.id,
    title:
      (simulation
        ? "Mô phỏng đang mở"
        : open
          ? "Cửa đang mở"
          : known
            ? "Cửa đã khóa"
            : "Chưa rõ trạng thái khóa") +
      (since || lockedAt ? " từ " + sinceText((since || lockedAt)!) : "") +
      (open && history?.opened_by ? ", bởi " + history.opened_by : "") +
      (prolonged ? ". Đã quá 10 phút" : ""),
    active: !!open || !!simulation,
    simulation: !!simulation,
    prolonged: !!prolonged,
    reason,
    lockReason,
    actionError,
    setActionError,
    busy,
    send,
    history,
    historyError,
    awaitingId,
    page,
    setPage,
    pageSize,
    setPageSize,
  };
}
export type Door = ReturnType<typeof useDoor>;

export function DoorCard({ door, note }: { door: Door; note?: string }) {
  const heading = useId();
  const reasonId = useId();
  const [asking, setAsking] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const { reason, lockReason, active, actionError, busy } = door;

  return (
    <Card aria-labelledby={heading} className="flex flex-wrap items-center gap-x-6 gap-y-4">
      <div className="min-w-0 flex-[1_1_300px]">
        <h2
          id={heading}
          aria-live="polite"
          data-prolonged={door.prolonged || undefined}
          className={cx("text-lg font-semibold tracking-tight wrap-anywhere", active && "text-alert-deep")}
        >
          {door.title}
        </h2>
        <p ref={status} id={reasonId} role="status" tabIndex={-1} className="text-muted">
          {(active ? lockReason : reason) || note || "Kit giữ mở kể cả khi mất mạng."}
        </p>
        {actionError && !asking && (
          <p role="alert" className="font-semibold text-bad">{actionError}</p>
        )}
      </div>
      <div className="flex gap-2.5 max-md:w-full max-md:*:flex-1">
        <Button
          ref={opener}
          variant={reason ? "secondary" : "primary"}
          disabled={!!reason}
          title={reason || undefined}
          aria-describedby={reasonId}
          onClick={() => {
            setConfirmation("");
            door.setActionError("");
            setAsking(true);
          }}
        >
          Mở khóa
        </Button>
        <Button
          variant={lockReason ? "secondary" : "primary"}
          disabled={!!lockReason}
          title={lockReason || undefined}
          aria-describedby={reasonId}
          onClick={() => void door.send("lock")}
        >
          {door.simulation ? "Khóa mô phỏng" : "Khóa cửa"}
        </Button>
      </div>
      <Modal
        open={asking}
        busy={busy}
        title="Xác nhận mở khóa cửa"
        onClose={() => setAsking(false)}
        onCloseAutoFocus={(event) => {
          // Nút mở bị khóa sau khi gửi lệnh, nên đưa tiêu điểm về dòng trạng thái.
          event.preventDefault();
          if (opener.current && !opener.current.disabled) opener.current.focus();
          else status.current?.focus();
        }}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void door.send("unlock", confirmation).then((sent) => sent && setAsking(false));
          }}
        >
          <p>
            Kit {door.deviceId} sẽ giữ mở cho đến khi có lệnh khóa. Nếu mất mạng, bạn sẽ không thể
            khóa từ xa.
          </p>
          <Field label="Nhập MO-CUA để xác nhận">
            {(id) => (
              <Input
                id={id}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
              />
            )}
          </Field>
          {(actionError || reason) && (
            <p role="alert" className="font-semibold text-bad">{actionError || reason}</p>
          )}
          <ModalActions>
            <Button disabled={busy} onClick={() => setAsking(false)}>Hủy</Button>
            <Button type="submit" variant="primary" disabled={!!reason || confirmation !== "MO-CUA"}>
              Xác nhận mở khóa
            </Button>
          </ModalActions>
        </form>
      </Modal>
    </Card>
  );
}

const cols = [
  ["Thời điểm", "w-[28%]"],
  ["Hành động", "w-[34%]"],
  ["Kết quả", "w-[38%]"],
] as const;

export function DoorPanel(props: DoorProps) {
  const door = useDoor(props);
  const { history, historyError } = door;
  return (
    <>
      <PageHead title="Cửa" />
      <DoorCard door={door} />
      <div className="grid items-start gap-3.5 lg:gap-5 xl:grid-cols-[3fr_2fr]">
        <Card className="max-xl:order-last">
          <CardHead title="Lịch sử lệnh cửa" />
          {historyError && <p role="alert" className="font-semibold text-bad">{historyError}</p>}
          {!historyError && !history && <Skeleton label="Đang tải lịch sử lệnh cửa" />}
          {!historyError && history?.commands.length === 0 && (
            <p className="text-muted">Chưa có lệnh cửa.</p>
          )}
          {!!history?.commands.length && (
            <Table label="Lịch sử lệnh cửa" cols={cols}>
              {history.commands.map((command) => (
                <Row key={command.id}>
                  <Cell at="sub" className="text-muted max-md:row-start-2">{atTime(command.issued_at)}</Cell>
                  <Cell at="main" className="max-md:row-start-1">
                    <span className="font-semibold">{command.action === "lock" ? "Khóa" : "Mở"}</span>
                    <Sub>
                      {command.trigger_source === "face_auto" ? "Khuôn mặt" : "Từ xa"}
                      {command.duration_ms != null &&
                        ", " + (command.duration_ms / 1000).toLocaleString("vi-VN") + " giây"}
                    </Sub>
                  </Cell>
                  <Cell at="end">
                    <Badge tone={statusTones[command.status]}>{statusLabels[command.status]}</Badge>
                    {command.error_code && (
                      <Sub className="mt-1">{reasons[command.error_code] ?? command.error_code}</Sub>
                    )}
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
          {history && !door.awaitingId && (door.page > 0 || history.commands.length > 0) && (
            <Pager
              page={door.page}
              pageSize={door.pageSize}
              hasMore={history.has_more}
              setPage={door.setPage}
              setPageSize={door.setPageSize}
            />
          )}
        </Card>
        <AutoUnlockPanel
          outputDisabled={props.device.door?.enabled === false}
          deviceId={props.device.id}
          csrf={props.csrf}
          endSession={props.endSession}
        />
      </div>
    </>
  );
}

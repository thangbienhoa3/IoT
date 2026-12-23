import { Pager } from "./pager.js";
import { useEffect, useId, useState } from "react";
import { api, atTime, errorText, pollVisible } from "./api.js";
import { AlertCircleIcon, RefreshIcon } from "./icons.js";
import { reasons as doorReasons } from "./door-panel.js";

export type AccessType = "recognized" | "unknown" | "ambiguous" | "remote";
export type AccessResult =
  | "opened"
  | "pending"
  | "failed"
  | "unconfirmed"
  | "denied"
  | "rejected"
  | "recorded";
export type AccessItem = {
  at: string;
  type: AccessType;
  user_id: string | null;
  display_name: string | null;
  actor: string | null;
  duration_ms: number | null;
  result: AccessResult;
  reason: string | null;
  score: number | null;
  ref_id: string;
};
type History = { items: AccessItem[]; has_more: boolean };

export const typeLabels: Record<AccessType, string> = {
  recognized: "Nhận diện đúng",
  unknown: "Người lạ",
  ambiguous: "Không chắc chắn",
  remote: "Mở từ xa",
};
export const resultLabels: Record<AccessResult, [string, string]> = {
  opened: ["Đã mở cửa", "completed"],
  pending: ["Đang mở", "info"],
  failed: ["Mở cửa lỗi", "failed"],
  unconfirmed: ["Chưa xác nhận", "warn"],
  denied: ["Không mở", "warn"],
  rejected: ["Từ chối", "neutral"],
  recorded: ["Đã ghi nhận", "neutral"],
};
const denyReasons: Record<string, string> = {
  AUTO_UNLOCK_DISABLED: "Tự mở cửa đang tắt",
  CLOCK_UNSYNCED: "Đồng hồ kit chưa đồng bộ",
  EVENT_STALE: "Sự kiện đến trễ quá 10 giây",
  DEVICE_OFFLINE: "Kit mất kết nối",
  BOOT_MISMATCH: "Kit vừa khởi động lại",
  FACE_STORE_UNTRUSTED: "Kho khuôn mặt chưa đối soát",
  USER_DISABLED: "Người dùng đang bị khóa",
  PERMISSION_DENIED: "Chưa được cấp quyền mở cửa",
  PERMISSION_EXPIRED: "Ngoài khung giờ được phép",
};
export const reasonText = (code: string | null) =>
  code ? (denyReasons[code] ?? doorReasons[code] ?? code) : "";


export function ResultBadge({ item }: { item: AccessItem }) {
  const [label, tone] = resultLabels[item.result];
  return <span className={`badge badge-${tone}`}>{label}</span>;
}

export const who = (item: AccessItem) =>
  item.type === "remote"
    ? `Quản trị: ${item.actor ?? "tài khoản đã xóa"}`
    : item.type === "recognized"
      ? (item.display_name ?? "Người đã xóa")
      : "Không xác định";

// API nhận khoảng nửa mở theo ngày Việt Nam, kể cả khi trình duyệt ở múi giờ khác.
const dayStart = (value: string, days = 0) => {
  const d = new Date(`${value}T00:00:00+07:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
};

export function AccessPanel({
  deviceId,
  endSession,
}: {
  deviceId: string;
  endSession: () => void;
}) {
  const heading = useId();
  const fromId = useId();
  const toId = useId();
  const typeId = useId();
  const userId = useId();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [type, setType] = useState("");
  const [user, setUser] = useState("");
  const [pageSize, setPageSize] = useState(5);
  const [page, setPage] = useState(0);
  const [userError, setUserError] = useState(false);
  const [users, setUsers] = useState<{ user_id: string; display_name: string }[]>([]);
  const [data, setData] = useState<{ key: string; history: History }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  const query = new URLSearchParams({
    limit: String(pageSize),
    offset: String(page * pageSize),
  });
  if (from) query.set("from", dayStart(from));
  if (to) query.set("to", dayStart(to, 1));
  if (type) query.set("type", type);
  if (user) query.set("user_id", user);
  const key = `kits/${deviceId}/access/history?${query}`;
  const invalidRange = !!from && !!to && from > to;

  useEffect(() => {
    const controller = new AbortController();
    void api<{ users: { user_id: string; display_name: string }[] }>(
      `kits/${deviceId}/users`,
      endSession, undefined, controller.signal,
    )
      .then((r) => {
        if (controller.signal.aborted) return;
        setUsers(r.users);
        setUserError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setUserError(true);
      });
    return () => controller.abort();
  }, [deviceId, endSession, retry]);

  useEffect(() => {
    setError("");
    if (invalidRange) return;
    return pollVisible(async (signal) => {
      try {
        const history = await api<History>(key, endSession, undefined, signal);
        if (signal.aborted) return;
        setData({ key, history });
        setError("");
      } catch (failure) {
        if (!signal.aborted) setError(errorText(failure));
      }
      return 5000;
    });
  }, [key, endSession, invalidRange, retry]);

  const history = data?.key === key ? data.history : undefined;
  const filtered = !!(from || to || type || user);
  const change = (set: (v: string) => void) => (v: string) => {
    set(v);
    setPage(0);
  };

  return (
    <section aria-labelledby={heading}>
      <div className="section-head">
        <h3 id={heading} className="section-title">
          Lịch sử ra vào
        </h3>
        {filtered && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setFrom("");
              setTo("");
              setType("");
              setUser("");
              setPage(0);
            }}
          >
            Xóa bộ lọc
          </button>
        )}
      </div>
      <div className="access-filters">
        <div className="field">
          <label className="field-label" htmlFor={fromId}>
            Từ ngày
          </label>
          <input
            id={fromId}
            type="date"
            value={from}
            onChange={(e) => change(setFrom)(e.target.value)}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor={toId}>
            Đến ngày
          </label>
          <input
            id={toId}
            type="date"
            value={to}
            onChange={(e) => change(setTo)(e.target.value)}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor={typeId}>
            Loại sự kiện
          </label>
          <select
            id={typeId}
            value={type}
            onChange={(e) => change(setType)(e.target.value)}
          >
            <option value="">Tất cả</option>
            {(Object.keys(typeLabels) as AccessType[]).map((t) => (
              <option key={t} value={t}>
                {typeLabels[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={userId}>
            Người
          </label>
          <select
            id={userId}
            disabled={userError}
            value={user}
            onChange={(e) => change(setUser)(e.target.value)}
          >
            <option value="">Tất cả</option>
            {users.map((u) => (
              <option key={u.user_id} value={u.user_id}>
                {u.display_name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {userError && (
        <div className="alert alert-error access-error" role="alert">
          <span>Không tải được danh sách người dùng.</span>
          <button type="button" className="btn btn-secondary btn-sm"
            onClick={() => setRetry(n => n + 1)}>
            Tải lại danh sách
          </button>
        </div>
      )}
      {invalidRange ? (
        <p role="alert" className="alert alert-error">
          Ngày kết thúc không được trước ngày bắt đầu.
        </p>
      ) : error ? (
        <div className="alert alert-error access-error">
          <div className="alert-content" role="alert">
            <AlertCircleIcon />
            <div>
              <strong>Không tải được lịch sử ra vào</strong>
              <p>{error}</p>
              <p>Trang sẽ tự thử lại sau 5 giây.</p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setData(undefined);
              setRetry((n) => n + 1);
            }}
          >
            <RefreshIcon width={15} height={15} />
            Thử lại
          </button>
        </div>
      ) : !history ? (
        <div
          className="skeleton-stack"
          role="status"
          aria-busy="true"
          aria-label="Đang tải lịch sử ra vào"
        >
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      ) : history.items.length === 0 ? (
        <div className="empty-state">
          <p>
            {filtered
              ? "Không có sự kiện nào khớp bộ lọc."
              : "Chưa có lượt ra vào nào. Đứng trước camera của kit hoặc mở cửa từ xa để tạo sự kiện đầu tiên."}
          </p>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="stack-table" aria-labelledby={heading}>
              <thead>
                <tr>
                  <th scope="col">Thời điểm</th>
                  <th scope="col">Sự kiện</th>
                  <th scope="col">Người</th>
                  <th scope="col">Kết quả</th>
                </tr>
              </thead>
              <tbody>
                {history.items.map((item) => (
                  <tr key={item.ref_id}>
                    <td className="tabular">{atTime(item.at)}</td>
                    <td>
                      {typeLabels[item.type]}
                      {item.score !== null && (
                        <span className="sub-text">
                          Độ khớp {item.score.toFixed(2)}
                        </span>
                      )}
                    </td>
                    <td>{who(item)}</td>
                    <td>
                      <ResultBadge item={item} />
                      {item.reason && (
                        <span className="sub-text">
                          {reasonText(item.reason)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            page={page}
            pageSize={pageSize}
            hasMore={history.has_more}
            setPage={setPage}
            setPageSize={setPageSize}
          />
        </>
      )}
    </section>
  );
}

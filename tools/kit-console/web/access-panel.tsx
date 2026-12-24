import { useEffect, useState } from "react";
import {
  reasonText,
  resultLabels,
  typeLabels,
  who,
  type AccessItem,
  type AccessType,
} from "./access-labels.js";
import { api, atTime, errorText, pollVisible } from "./api.js";
import { ExportHistory } from "./export-history.js";
import { Alert, Badge, Button, Card, Cell, Field, Input, PageHead, Pager, Row, Select, Skeleton, Sub, Table, cx } from "./ui.js";

export type History = { items: AccessItem[]; has_more: boolean };

// API nhận khoảng nửa mở theo ngày Việt Nam, kể cả khi trình duyệt ở múi giờ khác.
const dayStart = (value: string, days = 0) => {
  const d = new Date(`${value}T00:00:00+07:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
};

const cols = [
  ["Thời điểm", "w-[18%]"],
  ["Người", "w-[27%]"],
  ["Sự kiện", "w-[23%]"],
  ["Kết quả", "w-[32%]"],
] as const;

export function AccessPanel({
  deviceId,
  endSession,
}: {
  deviceId: string;
  endSession: () => void;
}) {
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

  const filters = new URLSearchParams();
  if (from) filters.set("from", dayStart(from));
  if (to) filters.set("to", dayStart(to, 1));
  if (type) filters.set("type", type);
  if (user) filters.set("user_id", user);
  const key = `kits/${deviceId}/access/history?limit=${pageSize}&offset=${page * pageSize}&${filters}`;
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

  const activeFilters = [from, to, type, user].filter(Boolean).length;
  const [showFilters, setShowFilters] = useState(false);

  return (
    <>
      <PageHead title="Lịch sử ra vào">
        <div className="flex gap-2.5 max-md:w-full max-md:*:flex-1">
          <Button className="md:hidden" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
            {activeFilters ? `Lọc (${activeFilters})` : "Lọc"}
          </Button>
          {filtered && (
            <Button
              onClick={() => {
                setFrom("");
                setTo("");
                setType("");
                setUser("");
                setPage(0);
              }}
            >
              Xóa bộ lọc
            </Button>
          )}
          <ExportHistory
            deviceId={deviceId}
            endSession={endSession}
            filters={filters}
            disabled={invalidRange}
            summary={{
              from,
              to,
              type: type ? typeLabels[type as AccessType] : "Tất cả",
              user: users.find((u) => u.user_id === user)?.display_name ?? "Tất cả",
            }}
          />
        </div>
      </PageHead>
      <Card className={cx("grid gap-4 md:grid-cols-2 xl:grid-cols-4", !showFilters && "max-md:hidden")}>
        <Field label="Từ ngày">
          {(id) => <Input id={id} type="date" value={from} onChange={(e) => change(setFrom)(e.target.value)} />}
        </Field>
        <Field label="Đến ngày">
          {(id) => <Input id={id} type="date" value={to} aria-invalid={invalidRange || undefined} onChange={(e) => change(setTo)(e.target.value)} />}
        </Field>
        <Field label="Loại sự kiện">
          {(id) => (
            <Select id={id} value={type} onChange={(e) => change(setType)(e.target.value)}>
              <option value="">Tất cả</option>
              {(Object.keys(typeLabels) as AccessType[]).map((t) => (
                <option key={t} value={t}>{typeLabels[t]}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Người">
          {(id) => (
            <Select id={id} disabled={userError} value={user} onChange={(e) => change(setUser)(e.target.value)}>
              <option value="">Tất cả</option>
              {users.map((u) => (
                <option key={u.user_id} value={u.user_id}>{u.display_name}</option>
              ))}
            </Select>
          )}
        </Field>
      </Card>
      {userError && (
        <Alert tone="error" action={<Button onClick={() => setRetry((n) => n + 1)}>Tải lại danh sách</Button>}>
          Không tải được danh sách người dùng.
        </Alert>
      )}
      {invalidRange ? (
        <Alert tone="error">Ngày kết thúc không được trước ngày bắt đầu.</Alert>
      ) : error ? (
        <Alert
          tone="error"
          title="Không tải được lịch sử ra vào"
          action={
            <Button
              onClick={() => {
                setData(undefined);
                setRetry((n) => n + 1);
              }}
            >
              Thử lại
            </Button>
          }
        >
          {error} Trang sẽ tự thử lại sau 5 giây.
        </Alert>
      ) : (
        <Card>
          {!history ? (
            <Skeleton label="Đang tải lịch sử ra vào" rows={pageSize} />
          ) : history.items.length === 0 ? (
            <p className="max-w-[60ch]">
              {filtered
                ? "Không có sự kiện nào khớp bộ lọc."
                : "Chưa có lượt ra vào nào. Đứng trước camera của kit hoặc mở cửa từ xa để tạo sự kiện đầu tiên."}
            </p>
          ) : (
            <>
              <Table label="Lịch sử ra vào" cols={cols}>
                {history.items.map((item) => {
                  const [result, tone] = resultLabels[item.result];
                  return (
                    <Row key={item.ref_id}>
                      <Cell at="sub" className="text-muted max-md:row-start-2">{atTime(item.at)}</Cell>
                      <Cell at="main" className="font-semibold max-md:row-start-1">{who(item)}</Cell>
                      <Cell at="sub" className="max-md:row-start-3">
                        {typeLabels[item.type]}
                        {item.score !== null && <Sub>Độ khớp {item.score.toFixed(2)}</Sub>}
                      </Cell>
                      <Cell at="end">
                        <Badge tone={item.type === "remote" && tone === "ok" ? "info" : tone}>{result}</Badge>
                        {item.reason && <Sub className="mt-1">{reasonText(item.reason)}</Sub>}
                      </Cell>
                    </Row>
                  );
                })}
              </Table>
              <Pager page={page} pageSize={pageSize} hasMore={history.has_more} setPage={setPage} setPageSize={setPageSize} />
            </>
          )}
        </Card>
      )}
    </>
  );
}

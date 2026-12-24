import { useEffect, useId, useState, type ReactNode } from "react";
import {
  reasonText,
  resultLabels,
  typeLabels,
  who,
  type AccessItem,
} from "./access-labels.js";
import { api, atTime, dayVN, errorText, pollVisible, timeVN } from "./api.js";
import { Alert, Badge, Button, Card, CardHead, PageHead, Segmented, Skeleton, Sub, cx } from "./ui.js";

type Range = "today" | "7d" | "30d";
type Point = {
  t: string;
  recognized: number;
  opened: number;
  unknown: number;
  ambiguous: number;
  remote: number;
};
type Stats = {
  range: Range;
  bucket: "hour" | "day";
  series: Point[];
  totals: Omit<Point, "t">;
  top_users: {
    user_id: string | null;
    display_name: string | null;
    count: number;
  }[];
};

const ranges: readonly (readonly [Range, string])[] = [
  ["today", "Hôm nay"],
  ["7d", "7 ngày"],
  ["30d", "30 ngày"],
];
// Thứ tự chồng cố định từ dưới lên; màu đã kiểm tra CVD (green–blue–orange).
const stack = [
  { key: "recognized", label: "Nhận diện đúng", cls: "bg-ok" },
  { key: "remote", label: "Mở từ xa", cls: "bg-info" },
  { key: "stranger", label: "Người lạ, không chắc chắn", cls: "bg-alert" },
] as const;
const value = (p: Point, key: (typeof stack)[number]["key"]) =>
  key === "stranger" ? p.unknown + p.ambiguous : p[key];

function tick(p: Point, bucket: Stats["bucket"]) {
  const d = new Date(p.t);
  return bucket === "hour"
    ? `${Number(timeVN(d).slice(0, 2))} giờ`
    : dayVN(d).slice(0, 5);
}

// Cột hẹp nên chỉ ghi vài mốc; điện thoại ghi thưa hơn.
function tickClass(index: number, count: number) {
  const [wide, narrow] = count > 24 ? [5, 10] : count > 7 ? [3, 6] : [1, 1];
  return index % wide ? "invisible" : index % narrow ? "max-md:invisible" : "";
}

function recentGroups(items: AccessItem[]) {
  const groups: { item: AccessItem; count: number }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (
      last &&
      item.type === "recognized" &&
      item.result === "opened" &&
      item.user_id &&
      last.item.user_id === item.user_id &&
      last.item.type === item.type &&
      last.item.result === item.result &&
      last.item.duration_ms === item.duration_ms &&
      Date.parse(last.item.at) - Date.parse(item.at) <= 30000 &&
      dayVN(new Date(last.item.at)) === dayVN(new Date(item.at))
    ) {
      last.count++;
    } else {
      if (groups.length === 5) break;
      groups.push({ item, count: 1 });
    }
  }
  return groups;
}

function RecentEvent({ item, count }: { item: AccessItem; count: number }) {
  const remote = item.type === "remote";
  const [result, tone] = resultLabels[item.result];
  const name = remote
    ? (item.actor ?? "Tài khoản đã xóa")
    : item.type === "recognized"
      ? who(item)
      : typeLabels[item.type];
  const duration = item.duration_ms
    ? (item.duration_ms / 1000).toLocaleString("vi-VN") + " s"
    : "";
  const [time, date] = atTime(item.at).split(" ");
  const today = dayVN(new Date(item.at)) === dayVN(new Date());
  const uncertain = item.result === "unconfirmed";
  let detail = "";
  if (item.result === "opened" && duration) detail = remote ? duration : "Mở " + duration;
  if (uncertain && duration) detail = "Yêu cầu " + duration;
  return (
    <li className="grid grid-cols-[4.25rem_minmax(0,1fr)_auto] items-center gap-x-3 border-t border-line py-2.5 first:border-0">
      <time className="text-muted" dateTime={item.at}>
        {time}
        {!today && <Sub>{date}</Sub>}
      </time>
      <div className="min-w-0 wrap-anywhere">
        <strong className="font-semibold">{name}</strong>
        {remote && <span className="text-muted"> (quản trị)</span>}
        {count > 1 && <span className="text-muted"> ×{count}</span>}
        <Sub>
          {remote ? "Mở từ xa" : "Khuôn mặt"}
          {detail && " · " + detail}
        </Sub>
        {item.reason && <Sub>{reasonText(item.reason)}</Sub>}
      </div>
      <Badge tone={tone}>{result}</Badge>
    </li>
  );
}

export function OverviewPanel({
  deviceId,
  online,
  endSession,
  onOpenHistory,
  children,
}: {
  deviceId: string;
  online: boolean;
  endSession: () => void;
  onOpenHistory?: () => void;
  children?: ReactNode;
}) {
  const chartHeading = useId();
  const [range, setRange] = useState<Range>("today");
  const [stats, setStats] = useState<{ key: string; value: Stats }>();
  const [recent, setRecent] = useState<AccessItem[]>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const key = `kits/${deviceId}/access/stats?range=${range}`;

  useEffect(
    () =>
      pollVisible(async (signal) => {
        try {
          const [value, history] = await Promise.all([
            api<Stats>(key, endSession, undefined, signal),
            api<{ items: AccessItem[] }>(
              `kits/${deviceId}/access/history?limit=20`,
              endSession,
              undefined,
              signal,
            ),
          ]);
          if (signal.aborted) return;
          setStats({ key, value });
          setRecent(history.items);
          setError("");
        } catch (failure) {
          if (!signal.aborted) setError(errorText(failure));
        }
        return 10000;
      }),
    [key, deviceId, endSession, retry],
  );

  const data = stats?.key === key ? stats.value : undefined;
  const max = Math.max(
    1,
    ...(data?.series.map((p) =>
      stack.reduce((n, s) => n + value(p, s.key), 0),
    ) ?? []),
  );
  const rangeLabel = ranges.find(([r]) => r === range)![1].toLowerCase();

  const metrics = data && [
    ["Nhận diện đúng", data.totals.recognized, ""],
    ["Tự mở cửa", data.totals.opened, "text-ok"],
    ["Người lạ, không chắc chắn", data.totals.unknown + data.totals.ambiguous, "text-alert"],
    ["Mở từ xa", data.totals.remote, ""],
  ] as const;
  const busiest = Math.max(1, ...(data?.top_users.map((u) => u.count) ?? []));

  return (
    <>
      <PageHead title="Tổng quan">
        <Segmented label="Khoảng thời gian" options={ranges} value={range} onChange={setRange} />
      </PageHead>
      {!online && (data || recent) && (
        <Alert tone="warn" title="Kit chưa có kết nối mới">
          Số liệu đã lưu có thể thiếu các sự kiện gần đây.
        </Alert>
      )}
      {children}
      {error && (
        <Alert
          tone="error"
          action={<Button onClick={() => { setError(""); setRetry((n) => n + 1); }}>Thử lại</Button>}
        >
          {error} Trang sẽ tự thử lại sau 10 giây.
        </Alert>
      )}
      {!data || !metrics ? (
        !error && <Card><Skeleton label="Đang tải số liệu ra vào" rows={8} /></Card>
      ) : (
        <>
          <Card>
            <dl className="mb-6 grid grid-cols-2 gap-4 border-b border-line pb-5 lg:grid-cols-4">
              {metrics.map(([label, count, color]) => (
                <div key={label} className="flex flex-col justify-between">
                  <dt className="text-sm text-muted">{label}</dt>
                  <dd className={cx("text-[1.75rem] leading-tight font-semibold", count > 0 && color)}>{count}</dd>
                </div>
              ))}
            </dl>
            <CardHead id={chartHeading} title={data.bucket === "hour" ? "Số lượt theo giờ" : "Số lượt theo ngày"}>
              <ul aria-hidden="true" className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
                {stack.map((s) => (
                  <li key={s.key} className="flex items-center gap-1.5">
                    <span className={cx("size-2.5 rounded-xs", s.cls)} />
                    {s.label}
                  </li>
                ))}
              </ul>
            </CardHead>
            {stack.every((s) => data.series.every((p) => !value(p, s.key))) ? (
              <p className="text-muted">
                Chưa có sự kiện ra vào nào {range === "today" ? "hôm nay" : `trong ${rangeLabel}`}.
              </p>
            ) : (
              <>
                <div role="img" aria-labelledby={chartHeading} aria-describedby={`${chartHeading}-desc`}>
                  <div className="text-xs text-muted" aria-hidden="true">Cao nhất {max} lượt</div>
                  <div className="mt-1 flex h-48 items-stretch gap-1 md:gap-2">
                    {data.series.map((p, i) => {
                      const total = stack.reduce((n, s) => n + value(p, s.key), 0);
                      const label = tick(p, data.bucket);
                      return (
                        <div
                          key={p.t}
                          className="flex min-w-0 flex-1 flex-col"
                          title={`${label}: ${stack.map((s) => `${s.label} ${value(p, s.key)}`).join(", ")}`}
                        >
                          <div className="flex flex-1 flex-col justify-end border-b border-edge">
                            <div className="flex flex-col-reverse gap-0.5" style={{ height: `${(total / max) * 100}%` }}>
                              {stack.map((s) =>
                                value(p, s.key) ? (
                                  <span
                                    key={s.key}
                                    className={cx("min-h-0.5 basis-0 rounded-xs", s.cls)}
                                    style={{ flexGrow: value(p, s.key) }}
                                  />
                                ) : null,
                              )}
                            </div>
                          </div>
                          <span
                            aria-hidden="true"
                            className={cx("chart-tick flex h-6 justify-center pt-1 text-xs whitespace-nowrap text-muted", tickClass(i, data.series.length))}
                          >
                            {label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <details className="mt-3">
                  <summary className="flex min-h-11 w-max items-center font-semibold text-ok">
                    Xem số liệu theo {data.bucket === "hour" ? "giờ" : "ngày"}
                  </summary>
                  <div tabIndex={0} role="region" aria-labelledby={chartHeading} className="max-h-80 overflow-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-white">
                        <tr>
                          {[data.bucket === "hour" ? "Giờ" : "Ngày", ...stack.map((s) => s.label)].map((h) => (
                            <th key={h} scope="col" className="border-b border-line py-2 pr-3 align-bottom text-xs font-medium text-muted">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {data.series.map((p) => (
                          <tr key={p.t}>
                            <th scope="row" className="border-b border-line py-1.5 pr-3 font-normal text-muted">{tick(p, data.bucket)}</th>
                            {stack.map((s) => (
                              <td key={s.key} className="border-b border-line py-1.5 pr-3">{value(p, s.key)}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            )}
            <p id={`${chartHeading}-desc`} className="sr-only">
              Tổng {data.totals.recognized} lượt nhận diện đúng,{" "}
              {data.totals.unknown + data.totals.ambiguous} lượt người lạ hoặc không chắc chắn,{" "}
              {data.totals.remote} lượt mở từ xa. Mở bảng số liệu dưới biểu đồ để xem từng mốc thời gian.
            </p>
          </Card>
          <div className="grid items-start gap-3.5 lg:gap-5 xl:grid-cols-[2fr_1fr]">
            <Card>
              <CardHead title="Sự kiện gần nhất">
                {onOpenHistory && (
                  <button type="button" onClick={onOpenHistory} className="min-h-11 font-semibold text-ok hover:underline">
                    Xem tất cả lịch sử
                  </button>
                )}
              </CardHead>
              {!recent?.length ? (
                <p className="text-muted">Chưa có sự kiện ra vào nào.</p>
              ) : (
                <ul aria-label="Sự kiện gần nhất">
                  {recentGroups(recent).map(({ item, count }) => (
                    <RecentEvent key={item.ref_id} item={item} count={count} />
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHead title="Ra vào nhiều nhất" />
              {data.top_users.length === 0 ? (
                <p className="text-muted">Chưa có lượt nhận diện đúng {rangeLabel}.</p>
              ) : (
                <ol className="flex flex-col gap-4">
                  {data.top_users.map((u) => (
                    <li key={u.user_id ?? "deleted"} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5">
                      <span className="wrap-anywhere">{u.display_name ?? "Người đã xóa"}</span>
                      <span className="text-muted">{u.count} lượt</span>
                      <span aria-hidden="true" className="col-span-2 h-1.5 rounded-full bg-hover">
                        <span className="block h-1.5 rounded-full bg-ok" style={{ width: `${(u.count / busiest) * 100}%` }} />
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Card>
          </div>
        </>
      )}
    </>
  );
}

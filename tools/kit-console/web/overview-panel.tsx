import { useEffect, useId, useState } from "react";
import { api, atTime, dayVN, timeVN, errorText, pollVisible } from "./api.js";
import { AlertCircleIcon, FaceIcon, MonitorIcon } from "./icons.js";
import {
  type AccessItem,
  resultLabels,
  reasonText,
  typeLabels,
  who,
} from "./access-panel.js";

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

const ranges: [Range, string][] = [
  ["today", "Hôm nay"],
  ["7d", "7 ngày"],
  ["30d", "30 ngày"],
];
// Thứ tự chồng cố định từ dưới lên; màu đã kiểm tra CVD (green–blue–orange).
const stack = [
  { key: "recognized", label: "Nhận diện đúng", cls: "seg-recognized" },
  { key: "remote", label: "Mở từ xa", cls: "seg-remote" },
  { key: "stranger", label: "Người lạ, không chắc chắn", cls: "seg-stranger" },
] as const;
const value = (p: Point, key: (typeof stack)[number]["key"]) =>
  key === "stranger" ? p.unknown + p.ambiguous : p[key];

function tick(p: Point, bucket: Stats["bucket"]) {
  const d = new Date(p.t);
  return bucket === "hour"
    ? `${Number(timeVN(d).slice(0, 2))} giờ`
    : dayVN(d).slice(0, 5);
}

// Hai đầu trục luôn hiện. CSS bật thêm mốc khi đủ chỗ.
function tickDensity(index: number, count: number) {
  if (index === Math.floor(count / 2)) return "middle";
  if (
    count > 7 &&
    (index === Math.floor(count / 4) || index === Math.floor((3 * count) / 4))
  )
    return "quarter";
  return "other";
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
  const warning = ["unconfirmed", "failed", "denied", "rejected"].includes(
    item.result,
  );
  const Icon = warning ? AlertCircleIcon : remote ? MonitorIcon : FaceIcon;
  const tone = warning ? "warning" : remote ? "remote" : item.result;
  const [result] = resultLabels[item.result];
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
  let detail = result;
  if (item.result === "opened" && duration)
    detail = remote ? duration : "Mở " + duration;
  if (uncertain) detail = duration ? "Yêu cầu " + duration : "";
  return (
    <li className={`recent-${tone}`}>
      <span className="recent-icon">
        <Icon width={19} height={19} />
      </span>
      <div>
        <strong>{uncertain ? result : name}</strong>
        {remote && !uncertain && (
          <span className="recent-role"> (quản trị)</span>
        )}
        {count > 1 && <span className="recent-count">×{count}</span>}
        <span className="sub-text">
          {remote ? "Mở từ xa" : "Khuôn mặt"}
          {detail && " · " + detail}
          {uncertain && " · " + name}
        </span>
        {item.reason && (
          <span className="sub-text">{reasonText(item.reason)}</span>
        )}
      </div>
      <time className="tabular" dateTime={item.at}>
        {time}
        {!today && <span className="sub-text">{date}</span>}
      </time>
    </li>
  );
}

export function OverviewPanel({
  deviceId,
  online,
  endSession,
}: {
  deviceId: string;
  online: boolean;
  endSession: () => void;
}) {
  const heading = useId();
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

  return (
    <section className="overview" aria-labelledby={heading}>
      <div className="section-head">
        <h3 id={heading} className="section-title">
          Tổng quan ra vào
        </h3>
        <div className="segmented" role="group" aria-label="Khoảng thời gian">
          {ranges.map(([r, label]) => (
            <button
              key={r}
              type="button"
              className="segmented-btn"
              aria-pressed={range === r}
              onClick={() => setRange(r)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {!online && (data || recent) && (
        <p role="status" className="alert alert-warn">
          Chưa có kết nối mới với kit. Số liệu đã lưu có thể thiếu các sự kiện gần đây.
        </p>
      )}
      {error && (
        <div role="alert" className="alert alert-error access-error">
          <span className="alert-content">
            <AlertCircleIcon />
            <span>{error} Trang sẽ tự thử lại sau 10 giây.</span>
          </span>
          <button type="button" className="btn btn-secondary btn-sm"
            onClick={() => { setError(""); setRetry(n => n + 1); }}>
            Thử lại
          </button>
        </div>
      )}
      {!data ? (
        !error && (
          <div
            className="skeleton-stack"
            role="status"
            aria-busy="true"
            aria-label="Đang tải số liệu ra vào"
          >
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        )
      ) : (
        <>
          <dl className="metric-grid">
            <div className="metric-cell">
              <dt>Nhận diện đúng</dt>
              <dd className="tabular">{data.totals.recognized}</dd>
            </div>
            <div className="metric-cell">
              <dt>Tự mở cửa</dt>
              <dd className="tabular metric-ok">{data.totals.opened}</dd>
            </div>
            <div className="metric-cell">
              <dt>Người lạ, không chắc chắn</dt>
              <dd
                className={`tabular${data.totals.unknown + data.totals.ambiguous ? " metric-warn" : ""}`}
              >
                {data.totals.unknown + data.totals.ambiguous}
              </dd>
            </div>
            <div className="metric-cell">
              <dt>Mở từ xa</dt>
              <dd className="tabular">{data.totals.remote}</dd>
            </div>
          </dl>

          <div className="overview-chart">
            <h4 id={chartHeading} className="subhead">
              Tần suất ra vào {rangeLabel}
              <span className="sub-text">
                {data.bucket === "hour"
                  ? "Số lượt theo giờ"
                  : "Số lượt theo ngày"}
              </span>
            </h4>
            {stack.every((s) => data.series.every((p) => !value(p, s.key))) ? (
              <p className="hint">
                Chưa có sự kiện ra vào nào{" "}
                {range === "today" ? "hôm nay" : `trong ${rangeLabel}`}.
              </p>
            ) : (
              <>
                <ul className="chart-legend" aria-hidden="true">
                  {stack.map((s) => (
                    <li key={s.key}>
                      <span className={`legend-swatch ${s.cls}`} />
                      {s.label}
                    </li>
                  ))}
                </ul>
                <div
                  className="chart"
                  role="img"
                  aria-labelledby={chartHeading}
                  aria-describedby={`${chartHeading}-desc`}
                >
                  <span className="chart-max tabular" aria-hidden="true">
                    {max}
                  </span>
                  <div className="chart-plot" data-range={range}>
                    {data.series.map((p, i) => {
                      const total = stack.reduce(
                        (n, s) => n + value(p, s.key),
                        0,
                      );
                      const label = tick(p, data.bucket);
                      const title = `${label}: ${stack
                        .map((s) => `${s.label} ${value(p, s.key)}`)
                        .join(", ")}`;
                      return (
                        <div key={p.t} className="chart-col" title={title}>
                          <div
                            className="chart-bar"
                            style={{ height: `${(total / max) * 100}%` }}
                          >
                            {stack.map((s) =>
                              value(p, s.key) ? (
                                <span
                                  key={s.key}
                                  className={`chart-seg ${s.cls}`}
                                  style={{ flexGrow: value(p, s.key) }}
                                />
                              ) : null,
                            )}
                          </div>
                          <span
                            className="chart-tick"
                            aria-hidden="true"
                            data-density={tickDensity(i, data.series.length)}
                          >
                            {label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <details className="chart-data">
                  <summary>
                    Xem số liệu theo {data.bucket === "hour" ? "giờ" : "ngày"}
                  </summary>
                  <div
                    className="table-wrap table-wrap-scroll"
                    tabIndex={0}
                    role="region"
                    aria-labelledby={chartHeading}
                  >
                    <table className="tabular">
                      <thead>
                        <tr>
                          <th scope="col">
                            {data.bucket === "hour" ? "Giờ" : "Ngày"}
                          </th>
                          {stack.map((s) => (
                            <th scope="col" key={s.key}>
                              {s.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {data.series.map((p) => (
                          <tr key={p.t}>
                            <th scope="row">{tick(p, data.bucket)}</th>
                            {stack.map((s) => (
                              <td key={s.key}>{value(p, s.key)}</td>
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
              {data.totals.unknown + data.totals.ambiguous} lượt người lạ hoặc
              không chắc chắn, {data.totals.remote} lượt mở từ xa. Mở bảng số
              liệu dưới biểu đồ để xem từng mốc thời gian.
            </p>
          </div>

          <div className="overview-split">
            <div>
              <h4 className="subhead">Sự kiện gần nhất</h4>
              {!recent?.length ? (
                <p className="hint">Chưa có sự kiện ra vào nào.</p>
              ) : (
                <ul className="recent-list" aria-label="Sự kiện gần nhất">
                  {recentGroups(recent).map(({ item, count }) => (
                    <RecentEvent key={item.ref_id} item={item} count={count} />
                  ))}
                </ul>
              )}
            </div>
            <div className="overview-side">
              <h4 className="subhead">Ra vào nhiều nhất</h4>
              {data.top_users.length === 0 ? (
                <p className="hint">
                  Chưa có lượt nhận diện đúng {rangeLabel}.
                </p>
              ) : (
                <ol className="rank-list">
                  {data.top_users.map((u) => (
                    <li key={u.user_id ?? "deleted"}>
                      <span>{u.display_name ?? "Người đã xóa"}</span>
                      <span className="tabular">{u.count} lượt</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

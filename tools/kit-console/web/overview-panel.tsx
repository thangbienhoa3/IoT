import { useEffect, useId, useState } from "react";
import { api, atTime, errorText, pollVisible } from "./api.js";
import {
  type AccessItem,
  ResultBadge,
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
  top_users: { user_id: string | null; display_name: string | null; count: number }[];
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
    ? `${d.getHours()} giờ`
    : d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });
}

export function OverviewPanel({
  deviceId,
  endSession,
}: {
  deviceId: string;
  endSession: () => void;
}) {
  const heading = useId();
  const chartHeading = useId();
  const [range, setRange] = useState<Range>("today");
  const [stats, setStats] = useState<{ key: string; value: Stats }>();
  const [recent, setRecent] = useState<AccessItem[]>();
  const [error, setError] = useState("");
  const key = `kits/${deviceId}/access/stats?range=${range}`;

  useEffect(
    () =>
      pollVisible(async (signal) => {
        try {
          const [value, history] = await Promise.all([
            api<Stats>(key, endSession, undefined, signal),
            api<{ items: AccessItem[] }>(
              `kits/${deviceId}/access/history?limit=5`,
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
    [key, deviceId, endSession],
  );

  const data = stats?.key === key ? stats.value : undefined;
  const max = Math.max(
    1,
    ...(data?.series.map((p) => stack.reduce((n, s) => n + value(p, s.key), 0)) ?? []),
  );
  // Nhãn trục thưa để không chồng chữ ở 375 px: 24 giờ → mỗi 6 giờ, 30 ngày → mỗi 7 ngày.
  const every = !data || data.series.length <= 7 ? 1 : data.bucket === "hour" ? 6 : 7;
  const rangeLabel = ranges.find(([r]) => r === range)![1].toLowerCase();

  return (
    <section aria-labelledby={heading}>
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

      {error && (
        <p role="alert" className="hint">
          {error}
        </p>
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

          <div className="overview-split">
            <div className="overview-chart">
              <h4 id={chartHeading} className="subhead">
                Tần suất ra vào {rangeLabel}
                <span className="sub-text">
                  {data.bucket === "hour" ? "Số lượt theo giờ" : "Số lượt theo ngày"}
                </span>
              </h4>
              {stack.every((s) => data.series.every((p) => !value(p, s.key))) ? (
                <p className="hint">
                  Chưa có sự kiện ra vào nào {range === "today" ? "hôm nay" : `trong ${rangeLabel}`}.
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
              <div className="chart" role="img" aria-labelledby={chartHeading}
                aria-describedby={`${chartHeading}-desc`}>
                <span className="chart-max tabular" aria-hidden="true">{max}</span>
                <div className="chart-plot">
                  {data.series.map((p, i) => {
                    const total = stack.reduce((n, s) => n + value(p, s.key), 0);
                    const title = `${tick(p, data.bucket)}: ${stack
                      .map((s) => `${s.label} ${value(p, s.key)}`)
                      .join(", ")}`;
                    return (
                      <div key={p.t} className="chart-col" title={title}>
                        <div className="chart-bar" style={{ height: `${(total / max) * 100}%` }}>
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
                        <span className="chart-tick" aria-hidden="true">
                          {i % every === 0 ? tick(p, data.bucket) : ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
                </>
              )}
              <p id={`${chartHeading}-desc`} className="sr-only">
                Tổng {data.totals.recognized} lượt nhận diện đúng,{" "}
                {data.totals.unknown + data.totals.ambiguous} lượt người lạ hoặc không chắc chắn,{" "}
                {data.totals.remote} lượt mở từ xa. Xem bảng chi tiết ở tab Lịch sử ra vào.
              </p>
            </div>

            <div className="overview-side">
              <h4 className="subhead">Ra vào nhiều nhất</h4>
              {data.top_users.length === 0 ? (
                <p className="hint">Chưa có lượt nhận diện đúng {rangeLabel}.</p>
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

          <h4 className="subhead">Sự kiện gần nhất</h4>
          {!recent?.length ? (
            <p className="hint">Chưa có sự kiện ra vào nào.</p>
          ) : (
            <ul className="recent-list">
              {recent.map((item) => (
                <li key={item.ref_id}>
                  <span className="tabular recent-time">{atTime(item.at)}</span>
                  <span className="recent-what">
                    {typeLabels[item.type]} · {who(item)}
                    {item.reason && <span className="sub-text">{reasonText(item.reason)}</span>}
                  </span>
                  <ResultBadge item={item} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

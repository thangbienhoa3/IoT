import { identifier } from "./protocol.ts";
import type { Store } from "./store.ts";

// Lịch sử và thống kê ra vào: chỉ đọc face_events, access_events, door_commands.
// Ngày/giờ nhóm theo giờ Việt Nam (+07:00, không có giờ mùa hè).
const vnOffset = 7 * 3600_000;
const day = 24 * 3600_000;
const types = ["recognized", "unknown", "ambiguous", "remote"] as const;
type AccessType = (typeof types)[number];

const utc = (v: string) => Date.parse(v.replace(" ", "T") + "Z");
const iso = (v: string | null) => (v === null ? null : new Date(utc(v)).toISOString());

function outcome(row: {
  type: string;
  access_result: string | null;
  door_status: string | null;
}) {
  if (row.type === "unknown" || row.type === "ambiguous") return "rejected";
  if (row.door_status !== null)
    return ["completed", "triggered"].includes(row.door_status)
      ? "opened"
      : ["pending", "sent"].includes(row.door_status)
        ? "pending"
        : // Hết hạn chờ kết quả: kit có thể đã mở cửa, không được báo là lỗi.
          row.door_status === "unconfirmed"
          ? "unconfirmed"
          : "failed";
  if (row.access_result === "denied") return "denied";
  return "recorded";
}

function instant(v: unknown) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v))
    throw new Error("INVALID_REQUEST");
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error("INVALID_REQUEST");
  return new Date(t);
}

function int(v: unknown, fallback: number, min: number, max: number) {
  if (v === undefined) return fallback;
  if (typeof v !== "string" || !/^\d{1,6}$/.test(v)) throw new Error("INVALID_REQUEST");
  const n = Number(v);
  if (n < min || n > max) throw new Error("INVALID_REQUEST");
  return n;
}

export class AccessService {
  constructor(
    private store: Store,
    private now: () => number,
  ) {}

  private async guard(account: string, device: string) {
    identifier(device);
    await this.store.requireOwner(account, device);
    if (this.store.schemaVersion < 10) throw new Error("DOOR_AUTO_SCHEMA_REQUIRED");
  }

  async history(account: string, device: string, q: Record<string, unknown>) {
    await this.guard(account, device);
    const from = instant(q.from);
    const to = instant(q.to);
    const type = q.type as AccessType | undefined;
    if (type !== undefined && !types.includes(type)) throw new Error("INVALID_REQUEST");
    const user = q.user_id;
    if (user !== undefined && (typeof user !== "string" || !/^[0-9a-f-]{36}$/i.test(user)))
      throw new Error("INVALID_REQUEST");
    const limit = int(q.limit, 50, 1, 200);
    const offset = int(q.offset, 0, 0, 100000);

    const parts: string[] = [];
    const args: unknown[] = [];
    const range = (col: string) => {
      let sql = "";
      if (from) (sql += ` AND ${col}>=?`), args.push(from);
      if (to) (sql += ` AND ${col}<?`), args.push(to);
      return sql;
    };
    if (type !== "remote") {
      args.push(device);
      let where = "fe.device_id=?" + range("fe.received_at");
      if (type) (where += " AND fe.event_type=?"), args.push(`face.${type}`);
      if (user) (where += " AND fe.user_id=?"), args.push(user);
      parts.push(`SELECT fe.received_at AS at, SUBSTRING(fe.event_type,6) AS type,
          fe.user_id, u.display_name, NULL AS actor, ae.result AS access_result,
          ae.deny_reason, dc.status AS door_status, dc.error_code AS door_error, dc.duration_ms,
          fe.score, fe.margin, fe.event_id AS ref_id
        FROM face_events fe
        LEFT JOIN users u ON u.id=fe.user_id
        LEFT JOIN access_events ae ON ae.device_id=fe.device_id AND ae.face_event_id=fe.event_id
        LEFT JOIN door_commands dc ON dc.id=ae.door_command_id
        WHERE ${where}`);
    }
    if ((type === undefined || type === "remote") && !user) {
      args.push(device);
      const where = "dc.device_id=? AND dc.trigger_source='manual' AND dc.action='unlock'" + range("dc.issued_at");
      parts.push(`SELECT dc.issued_at AS at, 'remote' AS type, NULL AS user_id,
          NULL AS display_name, a.username AS actor, NULL AS access_result,
          NULL AS deny_reason, dc.status AS door_status, dc.error_code AS door_error, dc.duration_ms,
          NULL AS score, NULL AS margin, dc.id AS ref_id
        FROM door_commands dc LEFT JOIN admin_accounts a ON a.id=dc.account_id
        WHERE ${where}`);
    }
    if (!parts.length) return { items: [], has_more: false };
    // LIMIT n+1 để biết còn trang sau mà không cần COUNT(*).
    const rows = await this.store.query<{
      at: string;
      type: string;
      user_id: string | null;
      display_name: string | null;
      actor: string | null;
      access_result: string | null;
      deny_reason: string | null;
      door_status: string | null;
      duration_ms: number | null;
      door_error: string | null;
      score: number | null;
      margin: number | null;
      ref_id: string;
    }>(
      `SELECT * FROM (${parts.join(" UNION ALL ")}) h ORDER BY at DESC, ref_id LIMIT ? OFFSET ?`,
      [...args, limit + 1, offset],
    );
    return {
      items: rows.slice(0, limit).map((r) => ({
        at: iso(r.at)!,
        type: r.type as AccessType,
        user_id: r.user_id,
        display_name: r.display_name,
        actor: r.actor,
        result: outcome(r),
        duration_ms: r.duration_ms,
        reason: r.deny_reason ?? r.door_error,
        score: r.score === null ? null : Number(r.score),
        margin: r.margin === null ? null : Number(r.margin),
        ref_id: r.ref_id,
      })),
      has_more: rows.length > limit,
    };
  }

  async stats(account: string, device: string, rangeParam: unknown) {
    await this.guard(account, device);
    const range = rangeParam ?? "today";
    if (range !== "today" && range !== "7d" && range !== "30d")
      throw new Error("INVALID_REQUEST");
    const hourly = range === "today";
    const count = hourly ? 24 : range === "7d" ? 7 : 30;
    const step = hourly ? 3600_000 : day;
    const todayStart = Math.floor((this.now() + vnOffset) / day) * day - vnOffset;
    const start = hourly ? todayStart : todayStart - (count - 1) * day;
    const end = start + count * step;
    const key = (t: number) =>
      new Date(t + vnOffset).toISOString().slice(0, hourly ? 13 : 10).replace("T", " ");
    const fmt = hourly ? "%Y-%m-%d %H" : "%Y-%m-%d";
    const bucket = (col: string) =>
      `DATE_FORMAT(CONVERT_TZ(${col},'+00:00','+07:00'),'${fmt}')`;

    const series = Array.from({ length: count }, (_, i) => ({
      t: new Date(start + i * step).toISOString(),
      recognized: 0,
      opened: 0,
      unknown: 0,
      ambiguous: 0,
      remote: 0,
    }));
    const index = new Map(series.map((s, i) => [key(start + i * step), i]));
    const window = [device, new Date(start), new Date(end)];

    const face = await this.store.query<{ b: string; type: string; n: number; opened: number }>(
      `SELECT ${bucket("fe.received_at")} AS b, SUBSTRING(fe.event_type,6) AS type,
         COUNT(*) AS n, SUM(dc.status IN ('triggered','completed')) AS opened
       FROM face_events fe
       LEFT JOIN access_events ae ON ae.device_id=fe.device_id AND ae.face_event_id=fe.event_id
       LEFT JOIN door_commands dc ON dc.id=ae.door_command_id
       WHERE fe.device_id=? AND fe.received_at>=? AND fe.received_at<?
       GROUP BY b, fe.event_type`,
      window,
    );
    for (const r of face) {
      const s = series[index.get(r.b) ?? -1];
      if (!s) continue;
      s[r.type as "recognized" | "unknown" | "ambiguous"] += Number(r.n);
      s.opened += Number(r.opened ?? 0);
    }
    const remote = await this.store.query<{ b: string; n: number }>(
      `SELECT ${bucket("issued_at")} AS b, COUNT(*) AS n FROM door_commands
       WHERE device_id=? AND issued_at>=? AND issued_at<? AND trigger_source='manual' AND action='unlock'
         AND status IN ('triggered','completed') GROUP BY b`,
      window,
    );
    for (const r of remote) {
      const s = series[index.get(r.b) ?? -1];
      if (s) s.remote += Number(r.n);
    }
    const top = await this.store.query<{ user_id: string | null; display_name: string | null; n: number }>(
      `SELECT fe.user_id, u.display_name, COUNT(*) AS n FROM face_events fe
       LEFT JOIN users u ON u.id=fe.user_id
       WHERE fe.device_id=? AND fe.received_at>=? AND fe.received_at<? AND fe.event_type='face.recognized'
       GROUP BY fe.user_id, u.display_name ORDER BY n DESC, u.display_name LIMIT 5`,
      window,
    );
    const totals = { recognized: 0, opened: 0, unknown: 0, ambiguous: 0, remote: 0 };
    for (const s of series)
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += s[k];
    return {
      range,
      bucket: hourly ? "hour" : "day",
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      series,
      totals,
      top_users: top.map((r) => ({
        user_id: r.user_id,
        display_name: r.display_name,
        count: Number(r.n),
      })),
    };
  }
}

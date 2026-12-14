import { useEffect, useId, useState } from "react";
import { api, errorText, pollVisible } from "./api.js";
import { AlertCircleIcon } from "./icons.js";

type Settings = { auto_unlock_enabled: boolean; auto_unlock_duration_ms: number };
type Permission = {
  user_id: string;
  display_name: string;
  user_status: "active" | "disabled";
  permission: "none" | "active" | "revoked" | "expired";
  valid_from: string | null;
  valid_until: string | null;
};
const permissionLabels: Record<Permission["permission"], [string, string]> = {
  none: ["Chưa cấp", "neutral"],
  active: ["Được mở cửa", "completed"],
  revoked: ["Đã thu hồi", "failed"],
  expired: ["Ngoài khung giờ", "warn"],
};
// <input type="datetime-local"> dùng giờ máy người xem; API nhận ISO UTC.
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string, original: string | null) =>
  v === toLocalInput(original) ? original : v ? new Date(v).toISOString() : null;

export function AutoUnlockPanel({
  deviceId,
  csrf,
  endSession,
}: {
  deviceId: string;
  csrf: string;
  endSession: () => void;
}) {
  const heading = useId();
  const toggleId = useId();
  const durationId = useId();
  const [settings, setSettings] = useState<Settings>();
  const [changes, setChanges] = useState<Partial<Settings>>({});
  const [people, setPeople] = useState<Permission[]>();
  const [editing, setEditing] = useState<Permission>();
  const [window, setWindow] = useState({ from: "", until: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [loadError, setLoadError] = useState("");
  const settingsPath = `kits/${deviceId}/door/settings`;
  useEffect(() => {
    if (busy) return;
    return pollVisible(async (signal) => {
      try {
        const [s, p] = await Promise.all([
          api<Settings>(settingsPath, endSession, undefined, signal),
          api<{ permissions: Permission[] }>(`kits/${deviceId}/permissions`, endSession, undefined, signal),
        ]);
        if (signal.aborted) return;
        setSettings(s);
        setPeople(p.permissions);
        setLoadError("");
      } catch (failure) {
        if (!signal.aborted) setLoadError(errorText(failure));
      }
    }, 5000);
  }, [deviceId, settingsPath, endSession, busy]);

  async function put(path: string, body: unknown, ok: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await api<Settings | Permission>(path, endSession, { body, csrf, method: "PUT" });
      if ("auto_unlock_enabled" in saved) {
        setSettings(saved);
        setChanges({});
      } else {
        setEditing(undefined);
      }
      setNotice(ok);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const draft = settings && { ...settings, ...changes };
  const dirty = Object.keys(changes).length > 0;
  function change<K extends keyof Settings>(key: K, value: Settings[K]) {
    const next = { ...changes, [key]: value };
    if (value === settings?.[key]) delete next[key];
    setChanges(next);
  }

  return (
    <section className="door-panel" aria-labelledby={heading}>
      <div className="section-head">
        <h3 id={heading} className="section-title">
          Tự mở cửa bằng khuôn mặt
        </h3>
        {settings && (
          <span className={`badge badge-${settings.auto_unlock_enabled ? "completed" : "neutral"}`}>
            {settings.auto_unlock_enabled ? "Đang bật" : "Đang tắt"}
          </span>
        )}
      </div>
      <p className="hint">
        Khi bật, kit nhận diện đúng người đã được cấp quyền sẽ mở cửa qua máy chủ. Nhận
        diện khuôn mặt chưa chống được ảnh hoặc video giả; mất mạng thì cửa không tự mở.
      </p>
      {(error || loadError) && (
        <div role="alert" className="alert alert-error">
          <span className="alert-content">
            <AlertCircleIcon />
            <span>{error || loadError}</span>
          </span>
        </div>
      )}
      {notice && <p role="status" className="hint">{notice}</p>}
      {!draft || !people ? (
        !error && !loadError && (
          <div className="skeleton-stack" role="status" aria-busy="true" aria-label="Đang tải cấu hình">
            <div className="skeleton" />
          </div>
        )
      ) : (
        <>
          <form
            className="auto-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) void put(settingsPath, changes, "Đã lưu cấu hình tự mở cửa.");
            }}
          >
            <label className="event-filter" htmlFor={toggleId}>
              <input
                id={toggleId}
                type="checkbox"
                checked={draft.auto_unlock_enabled}
                disabled={busy}
                onChange={(e) => change("auto_unlock_enabled", e.target.checked)}
              />
              Bật tự mở cửa
            </label>
            <div className="field">
              <label className="field-label" htmlFor={durationId}>
                Giữ mở ({(draft.auto_unlock_duration_ms / 1000).toLocaleString("vi-VN")} giây)
              </label>
              <input
                id={durationId}
                type="range"
                min={500}
                max={5000}
                step={500}
                value={draft.auto_unlock_duration_ms}
                disabled={busy}
                onChange={(e) => change("auto_unlock_duration_ms", e.target.valueAsNumber)}
              />
            </div>
            <button className="btn btn-primary btn-sm" disabled={!dirty || busy}>
              Lưu cấu hình
            </button>
          </form>

          <h4 className="subhead">Người được mở cửa</h4>
          {people.length === 0 ? (
            <p className="hint">Kit chưa có người dùng. Thêm người và đăng ký khuôn mặt ở tab Khuôn mặt.</p>
          ) : (
            <ul className="perm-list" aria-label="Quyền mở cửa theo người dùng">
                  {people.map((p) => {
                    const [label, tone] = permissionLabels[p.permission];
                    return (
                      <li key={p.user_id}>
                        <div className="perm-who">
                          <strong>{p.display_name}</strong>
                          <span className={`badge badge-${tone}`}>{label}</span>
                          {p.user_status !== "active" && <span className="sub-text">Người dùng đang bị khóa</span>}
                          {(p.valid_from || p.valid_until) && (
                            <span className="sub-text">
                              {p.valid_from ? `Từ ${new Date(p.valid_from).toLocaleString("vi-VN")}` : ""}
                              {p.valid_from && p.valid_until ? " · " : ""}
                              {p.valid_until ? `Đến ${new Date(p.valid_until).toLocaleString("vi-VN")}` : ""}
                            </span>
                          )}
                        </div>
                        <div className="perm-actions">
                          {editing?.user_id === p.user_id ? (
                            <form
                              className="window-form"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void put(
                                  `kits/${deviceId}/permissions/${p.user_id}`,
                                  {
                                    status: "active",
                                    valid_from: fromLocalInput(window.from, editing.valid_from),
                                    valid_until: fromLocalInput(window.until, editing.valid_until),
                                  },
                                  `Đã cấp quyền cho ${p.display_name}.`,
                                );
                              }}
                            >
                              <label className="field-label">
                                Từ
                                <input
                                  type="datetime-local"
                                  value={window.from}
                                  onChange={(e) => setWindow({ ...window, from: e.target.value })}
                                />
                              </label>
                              <label className="field-label">
                                Đến
                                <input
                                  type="datetime-local"
                                  value={window.until}
                                  onChange={(e) => setWindow({ ...window, until: e.target.value })}
                                />
                              </label>
                              <span className="sub-text">Để trống nghĩa là không giới hạn.</span>
                              <div className="row-actions">
                                <button className="btn btn-primary btn-sm" disabled={busy}>
                                  Cấp quyền
                                </button>
                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(undefined)}>
                                  Hủy
                                </button>
                              </div>
                            </form>
                          ) : (
                            <div className="row-actions">
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setEditing(p);
                                  setWindow({ from: toLocalInput(p.valid_from), until: toLocalInput(p.valid_until) });
                                }}
                              >
                                {p.permission === "none" || p.permission === "revoked" ? "Cấp quyền" : "Đổi khung giờ"}
                              </button>
                              {(p.permission === "active" || p.permission === "expired") && (
                                <button
                                  type="button"
                                  className="btn btn-danger-ghost btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    void put(
                                      `kits/${deviceId}/permissions/${p.user_id}`,
                                      { status: "revoked" },
                                      `Đã thu hồi quyền của ${p.display_name}.`,
                                    )
                                  }
                                >
                                  Thu hồi
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

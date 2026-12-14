import { useEffect, useId, useState } from "react";
import { api, errorText, pollVisible } from "./api.js";
import { AlertCircleIcon } from "./icons.js";

type Settings = {
  auto_unlock_enabled: boolean;
  auto_unlock_duration_ms: number;
};
type Permission = {
  user_id: string;
  display_name: string;
  user_status: "active" | "disabled";
  permission: "none" | "active" | "revoked" | "expired";
};
export function AutoUnlockPanel({
  deviceId,
  outputDisabled,
  csrf,
  endSession,
}: {
  deviceId: string;
  outputDisabled: boolean;
  csrf: string;
  endSession: () => void;
}) {
  const heading = useId();
  const toggleId = useId();
  const durationId = useId();
  const [settings, setSettings] = useState<Settings>();
  const [changes, setChanges] = useState<Partial<Settings>>({});
  const [people, setPeople] = useState<Permission[]>();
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
          api<{ permissions: Permission[] }>(
            `kits/${deviceId}/permissions`,
            endSession,
            undefined,
            signal,
          ),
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

  async function put(path: string, body: unknown) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await api<Settings | Permission>(path, endSession, {
        body,
        csrf,
        method: "PUT",
      });
      if ("auto_unlock_enabled" in saved) {
        setSettings(saved);
        setChanges({});
        setNotice("Đã lưu cấu hình tự mở cửa.");
      } else {
        setPeople((list) =>
          list?.map((p) => (p.user_id === saved.user_id ? saved : p)),
        );
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const draft = settings && { ...settings, ...changes };
  const blocked = outputDisabled && changes.auto_unlock_enabled === true;
  const dirty = Object.keys(changes).length > 0;
  function change<K extends keyof Settings>(key: K, value: Settings[K]) {
    setNotice("");
    const next = { ...changes, [key]: value };
    if (value === settings?.[key]) delete next[key];
    setChanges(next);
  }

  return (
    <section className="door-panel" aria-labelledby={heading}>
      <h3 id={heading} className="section-title">
        Tự mở cửa bằng khuôn mặt
      </h3>
      <p className="hint">
        Kit cần kết nối máy chủ để tự mở cửa cho người có quyền. Nhận diện khuôn
        mặt có thể bị đánh lừa bằng ảnh hoặc video.
      </p>
      {(error || loadError) && (
        <div role="alert" className="alert alert-error">
          <span className="alert-content">
            <AlertCircleIcon />
            <span>{error || loadError}</span>
          </span>
        </div>
      )}
      {!draft || !people ? (
        !error &&
        !loadError && (
          <div
            className="skeleton-stack"
            role="status"
            aria-busy="true"
            aria-label="Đang tải cấu hình"
          >
            <div className="skeleton" />
          </div>
        )
      ) : (
        <>
          <form
            className="auto-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty && !blocked) void put(settingsPath, changes);
            }}
          >
            <label className="event-filter" htmlFor={toggleId}>
              <input
                id={toggleId}
                type="checkbox"
                checked={draft.auto_unlock_enabled}
                disabled={
                  busy ||
                  (outputDisabled &&
                    !draft.auto_unlock_enabled &&
                    !settings?.auto_unlock_enabled)
                }
                onChange={(e) =>
                  change("auto_unlock_enabled", e.target.checked)
                }
              />
              Bật tự mở cửa
            </label>
            <div className="field">
              <label className="field-label" htmlFor={durationId}>
                Giữ mở khóa (
                {(draft.auto_unlock_duration_ms / 1000).toLocaleString("vi-VN")}{" "}
                giây)
              </label>
              <input
                id={durationId}
                type="range"
                min={500}
                max={5000}
                step={500}
                value={draft.auto_unlock_duration_ms}
                aria-valuetext={`${(draft.auto_unlock_duration_ms / 1000).toLocaleString("vi-VN")} giây`}
                disabled={busy}
                onChange={(e) =>
                  change("auto_unlock_duration_ms", e.target.valueAsNumber)
                }
              />
            </div>
            <button
              className="btn btn-secondary"
              disabled={!dirty || busy || blocked}
            >
              Lưu cấu hình
            </button>
          </form>

          {outputDisabled && (
            <p className="hint">
              Ngõ ra khóa cửa trên kit đang tắt. Kit chưa thể tự mở cửa.
            </p>
          )}
          {(dirty || notice) && (
            <p role="status" className="hint">
              {dirty ? "Chưa lưu thay đổi." : notice}
            </p>
          )}
          <h4 className="subhead">Quyền mở cửa theo người dùng</h4>
          {people.length === 0 ? (
            <p className="hint">
              Kit chưa có người dùng. Thêm người và đăng ký khuôn mặt ở tab
              Khuôn mặt.
            </p>
          ) : (
            <div className="table-wrap">
              <table
                className="permissions"
                aria-label="Quyền mở cửa theo người dùng"
              >
                <thead>
                  <tr>
                    <th scope="col">Tên</th>
                    <th scope="col">Quyền mở cửa</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => {
                    const granted = p.permission === "active";
                    const path = `kits/${deviceId}/permissions/${p.user_id}`;
                    return (
                      <tr key={p.user_id}>
                        <td>
                          <strong>{p.display_name}</strong>
                          {p.user_status !== "active" && (
                            <span className="sub-text">Tài khoản bị khóa</span>
                          )}
                          {p.permission === "expired" && (
                            <>
                              <span className="sub-text">
                                Chưa có hiệu lực hoặc đã hết hạn
                              </span>
                              <button
                                type="button"
                                className="cancel-window"
                                disabled={busy}
                                onClick={() =>
                                  void put(path, { status: "revoked" })
                                }
                              >
                                Hủy quyền theo lịch
                              </button>
                            </>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="permission-switch"
                            role="switch"
                            aria-label={`Quyền mở cửa của ${p.display_name}`}
                            aria-checked={granted}
                            aria-disabled={busy || undefined}
                            disabled={!granted && p.user_status !== "active"}
                            onClick={() => {
                              if (!busy)
                                void put(path, {
                                  status: granted ? "revoked" : "active",
                                });
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

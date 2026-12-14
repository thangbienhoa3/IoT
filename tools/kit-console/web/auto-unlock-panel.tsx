import { useEffect, useId, useState } from "react";
import { api, errorText, pollVisible } from "./api.js";
import { AlertCircleIcon } from "./icons.js";

type Settings = {
  auto_unlock_enabled: boolean;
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
  const [settings, setSettings] = useState<Settings>();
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
      {!settings || !people ? (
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
          <div className="auto-form">
            <label className="event-filter" htmlFor={toggleId}>
              <input
                id={toggleId}
                type="checkbox"
                checked={settings.auto_unlock_enabled}
                disabled={
                  busy || (outputDisabled && !settings.auto_unlock_enabled)
                }
                onChange={(e) =>
                  void put(settingsPath, {
                    auto_unlock_enabled: e.target.checked,
                  })
                }
              />
              Bật tự mở cửa
            </label>
          </div>
          {outputDisabled && (
            <p className="hint">
              Ngõ ra khóa cửa trên kit đang tắt. Kit chưa thể tự mở cửa.
            </p>
          )}
          {notice && (
            <p role="status" className="hint">
              {notice}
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

import { useEffect, useId, useState } from "react";
import { api, errorText, pollVisible } from "./api.js";
import { Alert, Card, CardHead, Skeleton, Sub, Switch } from "./ui.js";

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
    <Card aria-labelledby={heading}>
      <CardHead
        id={heading}
        title="Tự mở cửa bằng khuôn mặt"
        sub="Kit cần kết nối máy chủ để tự mở cửa."
      />
      <div className="flex flex-col gap-4">
        <Alert tone="warn">Nhận diện khuôn mặt có thể bị đánh lừa bằng ảnh hoặc video.</Alert>
        {(error || loadError) && <Alert tone="error">{error || loadError}</Alert>}
        {!settings || !people ? (
          !error && !loadError && <Skeleton label="Đang tải cấu hình" rows={3} />
        ) : (
          <>
            <div className="flex items-center justify-between gap-4">
              <span className="font-semibold">Bật tự mở cửa</span>
              <Switch
                aria-label="Bật tự mở cửa"
                checked={settings.auto_unlock_enabled}
                busy={busy}
                disabled={outputDisabled && !settings.auto_unlock_enabled}
                onClick={() => {
                  if (!busy)
                    void put(settingsPath, { auto_unlock_enabled: !settings.auto_unlock_enabled });
                }}
              />
            </div>
            {outputDisabled && (
              <p className="text-sm text-muted">
                Ngõ ra khóa cửa trên kit đang tắt. Kit chưa thể tự mở cửa.
              </p>
            )}
            {notice && <p role="status" className="text-sm text-ok-deep">{notice}</p>}
            <div>
              <h3 className="text-sm font-semibold text-muted">Quyền mở cửa theo người dùng</h3>
              {people.length === 0 ? (
                <p className="mt-2">
                  Kit chưa có người dùng. Thêm người và đăng ký khuôn mặt ở tab Khuôn mặt.
                </p>
              ) : (
                <ul aria-label="Quyền mở cửa theo người dùng" className="mt-2">
                  {people.map((p) => {
                    const granted = p.permission === "active";
                    const path = `kits/${deviceId}/permissions/${p.user_id}`;
                    return (
                      <li key={p.user_id} className="flex items-center justify-between gap-4 border-t border-line py-2">
                        <div className="min-w-0">
                          <strong className="font-semibold wrap-anywhere">{p.display_name}</strong>
                          {p.user_status !== "active" && <Sub>Tài khoản bị khóa</Sub>}
                          {p.permission === "none" && <Sub>Chưa được cấp quyền</Sub>}
                          {p.permission === "expired" && (
                            <>
                              <Sub>Chưa có hiệu lực hoặc đã hết hạn</Sub>
                              <button
                                type="button"
                                className="min-h-11 text-sm font-semibold text-bad hover:underline disabled:text-control"
                                disabled={busy}
                                onClick={() => void put(path, { status: "revoked" })}
                              >
                                Hủy quyền theo lịch
                              </button>
                            </>
                          )}
                        </div>
                        <Switch
                          aria-label={`Quyền mở cửa của ${p.display_name}`}
                          checked={granted}
                          busy={busy}
                          disabled={!granted && p.user_status !== "active"}
                          onClick={() => {
                            if (!busy) void put(path, { status: granted ? "revoked" : "active" });
                          }}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

// Câu tóm tắt cho thẻ cửa ở Tổng quan. Lỗi tải thì bỏ qua vì tab Cửa đã báo.
export function useAutoUnlockNote(deviceId: string, endSession: () => void) {
  const [note, setNote] = useState("");
  useEffect(() => {
    setNote("");
    return pollVisible(async (signal) => {
      try {
        const [s, p] = await Promise.all([
          api<Settings>(`kits/${deviceId}/door/settings`, endSession, undefined, signal),
          api<{ permissions: Permission[] }>(`kits/${deviceId}/permissions`, endSession, undefined, signal),
        ]);
        if (signal.aborted) return;
        const count = p.permissions.filter(
          (x) => x.permission === "active" && x.user_status === "active",
        ).length;
        setNote(
          s.auto_unlock_enabled
            ? `Tự mở cửa bằng khuôn mặt đang bật cho ${count} người.`
            : "Tự mở cửa bằng khuôn mặt đang tắt.",
        );
      } catch {
        if (!signal.aborted) setNote("");
      }
    }, 15000);
  }, [deviceId, endSession]);
  return note;
}

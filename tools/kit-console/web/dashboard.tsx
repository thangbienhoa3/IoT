import { useEffect, useState, useSyncExternalStore } from "react";
import { AccessPanel } from "./access-panel.js";
import { api, errorText, pollVisible } from "./api.js";
import { useAutoUnlockNote } from "./auto-unlock-panel.js";
import { DevicePanel } from "./device-panel.js";
import { DoorCard, DoorPanel, useDoor } from "./door-panel.js";
import { FacePanel } from "./face-panel.js";
import { OtaPanel } from "./ota-panel.js";
import { OverviewPanel } from "./overview-panel.js";
import { presenceLabels, type Device, type Session, type Snapshot } from "./types.js";
import { Alert, Button, Card, Chevron, Field, PageHead, Select, Skeleton, Sub, cx } from "./ui.js";

type WorkspaceTab = "overview" | "access" | "face" | "door" | "ota" | "device" | "more";

const compactNav = window.matchMedia("(max-width: 1023px)");
function watchLayout(update: () => void) {
  compactNav.addEventListener("change", update);
  return () => compactNav.removeEventListener("change", update);
}

function OverviewDoor(props: Parameters<typeof useDoor>[0]) {
  const note = useAutoUnlockNote(props.device.id, props.endSession);
  return <DoorCard door={useDoor(props)} note={note} />;
}

export function Dashboard({
  session,
  endSession,
}: {
  session: Session;
  endSession: () => void;
}) {
  const compact = useSyncExternalStore(watchLayout, () => compactNav.matches);
  const [data, setData] = useState<Snapshot>({ devices: [] });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [pollError, setPollError] = useState("");
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("overview");

  const device = data.devices.find((kit) => kit.id === selected);

  const otaAvailable =
    !!device && device.transport === "mqtt" && !!data.ota_enabled;
  const effectiveTab: WorkspaceTab =
    (activeTab === "ota" && !otaAvailable) || (activeTab === "more" && !compact)
      ? "overview"
      : activeTab;

  // Auto-select first device for immediate workspace readiness
  useEffect(() => {
    const first = data.devices[0];
    if (!selected && first) {
      setSelected(first.id);
    }
  }, [data.devices, selected]);

  useEffect(
    () =>
      pollVisible(async (signal) => {
        try {
          const snapshot = await api<Snapshot>(
            "admin/devices",
            endSession,
            undefined,
            signal,
          );
          if (signal.aborted) return;
          setData(snapshot);
          setFresh(true);
          setPollError("");
        } catch (failure) {
          if (signal.aborted) return;
          setFresh(false);
          setPollError(errorText(failure));
        }
      }),
    [endSession, refreshVersion],
  );

  async function perform(path: string, body: unknown, okMessage?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, endSession, { body, csrf: session.csrf_token });
      if (path === "auth/logout") {
        endSession();
      } else {
        if (okMessage) setNotice(okMessage);
        setRefreshVersion((version) => version + 1);
      }
      return true;
    } catch (failure) {
      setError(errorText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const faceAlert = device?.face_state?.rollback_detected
    ? "Cảnh báo"
    : device?.face_state?.sync_required
      ? "Cần đối soát"
      : "";
  const tabs: { id: WorkspaceTab; label: string; short?: string; alert?: string }[] = [
    { id: "overview", label: "Tổng quan" },
    { id: "access", label: "Lịch sử ra vào", short: "Lịch sử" },
    { id: "face", label: "Khuôn mặt", alert: faceAlert },
    { id: "door", label: "Cửa" },
    ...(otaAvailable ? [{ id: "ota" as const, label: "Cập nhật OTA" }] : []),
    { id: "device", label: "Thiết bị" },
  ];
  const bottomTabs = [...tabs.filter((tab) => !["ota", "device"].includes(tab.id)), { id: "more" as const, label: "Thêm" }];
  const inMore = ["more", "ota", "device"].includes(effectiveTab);
  const online = fresh && device?.presence === "online";
  const presence = !device
    ? ""
    : !device.paired
      ? "Chờ ghép nối"
      : !fresh
        ? pollError
          ? "Mất đồng bộ máy chủ"
          : "Đang kết nối…"
        : presenceLabels[device.presence];
  const presenceColor = online && device?.paired ? "text-ok-deep" : "text-warn";

  function openTab(id: WorkspaceTab) {
    setActiveTab(id);
    setNotice("");
    setError("");
    window.scrollTo(0, 0);
  }

  const kitPicker = (
    <Field label="Kit đang xem">
      {(id) => (
        <Select
          id={id}
          value={device?.id ?? ""}
          onChange={(event) => {
            setSelected(event.target.value);
            setNotice("");
          }}
        >
          {!device && <option disabled value="">Chọn kit</option>}
          {data.devices.map((kit) => (
            <option key={kit.id} value={kit.id}>
              {kit.id}
              {kit.id !== device?.id &&
                ", " + (kit.paired ? presenceLabels[kit.presence].toLowerCase() : "chờ ghép nối")}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  const logout = (
    <Button disabled={busy} onClick={() => void perform("auth/logout", {})}>Đăng xuất</Button>
  );

  const panel = (kit: Device) => {
    const shared = { key: kit.id, device: kit, fresh, csrf: session.csrf_token, endSession };
    const { key, ...door } = shared;
    switch (effectiveTab) {
      case "overview":
        return (
          <OverviewPanel
            key={key}
            online={!!online}
            deviceId={kit.id}
            endSession={endSession}
            onOpenHistory={() => openTab("access")}
          >
            <OverviewDoor {...door} />
          </OverviewPanel>
        );
      case "access":
        return <AccessPanel key={key} deviceId={kit.id} endSession={endSession} />;
      case "face":
        return <FacePanel key={key} {...door} />;
      case "door":
        return <DoorPanel key={key} {...door} />;
      case "ota":
        return <OtaPanel key={key} device={kit} session={session} endSession={endSession} fresh={fresh} />;
      case "device":
        return (
          <DevicePanel
            key={key}
            device={kit}
            username={session.user.username}
            busy={busy}
            onPair={(code) =>
              perform("admin/pair", { device_id: kit.id, code }, `Đã ghép nối thành công với ${kit.id}.`)
            }
            onReset={() =>
              perform(`admin/devices/${kit.id}/reset`, {}, `Đã xóa đăng ký cho ${kit.id}.`)
            }
          />
        );
      case "more":
        return (
          <>
            <PageHead title="Thêm" />
            <Card>{kitPicker}</Card>
            <Card className="py-1">
              {tabs
                .filter((tab) => ["ota", "device"].includes(tab.id))
                .map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => openTab(tab.id)}
                    className="flex min-h-16 w-full items-center justify-between gap-3 border-t border-line text-left first:border-0"
                  >
                    <span>
                      <span className="font-semibold">{tab.label}</span>
                      <Sub>{tab.id === "ota" ? `Đang chạy ${kit.app_version || "bản chưa rõ"}` : presence}</Sub>
                    </span>
                    <Chevron d="M4 2l4 4-4 4" />
                  </button>
                ))}
            </Card>
            <Card className="flex items-center justify-between gap-4">
              <span className="min-w-0 wrap-anywhere">
                Đang đăng nhập: <strong className="font-semibold">{session.user.username}</strong>
              </span>
              {logout}
            </Card>
          </>
        );
    }
  };

  return (
    <div className="min-h-dvh lg:flex">
      <a
        href="#main-content"
        className="absolute -top-20 left-3 z-50 rounded-lg bg-ink px-4 py-2.5 font-semibold text-white focus:top-3"
      >
        Chuyển tới nội dung chính
      </a>
      {compact ? (
        <header className="sticky top-0 z-20 flex min-h-14 items-center justify-between gap-3 border-b border-line bg-white px-4">
          <span className="text-lg font-semibold tracking-tight">
            {[...tabs, ...bottomTabs].find((tab) => tab.id === effectiveTab)?.label}
          </span>
          {device ? (
            <span role="status" className={cx("min-w-0 text-right text-sm wrap-anywhere", presenceColor)}>
              {device.id}, {presence.toLowerCase()}
            </span>
          ) : (
            logout
          )}
        </header>
      ) : (
        <aside className="sticky top-0 flex h-dvh w-58 shrink-0 flex-col gap-6 overflow-y-auto border-r border-line bg-white px-4 py-6">
          <div className="px-3.5 text-lg font-semibold tracking-tight">Kit Console</div>
          {data.devices.length > 0 && (
            <div className="px-3.5">
              {kitPicker}
              <div role="status" className={cx("mt-1.5 text-xs", presenceColor)}>
                {presence}
                {device?.app_version && `, bản ${device.app_version}`}
              </div>
            </div>
          )}
          {device && (
            <nav aria-label="Khu vực" className="flex flex-col gap-0.5">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={effectiveTab === tab.id ? "page" : undefined}
                  onClick={() => openTab(tab.id)}
                  className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-3.5 text-left text-body hover:bg-hover aria-[current=page]:bg-ok-soft aria-[current=page]:font-semibold aria-[current=page]:text-ok-deep"
                >
                  {tab.label}
                  {tab.alert && <span className="text-xs font-semibold text-bad">{tab.alert}</span>}
                </button>
              ))}
            </nav>
          )}
          <div className="mt-auto flex flex-col gap-2.5 px-3.5">
            <span className="wrap-anywhere">{session.user.username}</span>
            {logout}
          </div>
        </aside>
      )}

      <main
        id="main-content"
        className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-3.5 p-4 max-lg:pb-24 lg:gap-5 lg:px-8 lg:py-7"
      >
        {error && <Alert tone="error">{error}</Alert>}
        {pollError && <Alert tone="warn">{pollError}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {device ? (
          panel(device)
        ) : data.devices.length ? (
          <Card>{kitPicker}</Card>
        ) : !fresh && !pollError ? (
          <Card><Skeleton label="Đang tải danh sách kit" /></Card>
        ) : (
          <Card>
            <p role="status">
              {fresh ? "Tài khoản chưa có kit đã đăng ký." : "Chưa tải được danh sách kit."}
            </p>
          </Card>
        )}
      </main>

      {compact && device && (
        <nav
          aria-label="Khu vực"
          className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-white pb-[env(safe-area-inset-bottom)]"
        >
          {bottomTabs.map((tab) => {
            const current = tab.id === "more" ? inMore : effectiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={current ? "page" : undefined}
                onClick={() => openTab(tab.id)}
                className="relative min-h-14 min-w-0 flex-1 text-xs text-muted focus-visible:-outline-offset-2 aria-[current=page]:font-semibold aria-[current=page]:text-ok-deep aria-[current=page]:shadow-[inset_0_2px_0_var(--color-ok)]"
              >
                {("short" in tab && tab.short) || tab.label}
                {"alert" in tab && tab.alert && (
                  <span className="absolute top-2 right-2 size-2 rounded-full bg-bad">
                    <span className="sr-only">{tab.alert}</span>
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}

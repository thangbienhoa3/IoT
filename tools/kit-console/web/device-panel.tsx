import { useState } from "react";
import { showTime } from "./api.js";
import { otaStateLabel } from "./ota-panel.js";
import { presenceLabels, type Device } from "./types.js";
import { Button, Card, CardHead, Facts, Field, Input, Modal, ModalActions, PageHead } from "./ui.js";

export function DevicePanel({
  device,
  username,
  busy,
  onPair,
  onReset,
}: {
  device: Device;
  username: string;
  busy: boolean;
  onPair: (code: string) => Promise<boolean>;
  onReset: () => Promise<boolean>;
}) {
  const [code, setCode] = useState("");
  const [asking, setAsking] = useState(false);
  return (
    <>
      <PageHead title="Thiết bị" />
      {device.paired ? (
        <Card>
          <h2 className="text-lg font-semibold tracking-tight wrap-anywhere">{device.id} đã ghép nối</h2>
          <p className="text-muted wrap-anywhere">Kit được quản lý bởi tài khoản {username}.</p>
        </Card>
      ) : (
        <Card>
          <CardHead title={`Ghép nối ${device.id}`} sub="Mở portal trên kit để hiện mã trên màn hình." />
          <form
            className="flex max-w-90 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) void onPair(code).then((ok) => ok && setCode(""));
            }}
          >
            <Field label="Mã ghép nối 8 chữ số trên LCD">
              {(id) => (
                <Input
                  id={id}
                  className="h-14 text-2xl tracking-[0.18em]"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  pattern="[0-9]{8}"
                  maxLength={8}
                  placeholder="00000000"
                  required
                  inputMode="numeric"
                  autoComplete="off"
                />
              )}
            </Field>
            <Button type="submit" variant="primary" disabled={busy}>Ghép nối kit</Button>
          </form>
        </Card>
      )}
      <div className="grid gap-3.5 lg:gap-5 xl:grid-cols-2">
        <Card>
          <CardHead title="Kết nối" />
          <Facts
            items={[
              ["Trạng thái", device.paired ? presenceLabels[device.presence] : "Chờ ghép nối"],
              ["Giao thức", device.transport === "mqtt" ? "MQTT/TLS" : "WebSocket"],
              ["Địa chỉ IP", device.ip || "Chưa có"],
              ["Liên lạc cuối", device.last_seen ? showTime(device.last_seen) : "Chưa có"],
              device.boot_id && ["Boot ID", <code className="font-mono text-xs">{device.boot_id}</code>],
            ]}
          />
        </Card>
        <Card>
          <CardHead title="Firmware và tính năng" />
          <Facts
            items={[
              ["Phiên bản", device.app_version || device.firmware || "Chưa rõ"],
              device.running_partition && ["Phân vùng", device.running_partition],
              device.profile && ["Profile", device.profile],
              device.security_floor !== undefined && ["Sàn bảo mật", device.security_floor],
              device.ota_state && ["Cập nhật OTA", otaStateLabel(device.ota_state)],
              ["Face AI", device.face_supported ? "Hỗ trợ v1.1" : "Chưa bật"],
            ]}
          />
        </Card>
      </div>
      <Card danger className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-0 flex-[1_1_300px]">
          <h2 className="font-semibold text-bad">Đặt lại ghép nối</h2>
          <p>Thu hồi quyền truy cập của kit và yêu cầu ghép nối lại qua portal trên kit.</p>
        </div>
        <Button variant="danger" disabled={busy} onClick={() => setAsking(true)}>Xóa đăng ký</Button>
      </Card>
      <Modal open={asking} busy={busy} title={`Xóa đăng ký ${device.id}?`} onClose={() => setAsking(false)}>
        <p>
          Sau đó, mở portal trên kit và chọn ghép nối lại. Trong lúc chờ, bạn không điều khiển được
          cửa từ web.
        </p>
        <ModalActions>
          <Button disabled={busy} onClick={() => setAsking(false)}>Hủy</Button>
          <Button variant="danger-solid" disabled={busy} onClick={() => void onReset().then(() => setAsking(false))}>
            Xác nhận xóa đăng ký
          </Button>
        </ModalActions>
      </Modal>
    </>
  );
}

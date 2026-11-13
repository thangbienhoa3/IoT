import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
type Device = {
  id: string;
  online: boolean;
  paired: number;
  ip: string;
  firmware: string;
  last_seen: number;
};
type Snapshot = {
  devices: Device[];
  events: { at: number; device_id: string; event: string }[];
  commands: {
    device_id: string;
    request_id: string;
    text: string;
    status: string;
  }[];
};
function Console() {
  const [data, setData] = useState<Snapshot>({
    devices: [],
    events: [],
    commands: [],
  });
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [code, setCode] = useState("");
  const [content, setContent] = useState("");
  async function api(path: string, body?: unknown, auth = token) {
    const res = await fetch(`/api/admin/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", "X-Admin-Token": auth },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error);
    return result;
  }
  useEffect(() => {
    let stopped = false;
    async function refresh() {
      try {
        const session = await api("session");
        const result = await api("devices", undefined, session.token);
        if (!stopped) {
          setToken(session.token);
          setData(result);
          setError("");
        }
      } catch (e) {
        if (!stopped) setError(String(e));
      }
    }
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);
  async function perform(action: () => Promise<unknown>) {
    try {
      await action();
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }
  const device = data.devices.find((d) => d.id === selected);
  return (
    <main>
      <header>
        <span className="eyebrow">PHÒNG THỬ NGHIỆM · ESP32-S3</span>
        <h1>
          Kit Console<span className="dot">.</span>
        </h1>
        <p>Kết nối của bạn. Server của bạn.</p>
      </header>
      <aside>
        Demo HTTP/WS trong LAN · Quản trị chỉ từ laptop · Chưa xác nhận phần
        cứng
      </aside>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <section>
        <h2>
          Thiết bị <small>{data.devices.length}</small>
        </h2>
        {!data.devices.length && (
          <p>
            Chưa có kit. Kết nối hotspot của kit, mở 192.168.4.1 và nhập địa chỉ
            IP LAN của laptop.
          </p>
        )}
        <div className="devices">
          {data.devices.map((d) => (
            <button
              className={selected === d.id ? "device active" : "device"}
              key={d.id}
              onClick={() => setSelected(d.id)}
            >
              <strong>{d.id}</strong>
              <span className={d.online ? "online" : ""}>
                {d.online
                  ? "● Online"
                  : d.paired
                    ? "○ Offline"
                    : "◌ Chờ ghép nối"}
              </span>
              <span>
                {d.ip || "Chưa có IP"} · {d.firmware || "Chưa có phiên"}
              </span>
            </button>
          ))}
        </div>
      </section>
      {device && (
        <section>
          <h2>{device.id}</h2>
          <button
            onClick={() => {
              if (
                confirm(
                  "Xóa đăng ký kit? Sau đó mở portal trên kit và chọn ghép nối lại.",
                )
              )
                void perform(() => api(`devices/${device.id}/reset`, {}));
            }}
          >
            Xóa đăng ký / ghép nối lại
          </button>
          <p>
            Liên lạc cuối:{" "}
            {device.last_seen
              ? new Date(device.last_seen).toLocaleString("vi-VN")
              : "Chưa có"}
          </p>
          {!device.paired ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void perform(() => api("pair", { device_id: device.id, code }));
              }}
            >
              <label>
                Mã ghép nối trên LCD
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  pattern="[0-9]{8}"
                  maxLength={8}
                  required
                  inputMode="numeric"
                />
              </label>
              <button>Ghép nối kit</button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void perform(() =>
                  api(`devices/${device.id}/display`, {
                    request_id: crypto.randomUUID(),
                    text: content,
                  }),
                );
              }}
            >
              <label>
                Nội dung LCD
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  required
                />
              </label>
              <p>{new TextEncoder().encode(content).length}/128 byte UTF-8</p>
              <button
                disabled={
                  !device.online ||
                  new TextEncoder().encode(content).length > 128
                }
              >
                Gửi lên LCD
              </button>
            </form>
          )}
        </section>
      )}
      <section>
        <h2>Lịch sử lệnh</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Kit / request ID</th>
                <th>Nội dung</th>
                <th>Kết quả</th>
              </tr>
            </thead>
            <tbody>
              {data.commands.map((c) => (
                <tr key={`${c.device_id}:${c.request_id}`}>
                  <td>
                    {c.device_id}
                    <br />
                    <small>{c.request_id}</small>
                  </td>
                  <td>{c.text}</td>
                  <td>{c.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">
          received: đã nhận · display_flushed: driver đã truyền xong, cần quan
          sát LCD thật · timeout: quá hạn
        </p>
      </section>
      <section>
        <h2>Nhật ký kết nối</h2>
        {data.events
          .slice(-15)
          .reverse()
          .map((e, i) => (
            <p className="event" key={i}>
              <time>{new Date(e.at).toLocaleTimeString("vi-VN")}</time>{" "}
              {e.device_id} → {e.event}
            </p>
          ))}
      </section>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Console />);

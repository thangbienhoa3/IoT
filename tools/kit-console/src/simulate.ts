// Test adapter only: no GPIO, camera, Wi-Fi driver or physical LCD is involved.
import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { record } from "./protocol.ts";
const base = process.env.KIT_SERVER ?? "http://localhost:8080";
const device_id = `sim-${randomUUID().slice(0, 8)}`;
const response = await fetch(`${base}/api/v1/register`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ device_id }),
});
if (!response.ok) throw Error(`REGISTER_${response.status}`);
const registration = record(await response.json());
const socket = new WebSocket(
  `${base.replace(/^http/, "ws")}/api/v1/device-channel?device_id=${device_id}`,
  { headers: { Authorization: `Bearer ${registration.token}` } },
);
let session = "";
let timer: ReturnType<typeof setInterval>;
function send(message: Record<string, unknown>) {
  socket.send(JSON.stringify({ v: 1, session_id: session, ...message }));
}
socket.on("open", () =>
  send({
    type: "hello",
    boot_id: randomUUID(),
    firmware: "SIMULATOR-0.1",
    ip: "127.0.0.1",
  }),
);
socket.on("message", (bytes) => {
  const m = record(JSON.parse(bytes.toString()));
  if (m.type === "welcome") {
    session = String(m.session_id);
    console.log(
      m.paired
        ? `${device_id}: ONLINE (mô phỏng)`
        : `${device_id}: mã ghép nối mô phỏng ${m.code}`,
    );
    if (!timer) timer = setInterval(() => send({ type: "heartbeat" }), 10000);
  }
  if (m.type === "display.set") {
    console.log(
      JSON.stringify({
        simulated: true,
        request_id: m.request_id,
        text: m.text,
      }),
    );
    send({
      type: "command.result",
      request_id: m.request_id,
      status: "received",
    });
    send({
      type: "command.result",
      request_id: m.request_id,
      status: "display_flushed",
    });
  }
});
socket.on("close", () => {
  clearInterval(timer);
  console.log("Đã ngắt kit mô phỏng.");
});
process.on("SIGINT", () => socket.close());

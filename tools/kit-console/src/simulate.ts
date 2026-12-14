// Test adapter only: no GPIO, camera, Wi-Fi driver or physical LCD is involved.
import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { identifier, record } from "./protocol.ts";
import mqtt from "mqtt";
import { pathToFileURL } from "node:url";
import { mqttConfigFromEnv, type MqttConfig } from "./mqtt-config.ts";
import {
  doorResultErrors,
  facePoseTags,
  parseDoorCommand,
  parseFaceCommand,
  stamp,
  type DoorError,
} from "./mqtt-protocol.ts";

export function simulateMqttDoor(
  config: MqttConfig,
  device: string,
  forcedError?: DoorError,
) {
  identifier(device);
  const boot = randomUUID();
  const topic = `door/v1/devices/${device}`;
  const options = { qos: 1 as const, retain: false };
  const presence = (online: boolean, unlocked = false) =>
    JSON.stringify({
      v: 1,
      device_id: device,
      boot_id: boot,
      status: online ? "online" : "offline",
      timestamp: online ? stamp(Date.now()) : null,
      ...(online
        ? {
            door: {
              proto_v: 1,
              enabled: true,
              state: unlocked ? "unlocked" : "locked",
            },
          }
        : {}),
    });
  const client = mqtt.connect({
    ...config,
    protocol: "mqtts",
    protocolVersion: 4,
    rejectUnauthorized: true,
    clientId: device,
    reconnectPeriod: 0,
    will: {
      topic: topic + "/presence",
      payload: presence(false),
      qos: 1,
      retain: true,
    },
  });
  const announce = (online = true) =>
    client.publish(topic + "/presence", presence(online, !!timer), {
      ...options,
      retain: true,
    });
  type Outcome = {
    status: "failed" | "triggered" | "completed";
    error: DoorError | null;
  };
  type Command = Extract<ReturnType<typeof parseDoorCommand>, { ok: true }>;
  const cache = new Map<string, Command & Outcome>();
  const triggered = new Set<string>();
  const report = (id: string, { status, error }: Outcome) => {
    if (!client.connected) return;
    client.publish(
      topic + "/results",
      JSON.stringify({
        v: 1,
        device_id: device,
        boot_id: boot,
        command_id: id,
        type: "door.unlock",
        status,
        error_code: error,
        timestamp: error === "clock_unsynced" ? null : stamp(Date.now()),
      }),
      options,
    );
  };
  const reject = (id: string, error: DoorError) =>
    report(id, { status: "failed", error });
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cooldown = 0;
  client.on("connect", () => {
    client.subscribe(topic + "/commands", { qos: 1 }, (error, grants) => {
      if (error || grants?.[0]?.qos !== 1) {
        client.end(true);
        return;
      }
      announce();
      heartbeat = setInterval(announce, 15000);
    });
  });
  client.on("message", (receivedTopic, bytes, packet) => {
    if (
      receivedTopic !== topic + "/commands" ||
      packet.retain ||
      packet.qos !== 1
    )
      return;
    const now = Date.now();
    const parsed = parseDoorCommand(bytes, device, boot, now);
    if (!("commandId" in parsed)) return;
    const id = parsed.commandId;
    for (const [key, prior] of cache)
      if (prior.status !== "triggered" && now >= prior.expiresMs + 2000)
        cache.delete(key);
    const prior = cache.get(id);
    if (!parsed.ok && parsed.error !== "expired")
      return reject(id, parsed.error);
    if (prior) {
      if (
        prior.issuedMs !== parsed.issuedMs ||
        prior.expiresMs !== parsed.expiresMs ||
        prior.faceEventId !== parsed.faceEventId ||
        prior.durationMs !== parsed.durationMs
      )
        return reject(id, "duplicate_conflict");
      return report(id, prior);
    }
    if (!parsed.ok) return reject(id, parsed.error);
    if (triggered.has(id)) return reject(id, "duplicate_conflict");
    if (cache.size >= 8) return reject(id, "busy");
    const error =
      forcedError ??
      (timer
        ? "DOOR_BUSY"
        : performance.now() < cooldown
          ? "DOOR_COOLDOWN"
          : null);
    const entry: Command & Outcome = {
      ...parsed,
      status: error ? "failed" : "triggered",
      error,
    };
    cache.set(id, entry);
    if (!error) {
      triggered.add(id);
      timer = setTimeout(() => {
        timer = undefined;
        cooldown = performance.now() + 2000;
        entry.status = "completed";
        report(id, entry);
        if (client.connected) announce();
      }, parsed.durationMs);
    }
    report(id, entry);
    if (!error) announce();
  });
  client.on("error", () => console.error("Lỗi kết nối MQTT của kit mô phỏng."));
  client.on("close", () => clearInterval(heartbeat));
  return {
    client,
    boot,
    stop: () => {
      if (client.connected) announce(false);
      client.end();
    },
  };
}

// Kit Face giả lập: enroll hoàn tất ngay (không camera), multi_5 trả 5 ID liên tiếp kèm pose_tags.
export function simulateMqttFace(
  config: MqttConfig,
  device: string,
  protoV: 1 | 2 = 2,
) {
  identifier(device);
  const boot = randomUUID();
  const topic = `door/v1/devices/${device}`;
  const options = { qos: 1 as const, retain: false };
  const store = { count: 0, epoch: 1, generation: 0, next: 1, seq: 0 };
  const done = new Set<string>();
  const presence = () =>
    JSON.stringify({
      v: 1,
      device_id: device,
      boot_id: boot,
      status: "online",
      timestamp: stamp(Date.now()),
      running_partition: "ota_0",
      app_version: "0.3.0",
      ota_state: "valid",
      face: {
        proto_v: protoV,
        health: "healthy",
        count: store.count,
        capacity: 32,
        epoch: store.epoch,
        generation: store.generation,
        camera_ok: true,
        outbox_pending: 0,
        outbox_dropped: 0,
      },
    });
  const client = mqtt.connect({
    ...config,
    protocol: "mqtts",
    protocolVersion: 4,
    rejectUnauthorized: true,
    clientId: device,
    reconnectPeriod: 0,
  });
  const announce = () =>
    client.publish(topic + "/presence", presence(), { ...options, retain: true });
  client.on("connect", () =>
    client.subscribe(topic + "/commands", { qos: 1 }, (error) => {
      if (error) client.end(true);
      else announce();
    }),
  );
  client.on("message", (receivedTopic, bytes, packet) => {
    if (receivedTopic !== topic + "/commands" || packet.retain) return;
    const parsed = parseFaceCommand(bytes, device, boot, Date.now());
    if (!parsed.ok || parsed.command.type !== "face.enroll") return;
    const command = parsed.command;
    if (done.has(command.command_id)) return;
    done.add(command.command_id);
    const multi =
      protoV >= 2 && command.payload.enroll_mode === "multi_5";
    const first = store.next;
    const ids = multi ? facePoseTags.map((_, i) => first + i) : [first];
    store.next += ids.length;
    store.count += ids.length;
    store.generation += 1;
    client.publish(
      topic + "/events",
      JSON.stringify({
        v: 1,
        event_id: `${boot}-${++store.seq}`,
        device_id: device,
        boot_id: boot,
        type: "face.command_result",
        timestamp: stamp(Date.now()),
        payload: {
          command_id: command.command_id,
          command_type: "face.enroll",
          outcome: "completed",
          error_code: null,
          template_id: first,
          user_id: command.payload.user_id,
          removed: null,
          store_health: "healthy",
          store_epoch: store.epoch,
          generation: store.generation,
          count: store.count,
          ...(multi ? { template_ids: ids, pose_tags: facePoseTags } : {}),
        },
      }),
      options,
    );
    announce();
  });
  client.on("error", () => console.error("Lỗi kết nối MQTT của kit mô phỏng."));
  return { client, boot, stop: () => client.end() };
}

async function simulateWebSocket() {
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
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const config = mqttConfigFromEnv();
  const faceProto = process.env.KIT_SIM_FACE_PROTO;
  if (config && faceProto !== undefined) {
    if (faceProto !== "1" && faceProto !== "2")
      throw new Error("KIT_SIM_FACE_PROTO chỉ nhận 1 hoặc 2");
    const simulator = simulateMqttFace(
      config,
      identifier(process.env.KIT_SIM_DEVICE_ID),
      Number(faceProto) as 1 | 2,
    );
    process.once("SIGINT", simulator.stop);
    process.once("SIGTERM", simulator.stop);
  } else if (config) {
    const forcedError = process.env.KIT_SIM_DOOR_ERROR as DoorError | undefined;
    if (forcedError !== undefined && !doorResultErrors.has(forcedError))
      throw new Error("KIT_SIM_DOOR_ERROR không hợp lệ");
    const simulator = simulateMqttDoor(
      config,
      identifier(process.env.KIT_SIM_DEVICE_ID),
      forcedError,
    );
    process.once("SIGINT", simulator.stop);
    process.once("SIGTERM", simulator.stop);
  } else await simulateWebSocket();
}

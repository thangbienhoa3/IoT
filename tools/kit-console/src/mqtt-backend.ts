import type { ConnectionOptions } from "node:tls";
import mqtt, { type MqttClient, type IClientOptions } from "mqtt";
import { Store } from "./store.ts";
import { identifier } from "./protocol.ts";
import {
  faceCommandTypes,
  messageDevice,
  mqttObjectVariants,
  mqttText,
  parseDoorResult,
  parseFaceResult,
  parseMqttEvent,
  parsePresenceMessage,
  resultErrors,
  stamp,
  validStamp,
  eventAck,
  type FaceCommandType,
  type FacePresence,
  type DoorPresence,
} from "./mqtt-protocol.ts";
import type { MqttConfig } from "./mqtt-config.ts";
import { type Ota, type OtaPresence, otaResult } from "./ota.ts";
import type { DoorService } from "./door.ts";
import type { FaceService } from "./face.ts";
interface Presence {
  boot: string;
  status: "online" | "offline";
  directAt?: number;
  doorOpenedAt?: number;
  ota?: OtaPresence;
  face?: FacePresence;
  door?: DoorPresence;
}
export class MqttBackend {
  ota?: Ota;
  face?: FaceService;
  door?: DoorService;
  private client?: MqttClient;
  private ready = false;
  private stopped = false;
  private failures = 0;
  private epoch = 0;
  private inbound = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private presences = new Map<string, Presence>();
  private pendingAcks = new Map<string, number>();
  private pendingEventAcks = new Map<string, { deadline: number }>();
  constructor(
    private store: Store,
    private config: MqttConfig,
    private enqueue: <T>(operation: () => Promise<T>) => Promise<T>,
    // device: gắn sự kiện vào kit để chủ kit xem được qua snapshot; bỏ trống là sự kiện chung của backend.
    private event: (event: string, device?: string) => void,
    private now = Date.now,
    private monotonic = () => performance.now(),
  ) {
    if (store.schemaVersion < 3)
      throw new Error("MQTT_SCHEMA_UPGRADE_REQUIRED");
  }
  start() {
    if (this.stopped) return;
    const epoch = ++this.epoch;
    const clientOptions: IClientOptions & ConnectionOptions = {
      protocol: "mqtts",
      host: this.config.host,
      port: this.config.port,
      servername: this.config.host,
      ca: this.config.ca,
      username: this.config.username,
      password: this.config.password,
      clientId: this.config.clientId,
      rejectUnauthorized: true,
      protocolVersion: 4,
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 6000,
    };
    const client = mqtt.connect(clientOptions);
    this.client = client;
    const filters = [
      "door/v1/devices/+/results",
      "door/v1/devices/+/presence",
      "door/v1/devices/+/events",
    ];
    client.on("error", () => this.event("MQTT_CONNECTION_ERROR"));
    client.on("connect", () => {
      client.subscribe(filters, { qos: 1 }, (error, grants) => {
        if (epoch !== this.epoch || this.stopped) return;
        if (
          error ||
          grants?.length !== filters.length ||
          filters.some(
            (topic) => !grants.some((g) => g.topic === topic && g.qos === 1),
          )
        ) {
          this.event("MQTT_SUBSCRIPTION_REJECTED");
          client.end(true);
          return;
        }
        this.ready = true;
        this.failures = 0;
      });
    });
    client.on("message", (topic, bytes, packet) => {
      if (epoch !== this.epoch || this.stopped) return;
      try {
        const { device, kind } = messageDevice(topic);
        if (
          packet.qos !== 1 ||
          ((kind === "results" || kind === "events") && packet.retain)
        )
          throw new Error();
        if (kind === "events") {
          const event = parseMqttEvent(bytes, device);
          if (this.inbound >= 256) {
            this.event("MQTT_QUEUE_FULL");
            return;
          }
          const receivedAt = this.now();
          ++this.inbound;
          void this.enqueue(async () => {
            if (epoch !== this.epoch || this.stopped) return;
            let ackAllowed = false;
            let nextSyncCursor: number | null = null;
            let autoCommand: Awaited<ReturnType<DoorService["decideFaceRecognizedInTx"]>> = null;
            if (this.face) {
              const door = this.door;
              const res = await this.face.recordEvent(
                event,
                receivedAt,
                door && ((e) => door.decideFaceRecognizedInTx(e, this.state(device))),
              );
              if (res.outcome === "accepted" || res.outcome === "duplicate") {
                ackAllowed = true;
                autoCommand = res.decision ?? null;
              } else if (res.outcome === "rejected") {
                this.event("MQTT_EVENT_REJECTED");
                return;
              } else {
                // conflict: không gửi event-acks.
                return;
              }
              nextSyncCursor = res.restartSync
                ? 0
                : (res.nextSyncCursor ?? null);
            } else {
              if (event.type !== "device.test") {
                this.event("MQTT_EVENT_REJECTED");
                return;
              }
              const accepted = await this.store.recordDeviceEvent(
                event,
                receivedAt,
              );
              if (!accepted) {
                this.event("MQTT_EVENT_REJECTED");
                return;
              }
              ackAllowed = true;
            }
            // Quyết định đã COMMIT cùng sự kiện; publish (sau kiểm tra lại) trước ACK để mọi nhánh return
            // bên dưới không bỏ sót lệnh. Gửi lại là duplicate nên không phát lệnh lần hai.
            if (this.door && autoCommand)
              await this.door
                .dispatchFaceCommand(device, autoCommand, this)
                .catch(() => this.event("DOOR_AUTO_ERROR", device));
            const live = this.state(device);
            let decision;
            if (
              event.type === "face.recognized" &&
              live.online &&
              live.face?.access_notice === 1 &&
              this.door &&
              this.store.schemaVersion >= 10
            ) {
              // Audit chỉ ghi thêm. Lệnh bị chặn ở lần xét cuối chưa hề được gửi.
              const [row] = await this.store.query<{
                result: string;
                deny_reason: string | null;
                blocked: number;
                error_code: string | null;
              }>(
                `SELECT a.result,a.deny_reason,d.error_code,
                  (a.door_command_id IS NOT NULL AND d.dispatched_at IS NULL AND a.result='granted') AS blocked
                 FROM access_events a LEFT JOIN door_commands d ON d.id=a.door_command_id AND d.device_id=a.device_id
                 WHERE a.device_id=? AND a.face_event_id=?`,
                [device, event.event_id],
              );
              if (!row) return;
              decision =
                row.result === "denied" || Number(row.blocked)
                  ? {
                      access: "denied" as const,
                      deny_reason:
                        row.deny_reason ?? row.error_code ?? "DISPATCH_ERROR",
                    }
                  : { access: "granted" as const };
            }
            // Chỉ gửi event-acks sau khi transaction MariaDB đã COMMIT thành công.
            if (
              !ackAllowed ||
              epoch !== this.epoch ||
              this.stopped ||
              !client.connected ||
              !this.ready
            )
              return;
            const key = `${device}:${event.event_id}`;
            if (this.pendingEventAcks.has(key)) return;
            if (this.pendingEventAcks.size >= 256) {
              this.event("MQTT_EVENT_ACK_QUEUE_FULL");
              return;
            }
            const pending = { deadline: this.now() + 10000 };
            this.pendingEventAcks.set(key, pending);
            client.publish(
              `door/v1/devices/${device}/event-acks`,
              eventAck(device, event.event_id, this.now(), decision),
              { qos: 1, retain: false },
              (error) => {
                if (this.pendingEventAcks.get(key) === pending)
                  this.pendingEventAcks.delete(key);
                if (error) this.event("MQTT_EVENT_ACK_FAILED");
              },
            );
            if (this.face && event.type === "face.catalog" && nextSyncCursor !== null)
              await this.face.continueSyncPage(
                device,
                event.payload.command_id,
                nextSyncCursor,
                this.state(device),
              );
          })
            .catch(() => this.event("MQTT_STORAGE_ERROR"))
            .finally(() => --this.inbound);
          return;
        }
        if (kind === "presence") {
          const parsed = parsePresenceMessage(bytes, device);
          // Xác nhận thời điểm nhận trực tiếp bằng đồng hồ đơn điệu, trước SQL await.
          this.presence(
            device,
            parsed.boot_id,
            parsed.status,
            packet.retain,
            parsed.ota,
            parsed.face,
            parsed.door,
          );
          if (parsed.status === "online" && !packet.retain) {
            if (this.inbound >= 256) {
              this.event("MQTT_QUEUE_FULL");
              return;
            }
            const receivedAt = this.now();
            ++this.inbound;
            void this.enqueue(async () => {
              if (epoch !== this.epoch) return;
              await this.store.query(
                `UPDATE devices SET last_seen_at=? WHERE id=? AND status='active'
                AND paired=1 AND token_hash IS NOT NULL`,
                [new Date(receivedAt), device],
              );
              if (parsed.ota && this.ota && (await this.active(device)))
                await this.ota.confirm(device, parsed.boot_id, parsed.ota);
              if (parsed.face && this.face)
                await this.face.observePresence(
                  device,
                  parsed.face,
                  receivedAt,
                );
            })
              .catch(() => this.event("MQTT_STORAGE_ERROR"))
              .finally(() => --this.inbound);
          }
          return;
        }
        const baseResultKeys = [
          "v",
          "device_id",
          "boot_id",
          "command_id",
          "status",
          "error_code",
          "timestamp",
        ];
        const value = mqttObjectVariants(bytes, [
          baseResultKeys,
          [...baseResultKeys, "type", "progress"],
          [...baseResultKeys, "type"],
        ]);
        if (Object.hasOwn(value, "type")) {
          if (value.type === "door.unlock" || value.type === "door.lock") {
            const result = parseDoorResult(bytes, device);
            if (!this.door || this.inbound >= 256) return;
            ++this.inbound;
            void this.enqueue(async () => {
              if (epoch === this.epoch && (await this.active(device)))
                await this.door?.handleResult(device, result);
            })
              .catch(() => this.event("MQTT_STORAGE_ERROR"))
              .finally(() => --this.inbound);
            return;
          }
          if (value.type === "ota.update") {
            const result = otaResult(bytes, device);
            if (!this.ota || this.inbound >= 256) return;
            ++this.inbound;
            void this.enqueue(async () => {
              if (epoch === this.epoch && (await this.active(device)))
                await this.ota?.result(device, result);
            })
              .catch(() => this.event("MQTT_STORAGE_ERROR"))
              .finally(() => --this.inbound);
            return;
          }
          if (
            typeof value.type === "string" &&
            faceCommandTypes.has(value.type as FaceCommandType)
          ) {
            const result = parseFaceResult(bytes, device);
            if (!this.face || this.inbound >= 256) return;
            ++this.inbound;
            void this.enqueue(async () => {
              if (epoch === this.epoch && (await this.active(device)))
                await this.face?.handleResult(device, result);
            })
              .catch(() => this.event("MQTT_STORAGE_ERROR"))
              .finally(() => --this.inbound);
            return;
          }
          throw new Error();
        }
        if (
          value.v !== 1 ||
          value.device_id !== device ||
          !validStamp(value.timestamp)
        )
          throw new Error();
        const boot = identifier(value.boot_id);
        const command = identifier(value.command_id);
        if (
          (value.status !== "flushed" && value.status !== "failed") ||
          (value.status === "flushed"
            ? value.error_code !== null || value.timestamp === null
            : typeof value.error_code !== "string" ||
              !resultErrors.has(value.error_code))
        )
          throw new Error();
        if (this.inbound >= 256) {
          this.event("MQTT_QUEUE_FULL");
          return;
        }
        ++this.inbound;
        void this.enqueue(async () => {
          if (epoch !== this.epoch) return;
          await this.expire();
          const row = (
            await this.store.query(
              `SELECT c.status,o.target_boot_id,o.dispatched_at
            FROM device_commands c JOIN mqtt_command_outbox o ON o.command_id=c.id
            WHERE c.id=? AND c.device_id=? AND c.command_type='display_text'`,
              [command, device],
            )
          )[0];
          if (
            !row ||
            row.target_boot_id !== boot ||
            !row.dispatched_at ||
            !["pending", "sent"].includes(row.status)
          ) {
            this.event("MQTT_RESULT_IGNORED");
            return;
          }
          await this.store.query(
            `UPDATE device_commands SET status=?,error_code=?,acknowledged_at=?
            WHERE id=? AND status IN ('pending','sent') AND expires_at>?`,
            [
              value.status === "flushed" ? "acknowledged" : "failed",
              value.error_code,
              value.status === "flushed" ? new Date(this.now()) : null,
              command,
              new Date(this.now()),
            ],
          );
        })
          .catch(() => this.event("MQTT_STORAGE_ERROR"))
          .finally(() => --this.inbound);
      } catch {
        this.event("MQTT_MESSAGE_REJECTED");
      }
    });
    client.on("close", () => {
      if (epoch !== this.epoch) return;
      this.ready = false;
      this.pendingAcks.clear();
      this.pendingEventAcks.clear();
      for (const p of this.presences.values()) p.directAt = undefined;
      // Tạo client mới khi nối lại, không phát lại outbox MQTT.js của phiên cũ.
      client.end(true);
      if (!this.stopped) {
        const delay = Math.min(30000, 1000 * 2 ** Math.min(this.failures++, 5));
        this.timer = setTimeout(() => this.start(), delay);
        this.timer.unref();
      }
    });
  }
  private presence(
    device: string,
    boot: string,
    status: "online" | "offline",
    retained: boolean,
    ota?: OtaPresence,
    face?: FacePresence,
    door?: DoorPresence,
  ) {
    const prior = this.presences.get(device);
    if (!prior && this.presences.size >= 1000) return;
    if (status === "offline") {
      if (!prior || prior.boot === boot)
        this.presences.set(device, { boot, status });
    } else if (!retained) {
      // Giới hạn bộ nhớ cả khi broker nhận nhiều mã thiết bị không thuộc registry.
      // Nếu heartbeat trực tiếp mới thiếu face (ví dụ sau rollback về 0.2.2), capability Face bị xóa ngay.
      this.presences.set(device, {
        boot,
        status,
        directAt: this.monotonic(),
        doorOpenedAt: door?.state === "unlocked"
          ? (prior?.boot === boot && prior.door?.open_command_id === door.open_command_id ? prior.doorOpenedAt : undefined) ?? this.now()
          : undefined,
        ota,
        face,
        door,
      });
    } else if (!prior)
      this.presences.set(device, { boot, status, ota, face, door });
  }
  state(device: string) {
    const p = this.presences.get(device);
    const online =
      !!p &&
      p.status === "online" &&
      p.directAt !== undefined &&
      this.monotonic() - p.directAt < 45000 &&
      this.ready &&
      !!this.client?.connected;
    return {
      online,
      boot_id: p?.boot,
      ota: p?.ota,
      face: p?.face,
      door: p?.door,
      doorOpenedAt: p?.doorOpenedAt,
      presence: online
        ? "online"
        : p?.status === "offline"
          ? "offline"
          : p?.directAt !== undefined
            ? "stale"
            : "unconfirmed",
    };
  }
  private async active(device: string) {
    const d = await this.store.get(device);
    return !!d && d.status === "active" && !!d.paired && !!d.token_hash;
  }
  async create(device: string, request: string, input: unknown) {
    const content = mqttText(input);
    return this.store.transaction(async () => {
      if (!(await this.active(device))) throw new Error("MQTT_KIT_UNCLAIMED");
      const prior = await this.store.displayCommand(device, request);
      if (prior) {
        if (prior.text !== content) throw new Error("ID_CONFLICT");
        return prior;
      }
      const live = this.state(device);
      if (!live.online) throw new Error("MQTT_OFFLINE");
      if (live.ota?.ota_state === "busy") throw new Error("OTA_BUSY");
      const counts = await this.store.query(
        `SELECT COUNT(*) AS total,
        SUM(device_id=?) AS per_device FROM device_commands
        WHERE status IN ('pending','sent') AND expires_at>?`,
        [device, new Date(this.now())],
      );
      if (
        Number(counts[0]?.total) >= 256 ||
        Number(counts[0]?.per_device) >= 64
      )
        throw new Error("QUEUE_FULL");
      const issued = Math.floor(this.now() / 1000) * 1000;
      await this.store.query(
        `INSERT INTO device_commands(device_id,request_id,command_type,display_text,status,created_at,expires_at)
        VALUES(?,?,'display_text',?,'pending',?,?)`,
        [device, request, content, new Date(issued), new Date(issued + 10000)],
      );
      const id = (
        await this.store.query(
          "SELECT id FROM device_commands WHERE device_id=? AND request_id=?",
          [device, request],
        )
      )[0]!.id;
      const payload = JSON.stringify({
        v: 1,
        device_id: device,
        command_id: id,
        type: "display.set",
        target_boot_id: live.boot_id,
        issued_at: stamp(issued),
        expires_at: stamp(issued + 10000),
        payload: { text: content },
      });
      if (Buffer.byteLength(payload) > 1024)
        throw new Error("MQTT_PAYLOAD_TOO_LARGE");
      await this.store.query(
        "INSERT INTO mqtt_command_outbox(command_id,target_boot_id,payload) VALUES(?,?,?)",
        [id, live.boot_id, payload],
      );
      return (await this.store.displayCommand(device, request))!;
    });
  }
  async revoke(device: string) {
    await this.ota?.reset(device);
    await this.face?.revokeDevice(device);
    // Cùng transaction thu hồi claim: lệnh cũ không sống lại khi kit được ghép nối lại.
    await this.store.query(
      `UPDATE device_commands c JOIN mqtt_command_outbox o ON o.command_id=c.id
      SET c.status='failed',c.error_code='REVOKED',c.acknowledged_at=NULL
      WHERE c.device_id=? AND c.status IN ('pending','sent')`,
      [device],
    );
  }
  async expire() {
    await this.store.query(
      `UPDATE device_commands c JOIN mqtt_command_outbox o ON o.command_id=c.id
      SET c.status='expired',c.error_code=NULL,c.acknowledged_at=NULL
      WHERE c.status IN ('pending','sent') AND c.expires_at<=?`,
      [new Date(this.now())],
    );
  }
  async dispatch() {
    await this.expire();
    await this.ota?.expire();
    await this.face?.expire();
    await this.door?.expire();
    if (
      [...this.pendingAcks.values()].some(
        (deadline) => this.now() >= deadline,
      ) ||
      [...this.pendingEventAcks.values()].some(
        ({ deadline }) => this.now() >= deadline,
      )
    ) {
      // MQTT 3.1.1 không có message expiry; bỏ client để giải phóng outbox chưa ACK.
      this.event("MQTT_PUBACK_TIMEOUT");
      this.ready = false;
      this.client?.end(true);
      this.pendingAcks.clear();
      this.pendingEventAcks.clear();
      return;
    }
    if (!this.ready || !this.client?.connected) return;
    await this.dispatchOta();
    await this.dispatchFace();
    const rows = await this.store.query(
      `SELECT c.id,c.device_id,o.target_boot_id,CAST(o.payload AS CHAR) AS payload
      FROM device_commands c JOIN mqtt_command_outbox o ON o.command_id=c.id
      WHERE c.status='pending' AND c.expires_at>? AND o.dispatched_at IS NULL
      ORDER BY c.created_at,c.id LIMIT 32`,
      [new Date(this.now())],
    );
    for (const row of rows) {
      const live = this.state(row.device_id);
      if (!live.online || live.boot_id !== row.target_boot_id) continue;
      if (!(await this.active(row.device_id))) continue;
      await this.store.query(
        `UPDATE mqtt_command_outbox SET dispatched_at=? WHERE command_id=? AND dispatched_at IS NULL`,
        [new Date(this.now()), row.id],
      );
      // Kiểm tra lại sau SQL await; publish một lần, không tự replay lệnh đã phát.
      const fresh = this.state(row.device_id);
      const deadline = Date.parse(JSON.parse(row.payload).expires_at);
      if (
        !fresh.online ||
        fresh.boot_id !== row.target_boot_id ||
        this.now() >= deadline
      )
        continue;
      const client = this.client!;
      const epoch = this.epoch;
      this.pendingAcks.set(row.id, deadline);
      client.publish(
        `door/v1/devices/${row.device_id}/commands`,
        row.payload,
        { qos: 1, retain: false },
        (error) => {
          this.pendingAcks.delete(row.id);
          if (this.stopped || epoch !== this.epoch) return;
          void this.enqueue(async () => {
            await this.expire();
            if (error) {
              this.event("MQTT_PUBLISH_FAILED");
              return;
            }
            await this.store.query(
              "UPDATE mqtt_command_outbox SET broker_acked_at=? WHERE command_id=?",
              [new Date(this.now()), row.id],
            );
            await this.store.query(
              `UPDATE device_commands SET status=IF(status='pending','sent',status),sent_at=COALESCE(sent_at,?)
            WHERE id=?`,
              [new Date(this.now()), row.id],
            );
          }).catch(() => this.event("MQTT_STORAGE_ERROR"));
        },
      );
    }
  }
  private async dispatchOta() {
    const ota = this.ota;
    if (!ota) return;
    for (const row of await ota.pending()) {
      const eligible = () => {
        const live = this.state(row.device_id);
        return (
          live.online &&
          live.boot_id === row.boot_id &&
          live.ota?.ota_state === "ready" &&
          this.now() <
            Date.parse(String(row.command_expires_at).replace(" ", "T") + "Z")
        );
      };
      if (!eligible() || !(await this.active(row.device_id)) || !eligible())
        continue;
      const payload = await ota.dispatch(row);
      if (!payload) continue;
      const client = this.client;
      if (!client || !eligible()) continue;
      const epoch = this.epoch;
      this.pendingAcks.set(row.id, this.now() + 10000);
      client.publish(
        `door/v1/devices/${row.device_id}/commands`,
        payload,
        { qos: 1, retain: false },
        (error) => {
          this.pendingAcks.delete(row.id);
          if (error || epoch !== this.epoch || this.stopped) return;
          void this.enqueue(() => ota.sent(row.id)).catch(() =>
            this.event("MQTT_STORAGE_ERROR"),
          );
        },
      );
    }
  }
  // Lý do không được gửi door.unlock lúc này (null = được gửi). Đồng bộ, chỉ đọc presence trong RAM.
  doorBlock(device: string, boot: string, expires: number, action = "face") {
    const live = this.state(device);
    if (!this.client || !live.online) return "MQTT_OFFLINE";
    if (live.boot_id !== boot) return "BOOT_MISMATCH";
    if (this.now() >= expires) return "COMMAND_EXPIRED";
    if (live.door?.proto_v !== 2) return "DOOR_FIRMWARE_REQUIRED";
    if (!live.door.enabled) return "DOOR_DISABLED";
    if (action === "lock") return null;
    if (action === "face" && live.door.state !== "locked") return "DOOR_BUSY";
    if (live.ota?.ota_state === "busy") return "OTA_BUSY";
    if (live.ota?.ota_state === "pending_verify") return "OTA_PENDING_VERIFY";
    return null;
  }

  // Trả lý do từ chối, hoặc null khi đã giao lệnh cho client MQTT.
  publishDoor(
    device: string,
    id: string,
    boot: string,
    expires: number,
    payload: string,
    action: "lock" | "unlock",
  ) {
    const blocked = this.doorBlock(device, boot, expires, action);
    if (blocked) return blocked;
    const client = this.client!;
    const now = this.now();
    const epoch = this.epoch;
    this.pendingAcks.set(id, now + 10000);
    client.publish(
      `door/v1/devices/${device}/commands`,
      payload,
      { qos: 1, retain: false },
      (error) => {
        this.pendingAcks.delete(id);
        if (epoch !== this.epoch || this.stopped) return;
        // Không biết kit đã nhận hay chưa: giữ lệnh pending để hết hạn thành unconfirmed
        // và kết quả đến muộn vẫn đối soát được; chỉ ghi nhận lỗi, không suy đoán cửa đã đóng.
        if (error) return this.event("DOOR_PUBLISH_FAILED", device);
        void this.enqueue(async () => this.door?.markSent(id)).catch(() =>
          this.event("MQTT_STORAGE_ERROR"),
        );
      },
    );
    return null;
  }

  private async dispatchFace() {
    const face = this.face;
    if (!face) return;
    for (const row of await face.pendingForDispatch()) {
      // Kiểm tra lại ownership (device_owners & device_users) ngay trước khi gửi MQTT.
      if (!(await face.checkDispatchOwnership(row))) {
        await face.markOwnerRevoked(row.id);
        continue;
      }
      const eligible = () => {
        const live = this.state(row.device_id);
        return (
          live.online &&
          live.boot_id === row.target_boot_id &&
          !!live.face &&
          this.now() <
            Date.parse(String(row.command_expires_at).replace(" ", "T") + "Z")
        );
      };
      if (!eligible() || !(await this.active(row.device_id)) || !eligible())
        continue;
      const payload = await face.prepareDispatchPayload(row);
      const client = this.client;
      if (!payload || !client || !eligible()) continue;
      const epoch = this.epoch;
      this.pendingAcks.set(row.id, this.now() + 10000);
      client.publish(
        `door/v1/devices/${row.device_id}/commands`,
        payload,
        { qos: 1, retain: false },
        (error) => {
          this.pendingAcks.delete(row.id);
          if (error || epoch !== this.epoch || this.stopped) return;
          void this.enqueue(() => face.markSent(row.id)).catch(() =>
            this.event("MQTT_STORAGE_ERROR"),
          );
        },
      );
    }
  }
  close() {
    this.stopped = true;
    this.ready = false;
    ++this.epoch;
    if (this.timer) clearTimeout(this.timer);
    this.client?.end(true);
    this.presences.clear();
    this.pendingAcks.clear();
    this.pendingEventAcks.clear();
  }
}

import { randomUUID } from "node:crypto";
import { identifier, record } from "./protocol.ts";
import {
  type parseDoorResult,
  stamp,
} from "./mqtt-protocol.ts";
import { activeOtaStates } from "./ota.ts";
import { type AutoUnlockFacts, autoUnlockDeny, eventStale, permissionDeny } from "./auto-unlock.ts";
import type { FaceRecognitionEvent } from "./mqtt-protocol.ts";
import type { MqttBackend } from "./mqtt-backend.ts";
import type { Store } from "./store.ts";

const activeStates = "'pending','sent'";
// MariaDB trả DATETIME dạng "YYYY-MM-DD HH:MM:SS.mmm" theo UTC (dateStrings).
const utc = (v: string) => Date.parse(v.replace(" ", "T") + "Z");
const commandTtl = 10000;
const resultGrace = 10000;
// Giao thức gửi command_expires_at theo giây và firmware từ chối khi time() >= hạn: làm tròn xuống
// để lệnh không bao giờ sống quá deadline (hạn quyền).
const commandExpiry = (issued: number, deadline = Infinity) =>
  Math.floor(Math.min(issued + commandTtl, deadline) / 1000) * 1000;

// Phần presence trong bộ nhớ của kiểm tra kho mặt: đồng bộ, nên chạy lại được ngay trước publish.
const liveFaceTrusted = (
  live: ReturnType<MqttBackend["state"]> | undefined,
  epoch: number,
  generation: number,
) =>
  live?.face?.health === "healthy" &&
  live.face.epoch === epoch &&
  live.face.generation === generation;

export class DoorService {
  private simulations = new Map<string, { boot: string; openedAt: number }>();

  constructor(
    private store: Store,
    private now: () => number,
  ) {}

  private requireSchema() {
    if (this.store.schemaVersion < 10) throw new Error("DOOR_SCHEMA_REQUIRED");
  }

  private async blockReason(
    device: string,
    live: ReturnType<MqttBackend["state"]> | undefined,
    action: "unlock" | "lock" = "unlock",
  ) {
    const kit = await this.store.get(device);
    if (!kit || kit.status !== "active" || !kit.paired || !kit.token_hash)
      return "MQTT_KIT_UNCLAIMED";
    if (!live?.online || !live.boot_id) return "MQTT_OFFLINE";
    if (live.door && live.door.proto_v !== 2) return "DOOR_FIRMWARE_REQUIRED";
    if (!live.door?.enabled) return "DOOR_DISABLED";

    const now = new Date(this.now());
    if (
      action === "unlock" && (live.ota?.ota_state === "busy" ||
      (
        await this.store.query(
          `SELECT 1 FROM ota_jobs WHERE device_id=? AND status IN (${activeOtaStates}) AND expires_at>?
       AND (status NOT IN ('pending','sent') OR command_expires_at>? OR download_used_at IS NOT NULL)
       LIMIT 1`,
          [device, now, now],
        )
      ).length)
    )
      return "OTA_BUSY";
    if (action === "unlock" && live.ota?.ota_state === "pending_verify") return "OTA_PENDING_VERIFY";

    if (
      (
        await this.store.query(
          `SELECT 1 FROM door_commands WHERE device_id=? AND status IN (${activeStates}) AND result_expires_at>? LIMIT 1`,
          [device, now],
        )
      ).length
    )
      return "DOOR_BUSY";

    const [rate] = await this.store.query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM door_commands WHERE device_id=? AND action=? AND issued_at>=?",
      [device, action, new Date(this.now() - 60000)],
    );
    return rate && rate.n < 6 ? null : "DOOR_RATE_LIMITED";
  }

  async command(
    account: string,
    device: string,
    action: "unlock" | "lock",
    body: unknown,
    mqtt?: MqttBackend,
  ) {
    identifier(device);
    const command = await this.store.transaction(async () => {
      await this.store.requireOwner(account, device);
      this.requireSchema();
      const input = record(body);
      if ("duration_ms" in input) throw new Error("DOOR_DURATION_INVALID");
      if (action === "unlock" && input.confirm !== "MO-CUA")
        throw new Error("DOOR_CONFIRMATION_REQUIRED");
      if (Object.keys(input).length !== (action === "lock" ? 0 : 1))
        throw new Error("INVALID_REQUEST");
      const live = mqtt?.state(device);
      const blocked = await this.blockReason(device, live, action);
      if (action === "lock" && blocked === "DOOR_DISABLED" && live?.door?.enabled === false &&
          this.simulations.get(device)?.boot === live.boot_id) {
        this.simulations.delete(device);
        return null;
      }
      if (blocked) throw new Error(blocked);
      if (!live?.boot_id) throw new Error("MQTT_OFFLINE");

      return this.insertCommand(device, live.boot_id, action, { account });
    });

    if (!command) return { status: "completed", simulation: true };
    const refused = await this.publish(device, command, mqtt);
    if (refused) throw new Error(refused);
    const { id } = command;
    return { id, status: "pending" as const, action };
  }

  // Ghi door_commands rồi trả dữ liệu cần publish; chạy trong transaction của caller.
  private async insertCommand(
    device: string,
    boot: string,
    action: "unlock" | "lock",
    source: { account: string } | { faceEvent: string },
    deadline?: number,
  ) {
    const id = randomUUID();
    const issued = this.now();
    const expires = commandExpiry(Math.floor(issued / 1000) * 1000, deadline);
    const auto = "faceEvent" in source;
    await this.store.query(
      `INSERT INTO door_commands
       (id,device_id,account_id,target_boot_id,action,issued_at,command_expires_at,result_expires_at${auto ? ",trigger_source,face_event_id" : ""})
       VALUES(?,?,?,?,?,?,?,?${auto ? ",'face_auto',?" : ""})`,
      [
        id,
        device,
        auto ? null : source.account,
        boot,
        action,
        new Date(issued),
        new Date(expires),
        new Date(expires + resultGrace),
        ...(auto ? [source.faceEvent] : []),
      ],
    );
    // Lệnh thủ công publish ngay sau COMMIT nên ghi trong transaction (lỗi DB thì rollback cả lệnh).
    // Lệnh tự động chỉ ghi khi đã qua kiểm tra lại trong dispatchFaceCommand.
    if (!auto)
      await this.store.query(
        "UPDATE door_commands SET dispatched_at=? WHERE id=?",
        [new Date(this.now()), id],
      );
    return {
      id,
      boot,
      action,
      issued,
      expires,
      faceEvent: auto ? source.faceEvent : undefined,
    };
  }

  // Sau COMMIT: publish lệnh cửa, trả null khi đã giao cho MQTT. Bị từ chối thì đánh failed
  // với đúng lý do (OTA, cửa bận, khởi động lại...) để không treo DOOR_BUSY và lịch sử không sai.
  private async publish(
    device: string,
    command: Awaited<ReturnType<DoorService["insertCommand"]>>,
    mqtt?: MqttBackend,
  ) {
    const { id, boot, action, issued, expires } = command;
    const payload = JSON.stringify({
      v: 1,
      device_id: device,
      command_id: id,
      type: "door." + action,
      target_boot_id: boot,
      issued_at: stamp(issued),
      command_expires_at: stamp(expires),
      payload: {
        ...(command.faceEvent && mqtt?.state(device).face?.access_notice === 1
          ? { face_event_id: command.faceEvent }
          : {}),
      },
    });
    const refused = mqtt
      ? mqtt.publishDoor(device, id, boot, expires, payload, action)
      : "MQTT_OFFLINE";
    if (refused) await this.fail(id, refused);
    return refused;
  }

  // Chỉ dùng khi chắc chắn lệnh chưa giao cho MQTT.
  private fail(id: string, reason: string) {
    return this.store.query(
      "UPDATE door_commands SET status='failed',error_code=?,dispatched_at=NULL,finished_at=? WHERE id=? AND status='pending'",
      [reason, new Date(this.now()), id],
    );
  }

  private requireAutoSchema() {
    if (this.store.schemaVersion < 10)
      throw new Error("DOOR_AUTO_SCHEMA_REQUIRED");
  }

  private async readSettings(device: string) {
    const [row] = await this.store.query<{
      auto_unlock_enabled: number;
    }>(
      "SELECT auto_unlock_enabled FROM device_door_settings WHERE device_id=?",
      [device],
    );
    return {
      auto_unlock_enabled: row?.auto_unlock_enabled === 1,
    };
  }

  async settings(account: string, device: string) {
    identifier(device);
    await this.store.requireOwner(account, device);
    this.requireAutoSchema();
    return this.readSettings(device);
  }

  async updateSettings(account: string, device: string, body: unknown) {
    identifier(device);
    const input = record(body);
    const enabled = input.auto_unlock_enabled;
    return this.store.transaction(async () => {
      await this.store.requireOwner(account, device);
      this.requireAutoSchema();
      if (typeof enabled !== "boolean" || Object.keys(input).length !== 1)
        throw new Error("INVALID_REQUEST");
      // Không dùng ON DUPLICATE KEY: MariaDB đòi quyền UPDATE cả cột khóa.
      const [current] = await this.store.query(
        "SELECT auto_unlock_enabled FROM device_door_settings WHERE device_id=? FOR UPDATE",
        [device],
      );
      await this.store.query(
        current
          ? "UPDATE device_door_settings SET auto_unlock_enabled=?,updated_by_account_id=? WHERE device_id=?"
          : "INSERT INTO device_door_settings(auto_unlock_enabled,updated_by_account_id,device_id) VALUES(?,?,?)",
        [Number(enabled), account, device],
      );
      return this.readSettings(device);
    });
  }

  async permissions(account: string, device: string) {
    identifier(device);
    await this.store.requireOwner(account, device);
    this.requireAutoSchema();
    const rows = await this.store.query<{
      user_id: string;
      display_name: string;
      user_status: string;
      status: string | null;
      valid_from: string | null;
      valid_until: string | null;
    }>(
      `SELECT du.user_id,u.display_name,IF(du.status='active' AND u.status='active','active','disabled') AS user_status,
              p.status,p.valid_from,p.valid_until
       FROM device_users du JOIN users u ON u.id=du.user_id
       LEFT JOIN access_permissions p ON p.user_id=du.user_id AND p.device_id=du.device_id
       WHERE du.device_id=? ORDER BY u.display_name,du.user_id`,
      [device],
    );
    const now = this.now();
    return rows.map((r) => {
      const from = r.valid_from === null ? null : utc(r.valid_from);
      const until = r.valid_until === null ? null : utc(r.valid_until);
      const state =
        r.status === null
          ? "none"
          : r.status !== "active"
            ? "revoked"
            : (from !== null && now < from) || (until !== null && now >= until)
              ? "expired"
              : "active";
      return {
        user_id: r.user_id,
        display_name: r.display_name,
        user_status: r.user_status,
        permission: state,
        valid_from: from === null ? null : new Date(from).toISOString(),
        valid_until: until === null ? null : new Date(until).toISOString(),
      };
    });
  }

  async setPermission(
    account: string,
    device: string,
    user: string,
    body: unknown,
  ) {
    identifier(device);
    if (!/^[0-9a-f-]{36}$/i.test(user)) throw new Error("USER_NOT_FOUND");
    const { status, valid_from = null, valid_until = null } = record(body);
    const instant = (v: unknown) => {
      if (v === null) return null;
      if (
        typeof v !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(v)
      )
        throw new Error("PERMISSION_WINDOW_INVALID");
      const time = Date.parse(v);
      if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== v.slice(0, 10))
        throw new Error("PERMISSION_WINDOW_INVALID");
      return time;
    };
    if (status !== "active" && status !== "revoked")
      throw new Error("INVALID_REQUEST");
    const from = instant(valid_from);
    const until = instant(valid_until);
    if (from !== null && until !== null && until <= from)
      throw new Error("PERMISSION_WINDOW_INVALID");
    await this.store.transaction(async () => {
      await this.store.requireOwner(account, device);
      this.requireAutoSchema();
      const [member] = await this.store.query(
        "SELECT 1 FROM device_users WHERE device_id=? AND user_id=? FOR UPDATE",
        [device, user],
      );
      if (!member) throw new Error("USER_NOT_FOUND");
      const [exists] = await this.store.query(
        "SELECT 1 FROM access_permissions WHERE user_id=? AND device_id=? FOR UPDATE",
        [user, device],
      );
      const values = [
        status,
        from === null ? null : new Date(from),
        until === null ? null : new Date(until),
        user,
        device,
      ];
      await this.store.query(
        exists
          ? "UPDATE access_permissions SET status=?,valid_from=?,valid_until=? WHERE user_id=? AND device_id=?"
          : "INSERT INTO access_permissions(status,valid_from,valid_until,user_id,device_id) VALUES(?,?,?,?,?)",
        values,
      );
    });
    return (await this.permissions(account, device)).find(
      (p) => p.user_id === user,
    )!;
  }

  // Chạy TRONG transaction ghi face_events của caller: sự kiện, quyết định (access_events) và lệnh
  // cùng COMMIT hoặc cùng ROLLBACK, nên lỗi ghi kiểm toán không để lại sự kiện đã ACK mà thiếu quyết định.
  async decideFaceRecognizedInTx(
    event: FaceRecognitionEvent,
    live: ReturnType<MqttBackend["state"]> | undefined,
  ) {
    if (this.store.schemaVersion < 10 || event.type !== "face.recognized") return null;
    const device = event.device_id;
    const user = event.payload.user_id;
    const [seen] = await this.store.query(
      "SELECT 1 FROM access_events WHERE device_id=? AND face_event_id=? FOR UPDATE",
      [device, event.event_id],
    );
    if (seen) return null;
    // Mốc tạm cho truy vấn OTA/cửa bận/tần suất; quyết định dùng đồng hồ đọc lại sau mọi truy vấn.
    const queriedAt = this.now();
    const settings = await this.readSettings(device);
    const kit = await this.store.get(device);
    const [ota] = await this.store.query(
      `SELECT 1 FROM ota_jobs WHERE device_id=? AND status IN (${activeOtaStates}) AND expires_at>?
       AND (status NOT IN ('pending','sent') OR command_expires_at>? OR download_used_at IS NOT NULL) LIMIT 1`,
      [device, new Date(queriedAt), new Date(queriedAt)],
    );
    const storeTrusted = await this.faceStoreTrusted(
      device,
      event.payload.store_epoch,
      event.payload.generation,
      live,
    );
    const [member] = user
      ? await this.store.query<{ active: number }>(
          `SELECT (du.status='active' AND u.status='active') AS active
           FROM device_users du JOIN users u ON u.id=du.user_id
           WHERE du.device_id=? AND du.user_id=?`,
          [device, user],
        )
      : [];
    const [perm] = user
      ? await this.store.query<{
          status: string;
          valid_from: string | null;
          valid_until: string | null;
        }>(
          "SELECT status,valid_from,valid_until FROM access_permissions WHERE device_id=? AND user_id=?",
          [device, user],
        )
      : [];
    const [busy] = await this.store.query(
      `SELECT 1 FROM door_commands WHERE device_id=? AND status IN (${activeStates}) AND result_expires_at>? LIMIT 1`,
      [device, new Date(queriedAt)],
    );
    const [rate] = await this.store.query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM door_commands WHERE device_id=? AND action='unlock' AND issued_at>=?",
      [device, new Date(queriedAt - 60000)],
    );
    // SQL có thể chậm: hạn quyền và độ mới sự kiện xét theo giờ sau khi đã đọc xong dữ liệu.
    const now = this.now();
    const occurredAt =
      event.timestamp === null ? null : Date.parse(event.timestamp);
    // Kit chỉ kiểm tra hạn lệnh, không biết quyền: lệnh tự động không được sống quá valid_until.
    // Độ mới sự kiện không cắt hạn lệnh (sự kiện đúng 10 giây vẫn hợp lệ), chỉ xét khi quyết định và trước publish.
    const deadline =
      perm?.valid_until == null ? undefined : utc(perm.valid_until);
    const facts: AutoUnlockFacts = {
      now,
      enabled: settings.auto_unlock_enabled,
      occurredAt,
      deviceActive: !!kit && kit.status === "active" && !!kit.paired,
      online: !!live?.online,
      eventBoot: event.boot_id,
      liveBoot: live?.boot_id,
      door: live?.door,
      otaJobActive: !!ota,
      otaState: live?.ota?.ota_state,
      storeTrusted,
      userActive: !!member && !!Number(member.active),
      permission: perm
        ? {
            status: perm.status,
            validFrom: perm.valid_from === null ? null : utc(perm.valid_from),
            validUntil:
              perm.valid_until === null ? null : utc(perm.valid_until),
          }
        : null,
      doorCommandActive: !!busy,
      recentCommands: Number(rate?.n ?? 0),
    };
    let deny = autoUnlockDeny(facts);
    // Sau làm tròn xuống giây, hạn quyền đã qua thì kit chắc chắn từ chối: ghi từ chối luôn.
    if (deny === null && facts.door?.state !== "unlocked" && commandExpiry(Math.floor(now / 1000) * 1000, deadline) <= now)
      deny = "PERMISSION_EXPIRED";
    const command =
      deny === null && facts.door?.state !== "unlocked"
        ? await this.insertCommand(
            device,
            event.boot_id,
            "unlock",
            { faceEvent: event.event_id },
            deadline,
          )
        : null;
    await this.store.query(
      `INSERT INTO access_events(id,device_id,user_id,method,result,occurred_at,face_event_id,door_command_id,deny_reason)
       VALUES(?,?,?,'face',?,?,?,?,?)`,
      [
        randomUUID(),
        device,
        member ? user : null,
        deny === null ? "granted" : "denied",
        event.timestamp === null ? null : new Date(event.timestamp),
        event.event_id,
        command?.id ?? null,
        deny,
      ],
    );
    // Mô phỏng riêng sau khi đã ghi quyết định thật. Không tạo lệnh hay thay đổi quyền.
    if (facts.door?.enabled === false && autoUnlockDeny({
      ...facts, enabled: true, door: { ...facts.door, enabled: true },
    }) === null) {
      return { simulation: { boot: event.boot_id, openedAt: now } };
    }
    return (
      command && {
        ...command,
        user: user!,
        occurredAt: occurredAt!,
        epoch: event.payload.store_epoch,
        generation: event.payload.generation,
      }
    );
  }

  // Kho mặt đáng tin khi presence trực tiếp (bộ nhớ, cập nhật ngay) và device_face_state đều healthy,
  // không rollback/lệnh chưa xác nhận, và khớp cả epoch lẫn generation của sự kiện. Lệch thì từ chối.
  private async faceStoreTrusted(
    device: string,
    epoch: number,
    generation: number,
    live: ReturnType<MqttBackend["state"]> | undefined,
  ) {
    if (!liveFaceTrusted(live, epoch, generation)) return false;
    const [face] = await this.store.query<{
      last_known_epoch: number;
      last_known_generation: number;
      last_health: string;
      rollback: number;
      unconfirmed: number;
    }>(
      `SELECT last_known_epoch,last_known_generation,last_health,
              (rollback_detected_at IS NOT NULL AND rollback_cleared_at IS NULL) AS rollback,
              (SELECT COUNT(*) FROM face_commands c WHERE c.device_id=s.device_id
                AND c.status='unconfirmed' AND c.finished_at IS NULL) AS unconfirmed
       FROM device_face_state s WHERE device_id=?`,
      [device],
    );
    return (
      !!face &&
      face.last_health === "healthy" &&
      !Number(face.rollback) &&
      !Number(face.unconfirmed) &&
      Number(face.last_known_epoch) === epoch &&
      Number(face.last_known_generation) === generation
    );
  }

  // Sau COMMIT, ngay trước publish: đọc lại quyền, kho mặt và đồng hồ. Không còn hợp lệ thì kết thúc lệnh
  // (failed + lý do) để không phát muộn và không treo DOOR_BUSY.
  async dispatchFaceCommand(
    device: string,
    command: NonNullable<Awaited<ReturnType<DoorService["decideFaceRecognizedInTx"]>>>,
    mqtt?: MqttBackend,
  ) {
    if (command.simulation) {
      if (this.simulations.get(device)?.boot !== command.simulation.boot)
        this.simulations.set(device, command.simulation);
      return;
    }
    try {
      return await this.recheckAndPublish(device, command, mqtt);
    } catch (error) {
      // Ném ra nghĩa là publishDoor chưa giao lệnh: chắc chắn chưa gửi, đánh failed ngay.
      // DB vẫn lỗi thì expire() kết luận failed vì dispatched_at còn NULL.
      await this.fail(command.id, "DISPATCH_ERROR").catch(() => {});
      throw error;
    }
  }

  private async recheckAndPublish(
    device: string,
    command: Extract<Awaited<ReturnType<DoorService["decideFaceRecognizedInTx"]>>, { id: string }>,
    mqtt?: MqttBackend,
  ) {
    const [perm] = await this.store.query<{
      status: string;
      valid_from: string | null;
      valid_until: string | null;
    }>(
      "SELECT status,valid_from,valid_until FROM access_permissions WHERE device_id=? AND user_id=?",
      [device, command.user],
    );
    const trusted = await this.faceStoreTrusted(
      device,
      command.epoch,
      command.generation,
      mqtt?.state(device),
    );
    const validUntil = perm?.valid_until == null ? null : utc(perm.valid_until);
    const permission = perm
      ? {
          status: perm.status,
          validFrom: perm.valid_from === null ? null : utc(perm.valid_from),
          validUntil,
        }
      : null;
    // Đồng bộ: chỉ đọc đồng hồ, quyền đã đọc và presence trong RAM, nên chạy lại được sau await cuối.
    const recheck = (now: number) =>
      // Kết nối, boot, ngõ ra và OTA trước: kit mất kết nối thì ghi MQTT_OFFLINE, không ghi nhầm do kho mặt.
      (mqtt
        ? mqtt.doorBlock(device, command.boot, command.expires)
        : "MQTT_OFFLINE") ??
      permissionDeny(permission, now) ??
      // valid_until bị rút ngắn sau khi quyết định: hạn lệnh đã tính theo mốc cũ, không phát.
      (validUntil !== null && validUntil < command.expires
        ? "PERMISSION_EXPIRED"
        : null) ??
      (trusted &&
      liveFaceTrusted(mqtt?.state(device), command.epoch, command.generation)
        ? null
        : "FACE_STORE_UNTRUSTED") ??
      (eventStale(command.occurredAt, now) ? "EVENT_STALE" : null);
    let now = this.now();
    let reason = recheck(now);
    if (reason === null) {
      // Ghi trước publishDoor vì markSent (callback broker) yêu cầu dispatched_at; broker từ chối thì publish xóa lại.
      await this.store.query(
        "UPDATE door_commands SET dispatched_at=? WHERE id=?",
        [new Date(now), command.id],
      );
      // Presence và đồng hồ có thể đổi trong lần chờ ghi trên: xét lại, giữa đây và publish không còn await.
      now = this.now();
      reason = recheck(now);
      if (reason === null) return this.publish(device, command, mqtt);
    }
    await this.fail(command.id, reason);
    return reason;
  }

  async history(
    account: string,
    device: string,
    limit: unknown,
    mqtt?: MqttBackend,
    offset: unknown = "0",
  ) {
    identifier(device);
    await this.store.requireOwner(account, device);
    this.requireSchema();
    if (
      limit !== undefined &&
      (typeof limit !== "string" || !/^[1-9]\d?$|^100$/.test(limit))
    )
      throw new Error("INVALID_REQUEST");
    if (typeof offset !== "string" || !/^\d{1,6}$/.test(offset) || Number(offset) > 100000)
      throw new Error("INVALID_REQUEST");
    const size = Number(limit ?? 20);
    await this.expire(device);
    const blocked = await this.blockReason(device, mqtt?.state(device));
    const commands = await this.store.query(
      `SELECT id,device_id,account_id,target_boot_id,action,duration_ms,status,error_code,issued_at,
        command_expires_at,result_expires_at,dispatched_at,triggered_at,finished_at,trigger_source
       FROM door_commands WHERE device_id=? ORDER BY issued_at DESC,id LIMIT ? OFFSET ?`,
      [device, size + 1, Number(offset)],
    );
    // Thời gian chờ luôn tính theo lệnh vừa hoàn tất, kể cả khi xem trang cũ.
    const coolingDown = !blocked && (await this.store.query(
      "SELECT 1 FROM door_commands WHERE device_id=? AND action='lock' AND status='completed' AND finished_at>? LIMIT 1",
      [device, new Date(this.now() - 2000)],
    )).length > 0;
    const live = mqtt?.state(device);
    const last = this.simulations.get(device);
    const simulation = live?.online && live.door?.enabled === false && last && last.boot === live.boot_id
      ? { opened_at: new Date(last.openedAt).toISOString() }
      : null;
    const since = live?.online ? live.doorOpenedAt : undefined;
    const openId = live?.door?.open_command_id;
    const [opened] = !openId || since === undefined ? [] : await this.store.query(
      `SELECT d.trigger_source,a.username,d.issued_at FROM door_commands d LEFT JOIN admin_accounts a ON a.id=d.account_id
       WHERE d.device_id=? AND d.target_boot_id=? AND d.action='unlock' AND d.id=? AND d.dispatched_at IS NOT NULL`,
      [device, live?.boot_id, openId],
    );
    return {
      opened_at: since === undefined ? null : new Date(opened ? utc(opened.issued_at) : since).toISOString(),
      opened_by: opened?.trigger_source === "face_auto" ? "khuôn mặt" : opened?.username ?? null,
      lock_block_reason: simulation ? null : await this.blockReason(device, live, "lock"),
      simulation,
      commands: commands.slice(0, size),
      has_more: commands.length > size,
      block_reason: blocked ?? (coolingDown ? "DOOR_COOLDOWN" : null),
    };
  }

  async expire(device?: string) {
    if (this.store.schemaVersion < 10) return;
    const now = new Date(this.now());
    await this.store.query(
      // dispatched_at NULL: lệnh chưa từng giao cho MQTT (lỗi trước publish), nên là failed chứ không phải unconfirmed.
      `UPDATE door_commands SET finished_at=?,
         status=IF(dispatched_at IS NULL,'failed','unconfirmed'),
         error_code=IF(dispatched_at IS NULL,COALESCE(error_code,'DISPATCH_ERROR'),error_code)
       WHERE status IN (${activeStates}) AND result_expires_at<=?
       ${device === undefined ? "" : "AND device_id=?"}`,
      device === undefined ? [now, now] : [now, now, device],
    );
  }

  async markSent(id: string) {
    await this.store.query(
      "UPDATE door_commands SET status='sent' WHERE id=? AND status='pending' AND dispatched_at IS NOT NULL",
      [id],
    );
  }

  async handleResult(
    device: string,
    result: ReturnType<typeof parseDoorResult>,
  ) {
    if (this.store.schemaVersion < 10) return;
    const now = new Date(this.now());
    await this.store.query(
      `UPDATE door_commands SET status=?,error_code=?,finished_at=?,
         triggered_at=IF(?='triggered',?,NULL)
       WHERE id=? AND device_id=? AND target_boot_id=? AND action=? AND dispatched_at IS NOT NULL
         AND status IN ('pending','sent','unconfirmed')`,
      [result.status, result.error, now, result.status, now, result.commandId, device, result.bootId, result.action],
    );
  }
}

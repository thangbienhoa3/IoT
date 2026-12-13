import { MqttBackend } from "./mqtt-backend.ts";
import type { MqttConfig } from "./mqtt-config.ts";
import { AccessService } from "./access.ts";
import { DoorService } from "./door.ts";
import { FaceService } from "./face.ts";
import { randomInt } from "node:crypto";
import { Store, type Command } from "./store.ts";
import { hash, secret, identifier, text, record, VERSION } from "./protocol.ts";
import type { WebSocket, RawData } from "ws";
interface Connection {
  socket: WebSocket;
  session: string;
  seen: number;
  boot: string;
}
interface Pending {
  connection: Connection;
  timer: ReturnType<typeof setTimeout>;
}
export class KitService {
  readonly connections = new Map<string, Connection>();
  readonly pending = new Map<string, Pending>();
  readonly events: { at: number; device_id: string | null; event: string }[] =
    [];
  private tail: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private readonly sockets = new Set<WebSocket>();
  private readonly helloTimers = new Set<ReturnType<typeof setTimeout>>();
  constructor(
    readonly store: Store,
    readonly now = Date.now,
    readonly commandMs = 5000,
    mqttConfig?: MqttConfig,
    monotonic?: () => number,
  ) {
    this.face = new FaceService(store, now, (deviceId, event) =>
      this.event(deviceId, event),
    );
    this.door = new DoorService(store, now);
    this.access = new AccessService(store, now);
    if (mqttConfig) {
      this.mqtt = new MqttBackend(
        store,
        mqttConfig,
        (op) => this.run(op),
        (event, device) => this.event(device ?? null, event),
        now,
        monotonic,
      );
      this.mqtt.face = this.face;
      this.mqtt.door = this.door;
      this.mqtt.start();
    }
  }
  readonly mqtt?: MqttBackend;
  readonly face: FaceService;
  readonly door: DoorService;
  readonly access: AccessService;
  // One process owns this database (Store holds a session advisory lock).
  // Serialize complete operations, including WS frames/timers, across SQL awaits.
  run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(new Error("SERVER_STOPPED"));
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
  private background(operation: () => Promise<unknown>, socket?: WebSocket) {
    if (this.stopped) return;
    void this.run(operation).catch(() => {
      socket?.close(1011, "STORAGE_ERROR");
      this.event(null, "STORAGE_ERROR");
    });
  }
  event(id: string | null, event: string) {
    this.events.push({ at: this.now(), device_id: id, event });
    if (this.events.length > 200) this.events.shift();
  }
  private async issueCode(id: string) {
    const code = String(randomInt(0, 100000000)).padStart(8, "0");
    await this.store.query(
      "UPDATE devices SET code_hash=?, expires=?, attempts=0 WHERE id=?",
      [hash(code), this.now() + 300000, id],
    );
    return code;
  }
  register(input: unknown) {
    return this.run(async () => {
      const body = record(input);
      const id = identifier(body.device_id);
      return this.store.transaction(async () => {
        const prior = await this.store.get(id);
        if (prior?.status === "disabled") throw new Error("DEVICE_DISABLED");
        if (prior?.token_hash) throw new Error("ALREADY_REGISTERED");
        const count = await this.store.query(
          "SELECT count(*) AS n FROM devices WHERE token_hash IS NOT NULL",
        );
        if (Number(count[0]?.n) >= 100) throw new Error("REGISTRY_FULL");
        const token = secret();
        if (prior) {
          await this.store.query(
            "UPDATE devices SET token_hash=?,paired=0,code_hash='',expires=0,attempts=0 WHERE id=?",
            [hash(token), id],
          );
        } else {
          await this.store.query(
            "INSERT INTO devices(id,name,token_hash) VALUES(?,?,?)",
            [id, id, hash(token)],
          );
        }
        const code = await this.issueCode(id);
        this.event(id, "REGISTERED");
        return { device_id: id, token, code, expires_in: 300 };
      });
    });
  }
  private async authenticateNow(id: string, token: string) {
    const device = await this.store.get(id);
    if (
      !device ||
      device.status !== "active" ||
      device.token_hash !== hash(token)
    )
      throw new Error("UNAUTHORIZED");
    return device;
  }
  authenticate(id: string, token: string) {
    return this.run(() => this.authenticateNow(id, token));
  }
  pair(input: unknown, accountId?: string) {
    return this.run(async () => {
      const body = record(input);
      const id = identifier(body.device_id);
      if (accountId !== undefined) await this.store.requireOwner(accountId, id);
      const d = await this.store.get(id);
      if (
        !d ||
        d.status !== "active" ||
        !d.token_hash ||
        d.paired ||
        d.attempts >= 5 ||
        this.now() >= d.expires
      )
        throw new Error("PAIR_UNAVAILABLE");
      if (typeof body.code !== "string" || hash(body.code) !== d.code_hash) {
        await this.store.query(
          "UPDATE devices SET attempts=attempts+1 WHERE id=?",
          [id],
        );
        throw new Error("INVALID_CODE");
      }
      await this.store.query(
        "UPDATE devices SET paired=1,code_hash='' WHERE id=?",
        [id],
      );
      const c = this.connections.get(id);
      if (c) this.send(c, "welcome", { paired: true });
      this.event(id, "PAIRED");
      return { paired: true };
    });
  }
  private send(
    c: Connection,
    type: string,
    extra: Record<string, unknown> = {},
  ) {
    if (c.socket.readyState === 1)
      c.socket.send(
        JSON.stringify({ v: VERSION, type, session_id: c.session, ...extra }),
      );
  }
  attach(id: string, token: string, socket: WebSocket) {
    // Không nhận hai transport điều khiển cùng lúc trong chế độ MQTT.
    if (this.mqtt) {
      socket.close(1008, "MQTT_MODE");
      return;
    }
    // Install listeners synchronously: frames may arrive immediately after upgrade.
    this.sockets.add(socket);
    let c: Connection | undefined;
    const helloTimer = setTimeout(
      () => socket.close(1008, "HELLO_TIMEOUT"),
      5000,
    );
    this.helloTimers.add(helloTimer);
    const clearHello = () => {
      clearTimeout(helloTimer);
      this.helloTimers.delete(helloTimer);
    };
    socket.on("message", (data: RawData, binary: boolean) => {
      this.background(async () => {
        if (socket.readyState !== 1) return;
        let msg: Record<string, unknown>;
        try {
          if (
            binary ||
            (Array.isArray(data)
              ? data.reduce((n, b) => n + b.length, 0)
              : data.byteLength) > 4096
          )
            throw new Error("INVALID_FRAME");
          msg = record(JSON.parse(data.toString()));
          if (msg.v !== VERSION) throw new Error("INVALID_VERSION");
          if (!c) {
            if (msg.type !== "hello") throw new Error("HELLO_REQUIRED");
            identifier(msg.boot_id);
            if (
              typeof msg.firmware !== "string" ||
              msg.firmware.length > 64 ||
              typeof msg.ip !== "string" ||
              msg.ip.length > 64
            )
              throw new Error("INVALID_HELLO");
          } else {
            if (this.connections.get(id) !== c || msg.session_id !== c.session)
              throw new Error("STALE_SESSION");
            if (
              !["heartbeat", "status", "command.result"].includes(
                String(msg.type),
              )
            )
              throw new Error("UNKNOWN_TYPE");
            if (msg.type === "command.result") {
              identifier(msg.request_id);
              if (
                !["received", "display_flushed", "failed"].includes(
                  String(msg.status),
                )
              )
                throw new Error("INVALID_RESULT");
            }
          }
        } catch {
          socket.close(1008, "INVALID_MESSAGE");
          return;
        }
        if (!c) {
          // Recheck after upgrade in case revoke ran before hello was processed.
          const d = await this.authenticateNow(id, token);
          const old = this.connections.get(id);
          if (old) {
            await this.disconnect(id, old);
            old.socket.close(1000, "REPLACED");
          }
          const next: Connection = {
            socket,
            session: secret(),
            seen: this.now(),
            boot: String(msg.boot_id),
          };
          await this.store.query(
            "UPDATE devices SET firmware=?,ip=?,last_seen_at=? WHERE id=?",
            [msg.firmware, msg.ip, new Date(this.now()), id],
          );
          const code = d.paired ? undefined : await this.issueCode(id);
          if (socket.readyState !== 1) return;
          c = next;
          clearHello();
          this.connections.set(id, c);
          this.send(c, "welcome", { paired: !!d.paired, code });
          this.event(id, d.paired ? "ONLINE" : "WAIT_PAIRING");
          return;
        }
        if (msg.type === "heartbeat" || msg.type === "status") {
          const seen = this.now();
          await this.store.query(
            "UPDATE devices SET last_seen_at=? WHERE id=?",
            [new Date(seen), id],
          );
          c.seen = seen;
          this.send(c, "heartbeat");
        } else {
          const request = String(msg.request_id);
          const key = `${id}:${request}`;
          const p = this.pending.get(key);
          if (!p || p.connection !== c) return;
          const status = String(msg.status);
          await this.store.updateDisplay(id, request, status);
          if (status !== "received") {
            clearTimeout(p.timer);
            this.pending.delete(key);
          }
        }
      }, socket);
    });
    socket.on("close", () => {
      clearHello();
      this.sockets.delete(socket);
      this.background(async () => {
        if (c) await this.disconnect(id, c);
      });
    });
    socket.on("error", () => socket.close());
  }
  private async disconnect(id: string, c: Connection) {
    if (this.connections.get(id) !== c) return;
    this.connections.delete(id);
    this.event(id, "OFFLINE");
    for (const [key, p] of this.pending) {
      if (p.connection !== c) continue;
      clearTimeout(p.timer);
      this.pending.delete(key);
      await this.store.updateDisplay(
        id,
        key.slice(id.length + 1),
        "disconnected",
      );
    }
  }
  revoke(id: string, accountId?: string) {
    return this.run(async () => {
      identifier(id);
      if (accountId !== undefined) await this.store.requireOwner(accountId, id);
      await this.mqtt?.ota?.assertResetAllowed(id);
      await this.store.transaction(async () => {
        await this.store.query(
          "UPDATE devices SET token_hash=NULL,paired=0,code_hash='',expires=0,attempts=0 WHERE id=?",
          [id],
        );
        if (this.mqtt) await this.mqtt.revoke(id);
      });
      const c = this.connections.get(id);
      if (c) {
        c.socket.close(1008, "REVOKED");
        await this.disconnect(id, c);
      }
      this.event(id, "REGISTRATION_REMOVED");
      return { removed: true };
    });
  }
  sweep() {
    return this.run(async () => {
      if (this.mqtt) await this.mqtt.dispatch();
      for (const [id, c] of this.connections) {
        const d = await this.store.get(id);
        if (
          this.now() - c.seen >= 30000 ||
          !d ||
          d.status !== "active" ||
          !d.token_hash ||
          (!d.paired && this.now() >= d.expires)
        ) {
          c.socket.close(1000, "HEARTBEAT_TIMEOUT");
          await this.disconnect(id, c);
        }
      }
    });
  }
  private async listNow(accountId?: string) {
    const devices = await this.store.query(
      `SELECT id,name,status,paired,firmware,ip,
      COALESCE(TIMESTAMPDIFF(MICROSECOND,'1970-01-01',last_seen_at) DIV 1000,0) AS last_seen
      FROM devices WHERE token_hash IS NOT NULL
      ${accountId === undefined ? "" : "AND EXISTS(SELECT 1 FROM device_owners o WHERE o.device_id=devices.id AND o.account_id=?)"}
      ORDER BY id`,
      accountId === undefined ? [] : [accountId],
    );
    const faceSummaries = await this.face.deviceFaceSummaryMap(
      devices.map((d) => String(d.id)),
    );
    return devices.map((d) => {
      const id = String(d.id);
      const connection = this.connections.get(id);
      const live = this.mqtt?.state(id);
      const boot = this.mqtt ? live?.boot_id : connection?.boot;
      let presence: "online" | "stale" | "offline" = "offline";
      if (d.status === "active" && d.paired) {
        if (this.mqtt) {
          if (live?.presence === "online" || live?.presence === "stale")
            presence = live.presence;
        } else if (connection?.socket.readyState === 1) {
          presence = this.now() - connection.seen < 30000 ? "online" : "stale";
        }
      }
      const faceState = faceSummaries.get(id) ?? null;
      return {
        ...d,
        transport: this.mqtt ? "mqtt" : "ws",
        boot_id: boot ?? null,
        ...(live?.ota ?? {}),
        face_supported: !!(
          presence === "online" && live?.face
        ),
        face: live?.face ?? null,
        door: live?.door ?? null,
        face_state: faceState,
        presence,
        online: presence === "online",
      };
    });
  }
  list() {
    return this.run(() => this.listNow());
  }
  commands() {
    return this.run(() => this.store.displayCommands());
  }
  snapshot(accountId: string) {
    return this.run(async () => {
      const owned = new Set(await this.store.ownedDeviceIds(accountId));
      return {
        devices: await this.listNow(accountId),
        events: this.events.filter(
          (event) => event.device_id !== null && owned.has(event.device_id),
        ),
        commands: await this.store.displayCommands(accountId),
      };
    });
  }
  deviceEvents(id?: string, accountId?: string) {
    return this.run(async () => {
      if (id !== undefined) {
        identifier(id);
        if (accountId !== undefined)
          await this.store.requireOwner(accountId, id);
      }
      return this.store.deviceEvents(id, accountId);
    });
  }
  command(id: string, request: string, accountId?: string) {
    return this.run(async () => {
      identifier(id);
      if (accountId !== undefined) await this.store.requireOwner(accountId, id);
      identifier(request);
      const command = await this.store.displayCommand(id, request);
      if (!command) throw new Error("COMMAND_NOT_FOUND");
      return command;
    });
  }
  display(id: string, input: unknown, accountId?: string) {
    return this.run(async () => {
      identifier(id);
      if (accountId !== undefined) await this.store.requireOwner(accountId, id);
      const body = record(input);
      const request = identifier(body.request_id);
      if (this.mqtt) return this.mqtt.create(id, request, body.text);
      const content = text(body.text);
      const prior = await this.store.displayCommand(id, request);
      if (prior) {
        if (prior.text !== content) throw new Error("ID_CONFLICT");
        return prior;
      }
      const c = this.connections.get(id);
      const d = await this.store.get(id);
      if (
        c?.socket.readyState !== 1 ||
        d?.status !== "active" ||
        !d.token_hash ||
        !d.paired ||
        this.now() - c.seen >= 30000
      )
        throw new Error("OFFLINE");
      if (
        this.pending.size >= 256 ||
        [...this.pending.keys()].filter((k) => k.startsWith(`${id}:`)).length >=
          64
      )
        throw new Error("QUEUE_FULL");
      // Persist before sending; failure/crash must never cause automatic replay.
      await this.store.insertDisplay(
        id,
        request,
        content,
        this.now(),
        this.commandMs,
      );
      const key = `${id}:${request}`;
      const timer = setTimeout(
        () =>
          this.background(async () => {
            const p = this.pending.get(key);
            if (!p || p.timer !== timer) return;
            this.pending.delete(key);
            await this.store.updateDisplay(id, request, "timeout");
          }, c.socket),
        this.commandMs,
      );
      this.pending.set(key, { connection: c, timer });
      this.send(c, "display.set", {
        request_id: request,
        text: content,
        ttl_ms: this.commandMs,
      });
      return (await this.store.displayCommand(id, request))!;
    });
  }
  async close() {
    this.stopped = true;
    this.mqtt?.close();
    await this.tail;
    for (const timer of this.helloTimers) clearTimeout(timer);
    for (const p of this.pending.values()) clearTimeout(p.timer);
    for (const socket of this.sockets) socket.terminate();
    this.pending.clear();
    this.connections.clear();
    this.sockets.clear();
    this.helloTimers.clear();
  }
}

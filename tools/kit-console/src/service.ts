import { randomInt } from "node:crypto";
import { Store, type Device } from "./store.ts";
import { hash, secret, identifier, text, record, VERSION } from "./protocol.ts";
import type { WebSocket } from "ws";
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
  readonly events: { at: number; device_id: string; event: string }[] = [];
  constructor(
    readonly store: Store,
    readonly now = Date.now,
    readonly commandMs = 5000,
  ) {}
  event(id: string, event: string) {
    this.events.push({ at: this.now(), device_id: id, event });
    if (this.events.length > 200) this.events.shift();
  }
  issueCode(id: string) {
    const code = String(randomInt(0, 100000000)).padStart(8, "0");
    this.store.db
      .prepare(
        "UPDATE devices SET code_hash=?, expires=?, attempts=0 WHERE id=?",
      )
      .run(hash(code), this.now() + 300000, id);
    return code;
  }
  register(input: unknown) {
    const body = record(input);
    const id = identifier(body.device_id);
    if (this.store.get(id)) throw new Error("ALREADY_REGISTERED");
    const token = secret();
    this.store.db
      .prepare("INSERT INTO devices VALUES(?,?,0,?,0,0,?,?,0)")
      .run(id, hash(token), "", "", "");
    const code = this.issueCode(id);
    this.event(id, "REGISTERED");
    return { device_id: id, token, code, expires_in: 300 };
  }
  authenticate(id: string, token: string): Device {
    const device = this.store.get(id);
    if (!device || device.token_hash !== hash(token))
      throw new Error("UNAUTHORIZED");
    return device;
  }
  pair(input: unknown) {
    const body = record(input);
    const id = identifier(body.device_id);
    const d = this.store.get(id);
    if (!d || d.paired || d.attempts >= 5 || this.now() >= d.expires)
      throw new Error("PAIR_UNAVAILABLE");
    if (typeof body.code !== "string" || hash(body.code) !== d.code_hash) {
      this.store.db
        .prepare("UPDATE devices SET attempts=attempts+1 WHERE id=?")
        .run(id);
      throw new Error("INVALID_CODE");
    }
    this.store.db
      .prepare("UPDATE devices SET paired=1,code_hash='' WHERE id=?")
      .run(id);
    const c = this.connections.get(id);
    if (c) this.send(c, "welcome", { paired: true });
    this.event(id, "PAIRED");
    return { paired: true };
  }
  send(c: Connection, type: string, extra: Record<string, unknown> = {}) {
    if (c.socket.readyState === 1)
      c.socket.send(
        JSON.stringify({ v: VERSION, type, session_id: c.session, ...extra }),
      );
  }
  attach(id: string, token: string, socket: WebSocket) {
    this.authenticate(id, token);
    let c: Connection | undefined;
    const helloTimer = setTimeout(
      () => socket.close(1008, "HELLO_TIMEOUT"),
      5000,
    );
    socket.on("message", (data, binary) => {
      try {
        if (
          binary ||
          (Array.isArray(data)
            ? data.reduce((n, b) => n + b.length, 0)
            : data.byteLength) > 4096
        )
          throw new Error("INVALID_FRAME");
        const msg = record(JSON.parse(data.toString()));
        if (msg.v !== VERSION) throw new Error("INVALID_VERSION");
        if (!c) {
          if (msg.type !== "hello") throw new Error("HELLO_REQUIRED");
          const boot = identifier(msg.boot_id);
          if (
            typeof msg.firmware !== "string" ||
            msg.firmware.length > 64 ||
            typeof msg.ip !== "string" ||
            msg.ip.length > 64
          )
            throw new Error("INVALID_HELLO");
          const old = this.connections.get(id);
          if (old) {
            this.disconnect(id, old);
            old.socket.close(1000, "REPLACED");
          }
          c = { socket, session: secret(), seen: this.now(), boot };
          clearTimeout(helloTimer);
          this.connections.set(id, c);
          this.store.db
            .prepare(
              "UPDATE devices SET firmware=?,ip=?,last_seen=? WHERE id=?",
            )
            .run(msg.firmware, msg.ip, this.now(), id);
          const d = this.store.get(id)!;
          this.send(c, "welcome", {
            paired: !!d.paired,
            code: d.paired ? undefined : this.issueCode(id),
          });
          this.event(id, d.paired ? "ONLINE" : "WAIT_PAIRING");
          return;
        }
        if (this.connections.get(id) !== c || msg.session_id !== c.session)
          throw new Error("STALE_SESSION");
        if (msg.type === "heartbeat" || msg.type === "status") {
          c.seen = this.now();
          this.store.db
            .prepare("UPDATE devices SET last_seen=? WHERE id=?")
            .run(c.seen, id);
          this.send(c, "heartbeat");
        } else if (msg.type === "command.result") {
          const request = identifier(msg.request_id);
          const key = `${id}:${request}`;
          const p = this.pending.get(key);
          if (!p || p.connection !== c) return;
          if (
            !["received", "display_flushed", "failed"].includes(
              String(msg.status),
            )
          )
            throw new Error("INVALID_RESULT");
          const status = String(msg.status);
          this.store.db
            .prepare(
              "UPDATE commands SET status=? WHERE device_id=? AND request_id=?",
            )
            .run(status, id, request);
          if (status !== "received") {
            clearTimeout(p.timer);
            this.pending.delete(key);
          }
        } else throw new Error("UNKNOWN_TYPE");
      } catch {
        socket.close(1008, "INVALID_MESSAGE");
      }
    });
    socket.on("close", () => {
      clearTimeout(helloTimer);
      if (c) this.disconnect(id, c);
    });
    socket.on("error", () => socket.close());
  }
  disconnect(id: string, c: Connection) {
    if (this.connections.get(id) !== c) return;
    this.connections.delete(id);
    this.event(id, "OFFLINE");
    for (const [key, p] of this.pending)
      if (p.connection === c) {
        clearTimeout(p.timer);
        this.pending.delete(key);
        this.store.db
          .prepare(
            "UPDATE commands SET status='disconnected' WHERE device_id=? AND request_id=?",
          )
          .run(id, key.slice(id.length + 1));
      }
  }
  revoke(id: string) {
    identifier(id);
    const c = this.connections.get(id);
    if (c) {
      this.disconnect(id, c);
      c.socket.close(1008, "REVOKED");
    }
    this.store.db.prepare("DELETE FROM devices WHERE id=?").run(id);
    this.event(id, "REGISTRATION_REMOVED");
    return { removed: true };
  }
  sweep() {
    for (const [id, c] of this.connections)
      if (
        this.now() - c.seen >= 30000 ||
        (!this.store.get(id)?.paired &&
          this.now() >= (this.store.get(id)?.expires ?? 0))
      ) {
        this.disconnect(id, c);
        c.socket.close(1000, "HEARTBEAT_TIMEOUT");
      }
  }
  list() {
    const devices = this.store.db
      .prepare(
        "SELECT id,paired,firmware,ip,last_seen FROM devices ORDER BY id",
      )
      .all();
    return devices.map((d) => ({
      ...d,
      online: !!d.paired && this.connections.has(String(d.id)),
    }));
  }
  commands() {
    return this.store.db
      .prepare("SELECT * FROM commands ORDER BY created DESC LIMIT 100")
      .all();
  }
  display(id: string, input: unknown) {
    identifier(id);
    const body = record(input);
    const request = identifier(body.request_id);
    const content = text(body.text);
    const prior = this.store.db
      .prepare(
        "SELECT text,status FROM commands WHERE device_id=? AND request_id=?",
      )
      .get(id, request);
    if (prior) {
      if (prior.text !== content) throw new Error("ID_CONFLICT");
      return prior;
    }
    const c = this.connections.get(id);
    if (!c || !this.store.get(id)?.paired || this.now() - c.seen >= 30000)
      throw new Error("OFFLINE");
    if (
      this.pending.size >= 256 ||
      [...this.pending.keys()].filter((k) => k.startsWith(`${id}:`)).length >=
        64
    )
      throw new Error("QUEUE_FULL");
    this.store.db
      .prepare("INSERT INTO commands VALUES(?,?,?,'sent',?)")
      .run(id, request, content, this.now());
    const key = `${id}:${request}`;
    const timer = setTimeout(() => {
      this.pending.delete(key);
      this.store.db
        .prepare(
          "UPDATE commands SET status='timeout' WHERE device_id=? AND request_id=?",
        )
        .run(id, request);
    }, this.commandMs);
    this.pending.set(key, { connection: c, timer });
    this.send(c, "display.set", {
      request_id: request,
      text: content,
      ttl_ms: this.commandMs,
    });
    // Keep bounded history, never delete in-flight requests.
    this.store.db
      .prepare(
        "DELETE FROM commands WHERE rowid IN (SELECT rowid FROM commands WHERE status NOT IN ('sent','received') ORDER BY created DESC LIMIT -1 OFFSET 1000)",
      )
      .run();
    return { status: "sent" };
  }
  close() {
    for (const p of this.pending.values()) clearTimeout(p.timer);
    for (const c of this.connections.values()) c.socket.terminate();
    this.pending.clear();
    this.connections.clear();
  }
}

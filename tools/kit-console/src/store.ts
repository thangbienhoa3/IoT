import { AsyncLocalStorage } from "node:async_hooks";
import mariadb, { type Connection, type ConnectionConfig } from "mariadb";
import type { DeviceTestEvent } from "./mqtt-protocol.ts";
import { databaseConfig } from "./db-config.ts";
export interface Device {
  id: string;
  name: string;
  token_hash: string | null;
  status: string;
  paired: number;
  code_hash: string;
  expires: number;
  attempts: number;
  firmware: string;
  ip: string;
  last_seen: number;
}
export interface Command {
  device_id: string;
  request_id: string;
  text: string;
  status: string;
  created: number;
  command_id: string;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}
export class StorageError extends Error {
  constructor() {
    super("STORAGE_UNAVAILABLE");
  }
}
type Session = { client: Connection; failed: boolean };
type StoreTransaction = { session: Session; active: boolean };

export class Store {
  private tail: Promise<unknown> = Promise.resolve();
  private reconnectFailures = 0;
  private closing?: Promise<void>;
  private readonly transactionContext =
    new AsyncLocalStorage<StoreTransaction>();

  private constructor(
    private readonly config: ConnectionConfig,
    private session: Session | undefined,
    readonly schemaVersion: number,
  ) {}

  private static async connect(config: ConnectionConfig): Promise<Session> {
    const client = await mariadb.createConnection({ ...config, queryTimeout: 5000 });
    const session = { client, failed: false };
    client.on("error", () => {
      session.failed = true;
    });
    try {
      await client.query("SET SESSION time_zone='+00:00'");
      const lock = await client.query(
        "SELECT GET_LOCK(CONCAT('kit-console:',LEFT(SHA2(DATABASE(),256),32)),0) AS locked",
      );
      if (lock[0]?.locked !== 1) throw new Error("SERVER_ALREADY_RUNNING");
      return session;
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
  }

  static async open(
    connectionString?: string,
    options: {
      recoverPending?: boolean;
      now?: () => number;
      requireWebAuth?: boolean;
    } = {},
  ) {
    const config = databaseConfig(connectionString);
    const session = await Store.connect(config);
    const { client } = session;
    try {
      const version = await client.query(
        "SELECT version FROM schema_migrations ORDER BY version",
      );
      if (
        version[0]?.version !== 1 ||
        version.length > 10 ||
        (version.length >= 2 && version[1]?.version !== 2) ||
        (version.length >= 3 && version[2]?.version !== 3) ||
        (version.length >= 4 && version[3]?.version !== 4) ||
        (version.length >= 5 && version[4]?.version !== 5) ||
        (version.length >= 6 && version[5]?.version !== 6) ||
        (version.length >= 7 && version[6]?.version !== 7) ||
        (version.length >= 8 && version[7]?.version !== 8) ||
        (version.length >= 9 && version[8]?.version !== 9) ||
        (version.length === 10 && version[9]?.version !== 10) ||
        (options.requireWebAuth && version.length < 4)
      )
        throw new Error("SCHEMA_VERSION_MISMATCH");
      if (options.recoverPending !== false)
        await client.query(
          "UPDATE device_commands SET status='failed',error_code='INTERRUPTED' WHERE command_type='display_text' AND status IN ('sent','received')" +
            (version.length >= 2
              ? " AND NOT EXISTS(SELECT 1 FROM mqtt_command_outbox o WHERE o.command_id=device_commands.id)"
              : ""),
        );
      if (options.recoverPending !== false && version.length >= 2) {
        const restartAt = new Date(options.now?.() ?? Date.now())
          .toISOString()
          .slice(0, 23)
          .replace("T", " ");
        await client.execute(
          `UPDATE device_commands c JOIN mqtt_command_outbox o ON o.command_id=c.id
          SET c.status=IF(c.expires_at<=?,'expired','failed'),
              c.error_code=IF(c.expires_at<=?,NULL,'INTERRUPTED')
          WHERE c.status IN ('pending','sent') AND o.dispatched_at IS NOT NULL`,
          [restartAt, restartAt],
        );
        if (version.length >= 6) {
          // Lệnh Face sửa kho đang sent/capturing khi khởi động lại chuyển sang unconfirmed
          // (không đánh failed mù vì flash trên kit có thể đã commit).
          await client.execute(
            `UPDATE face_commands
            SET status='unconfirmed', error_code=COALESCE(error_code,'INTERRUPTED')
            WHERE command_type IN ('face.enroll','face.delete_template','face.delete_user','face.wipe')
              AND status IN ('sent','capturing')`,
            [],
          );
          await client.execute(
            `UPDATE face_commands
            SET status='failed', error_code='INTERRUPTED', finished_at=?
            WHERE command_type='face.sync' AND status IN ('sent','capturing')`,
            [restartAt],
          );
        }
      }
      return new Store(config, session, version.length);
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }

  private usable(session: Session) {
    return !session.failed && session.client.isValid();
  }

  private async releaseSession() {
    const session = this.session;
    this.session = undefined;
    await session?.client.end().catch(() => {});
  }

  // Only the queue owner may replace the session. Requests queued during a
  // failed reconnect share that failure, while a later request can try again.
  private async connection(previousFailures: number): Promise<Session> {
    if (this.closing) throw new StorageError();
    const current = this.session;
    if (current && this.usable(current)) {
      try {
        // Check before sending application SQL, whose outcome may be ambiguous
        // if the connection dies after MariaDB receives it.
        await current.client.ping();
      } catch {
        current.failed = true;
      }
      if (this.closing) throw new StorageError();
      if (this.usable(current)) return current;
    }
    if (previousFailures !== this.reconnectFailures) throw new StorageError();
    await this.releaseSession();
    if (this.closing) throw new StorageError();
    try {
      this.session = await Store.connect(this.config);
      if (this.closing) throw new StorageError();
      const versions: { version: number }[] = await this.session.client.query(
        "SELECT version FROM schema_migrations ORDER BY version",
      );
      if (
        versions.length !== this.schemaVersion ||
        versions.some(({ version }, i) => version !== i + 1) ||
        !this.usable(this.session) ||
        this.closing
      )
        throw new StorageError();
      return this.session;
    } catch {
      await this.releaseSession();
      this.reconnectFailures++;
      throw new StorageError();
    }
  }

  async query<T = Record<string, any>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<T[]> {
    const transaction = this.transactionContext.getStore();
    if (transaction) {
      if (!transaction.active) throw new StorageError();
      return this.execute<T>(transaction.session, sql, values);
    }
    if (this.closing) throw new StorageError();
    const previousFailures = this.reconnectFailures;
    return this.enqueue(async () =>
      this.execute<T>(await this.connection(previousFailures), sql, values),
    );
  }

  private async execute<T>(
    session: Session,
    sql: string,
    values: unknown[] = [],
  ): Promise<T[]> {
    if (!this.usable(session)) throw new StorageError();
    try {
      // DATETIME is timezone-less; serialize Date values explicitly in UTC.
      const bound = values.map((value) =>
        value instanceof Date
          ? value.toISOString().slice(0, 23).replace("T", " ")
          : value,
      );
      const result = values.length
        ? await session.client.execute(sql, bound)
        : await session.client.query(sql);
      return Array.isArray(result) ? (Array.from(result) as T[]) : [];
    } catch (error) {
      if ((error as { fatal?: boolean })?.fatal) session.failed = true;
      throw new StorageError();
    }
  }
  async get(id: string): Promise<Device | undefined> {
    return (
      await this.query<Device>(
        "SELECT *, COALESCE(TIMESTAMPDIFF(MICROSECOND,'1970-01-01',last_seen_at) DIV 1000,0) AS last_seen FROM devices WHERE id=?",
        [id],
      )
    )[0];
  }
  async transaction<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionContext.getStore() || this.closing)
      throw new StorageError();
    const previousFailures = this.reconnectFailures;
    return this.enqueue(async () => {
      let session = await this.connection(previousFailures);
      try {
        await this.execute(session, "START TRANSACTION");
      } catch (error) {
        if (this.usable(session)) throw error;
        session = await this.connection(previousFailures);
        await this.execute(session, "START TRANSACTION");
      }
      const transaction = { session, active: true };
      try {
        const result = await this.transactionContext.run(
          transaction,
          operation,
        );
        transaction.active = false;
        await this.execute(session, "COMMIT");
        return result;
      } catch (error) {
        transaction.active = false;
        try {
          await this.execute(session, "ROLLBACK");
        } catch {
          await this.releaseSession();
          throw new StorageError();
        }
        throw error;
      }
    });
  }
  private get commandSelect() {
    const mqtt = this.schemaVersion >= 2;
    return `SELECT device_id,request_id,display_text AS text,
    ${
      mqtt
        ? `CASE WHEN EXISTS(SELECT 1 FROM mqtt_command_outbox o WHERE o.command_id=device_commands.id)
      THEN CASE status WHEN 'acknowledged' THEN 'flushed' WHEN 'expired' THEN 'timed_out' ELSE status END ELSE`
        : ""
    }
    CASE WHEN status='acknowledged' THEN 'display_flushed'
      WHEN status='expired' THEN 'timeout'
      WHEN status='failed' AND error_code='INTERRUPTED' THEN 'interrupted'
      WHEN status='failed' AND error_code='DISCONNECTED' THEN 'disconnected'
      ELSE status END ${mqtt ? "END" : ""} AS status,
    id AS command_id,error_code,sent_at,acknowledged_at,expires_at,
    created_at,updated_at,
    TIMESTAMPDIFF(MICROSECOND,'1970-01-01',created_at) DIV 1000 AS created
    FROM device_commands WHERE command_type='display_text'`;
  }
  async ownedDeviceIds(accountId: string): Promise<string[]> {
    const owners = await this.query<{ device_id: string }>(
      "SELECT device_id FROM device_owners WHERE account_id=?",
      [accountId],
    );
    return owners.map(({ device_id }) => device_id);
  }
  async requireOwner(accountId: string, deviceId: string) {
    const owner = await this.query(
      "SELECT 1 FROM device_owners WHERE account_id=? AND device_id=?",
      [accountId, deviceId],
    );
    if (!owner.length) throw new Error("FORBIDDEN");
  }
  async displayCommands(accountId?: string) {
    return this.query<Command>(
      this.commandSelect +
        (accountId === undefined
          ? ""
          : " AND EXISTS(SELECT 1 FROM device_owners o WHERE o.device_id=device_commands.device_id AND o.account_id=?)") +
        " ORDER BY created_at DESC,device_id,request_id LIMIT 100",
      accountId === undefined ? [] : [accountId],
    );
  }
  async displayCommand(device: string, request: string) {
    return (
      await this.query<Command>(
        this.commandSelect + " AND device_id=? AND request_id=?",
        [device, request],
      )
    )[0];
  }
  async insertDisplay(
    device: string,
    request: string,
    content: string,
    created: number,
    ttl: number,
    status = "sent",
  ) {
    const mapped = this.commandStatus(status);
    await this.query(
      `INSERT INTO device_commands
      (device_id,request_id,command_type,display_text,status,created_at,expires_at,sent_at,acknowledged_at,error_code)
      VALUES(?,?,'display_text',?,?,?,?,?,?,?)`,
      [
        device,
        request,
        content,
        mapped.status,
        new Date(created),
        new Date(created + ttl),
        new Date(created),
        mapped.status === "acknowledged" ? new Date(created) : null,
        mapped.error,
      ],
    );
  }
  private commandStatus(status: string) {
    const states: Record<string, { status: string; error: string | null }> = {
      sent: { status: "sent", error: null },
      received: { status: "received", error: null },
      display_flushed: { status: "acknowledged", error: null },
      timeout: { status: "expired", error: null },
      interrupted: { status: "failed", error: "INTERRUPTED" },
      disconnected: { status: "failed", error: "DISCONNECTED" },
      failed: { status: "failed", error: "DEVICE_FAILED" },
    };
    const mapped = states[status];
    if (!mapped) throw new StorageError();
    return mapped;
  }
  async updateDisplay(device: string, request: string, status: string) {
    const mapped = this.commandStatus(status);
    await this.query(
      `UPDATE device_commands SET status=?,error_code=?,
      acknowledged_at=CASE WHEN ?='acknowledged' THEN CURRENT_TIMESTAMP(3) ELSE NULL END
      WHERE device_id=? AND request_id=? AND command_type='display_text' AND status IN ('sent','received')`,
      [mapped.status, mapped.error, mapped.status, device, request],
    );
  }
  async recordDeviceEvent(
    event: DeviceTestEvent,
    receivedAt: number,
  ): Promise<boolean> {
    if (this.schemaVersion < 3) throw new StorageError();
    return this.transaction(async () => {
      const device = await this.get(event.device_id);
      if (
        !device ||
        device.status !== "active" ||
        !device.paired ||
        !device.token_hash
      )
        return false;
      const prior = (
        await this.query(
          `SELECT boot_id,event_type,
        TIMESTAMPDIFF(MICROSECOND,'1970-01-01',occurred_at) DIV 1000 AS occurred_ms,
        CAST(payload AS CHAR) AS payload FROM device_events WHERE device_id=? AND event_id=?`,
          [event.device_id, event.event_id],
        )
      )[0];
      const occurred =
        event.timestamp === null ? null : Date.parse(event.timestamp);
      if (prior) {
        const payload = JSON.parse(prior.payload);
        return (
          prior.boot_id === event.boot_id &&
          prior.event_type === event.type &&
          (prior.occurred_ms === null
            ? occurred === null
            : Number(prior.occurred_ms) === occurred) &&
          Object.keys(payload).length === 2 &&
          payload.source === event.payload.source &&
          payload.seq === event.payload.seq
        );
      }
      await this.query(
        `INSERT INTO device_events
        (device_id,event_id,boot_id,event_type,occurred_at,received_at,payload) VALUES(?,?,?,?,?,?,?)`,
        [
          event.device_id,
          event.event_id,
          event.boot_id,
          event.type,
          occurred === null ? null : new Date(occurred),
          new Date(receivedAt),
          JSON.stringify(event.payload),
        ],
      );
      return true;
    });
  }
  async deviceEvents(device?: string, accountId?: string) {
    if (this.schemaVersion < 3) return [];
    const filters = [];
    const values = [];
    if (device !== undefined) {
      filters.push("device_id=?");
      values.push(device);
    }
    if (accountId !== undefined) {
      filters.push(
        "EXISTS(SELECT 1 FROM device_owners o WHERE o.device_id=device_events.device_id AND o.account_id=?)",
      );
      values.push(accountId);
    }
    const rows = await this.query(
      `SELECT id,device_id,event_id,boot_id,event_type,occurred_at,received_at,
      CAST(payload AS CHAR) AS payload FROM device_events ${filters.length ? "WHERE " + filters.join(" AND ") : ""}
      ORDER BY received_at DESC,id DESC LIMIT 100`,
      values,
    );
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) }));
  }
  close(): Promise<void> {
    const closing = (this.closing ??= this.enqueue(() =>
      this.releaseSession(),
    ));
    // An active callback cannot wait for its own transaction to finish.
    if (this.transactionContext.getStore()?.active)
      return Promise.reject(new StorageError());
    return closing;
  }
}

import mariadb, { type Connection } from "mariadb";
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
}
export class StorageError extends Error {
  constructor() {
    super("STORAGE_UNAVAILABLE");
  }
}
export class Store {
  private constructor(
    private readonly client: Connection,
    readonly schemaVersion: number,
  ) {}
  static async open(
    connectionString?: string,
    options: { recoverPending?: boolean; now?: () => number } = {},
  ) {
    const client = await mariadb.createConnection(
      databaseConfig(connectionString),
    );
    // An idle connection failure must not become an unhandled EventEmitter error.
    client.on("error", () => {});
    try {
      await client.query("SET SESSION time_zone='+00:00'");
      const lock = await client.query(
        "SELECT GET_LOCK(CONCAT('kit-console:',LEFT(SHA2(DATABASE(),256),32)),0) AS locked",
      );
      if (lock[0]?.locked !== 1) throw new Error("SERVER_ALREADY_RUNNING");
      const version = await client.query(
        "SELECT version FROM schema_migrations ORDER BY version",
      );
      if (
        version[0]?.version !== 1 ||
        version.length > 2 ||
        (version.length === 2 && version[1]?.version !== 2)
      )
        throw new Error("SCHEMA_VERSION_MISMATCH");
      if (options.recoverPending !== false)
        await client.query(
          "UPDATE device_commands SET status='failed',error_code='INTERRUPTED' WHERE command_type='display_text' AND status IN ('sent','received')" +
            (version.length === 2
              ? " AND NOT EXISTS(SELECT 1 FROM mqtt_command_outbox o WHERE o.command_id=device_commands.id)"
              : ""),
        );
      if (options.recoverPending !== false && version.length === 2) {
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
      }
      return new Store(client, version.length);
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
  }
  async query<T = Record<string, any>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<T[]> {
    try {
      // DATETIME is timezone-less; serialize Date values explicitly in UTC.
      const bound = values.map((value) =>
        value instanceof Date
          ? value.toISOString().slice(0, 23).replace("T", " ")
          : value,
      );
      const result = values.length
        ? await this.client.execute(sql, bound)
        : await this.client.query(sql);
      return Array.isArray(result) ? (Array.from(result) as T[]) : [];
    } catch {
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
    await this.query("START TRANSACTION");
    try {
      const result = await operation();
      await this.query("COMMIT");
      return result;
    } catch (error) {
      await this.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }
  private get commandSelect() {
    const mqtt = this.schemaVersion === 2;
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
    TIMESTAMPDIFF(MICROSECOND,'1970-01-01',created_at) DIV 1000 AS created
    FROM device_commands WHERE command_type='display_text'`;
  }
  async displayCommands() {
    return this.query<Command>(
      this.commandSelect +
        " ORDER BY created_at DESC,device_id,request_id LIMIT 100",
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
  private closed = false;
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.client.end();
  }
}

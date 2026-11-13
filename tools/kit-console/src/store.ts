import pg from "pg";
export interface Device {
  id: string;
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
  private constructor(private readonly client: pg.Client) {}
  static async open(
    connectionString?: string,
    options: { recoverPending?: boolean } = {},
  ) {
    const client = new pg.Client({
      connectionString,
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
      types: {
        getTypeParser: (oid, format) =>
          oid === 20 ? Number : pg.types.getTypeParser(oid, format),
      },
    });
    // An idle connection failure must not become an unhandled EventEmitter error.
    client.on("error", () => {});
    try {
      await client.connect();
      const lock = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(751913, 1) AS locked",
      );
      if (!lock.rows[0]?.locked) throw new Error("SERVER_ALREADY_RUNNING");
      const version = await client.query(
        "SELECT version FROM door.schema_migrations ORDER BY version",
      );
      if (
        version.rows.length !== 2 ||
        version.rows[0]?.version !== 1 ||
        version.rows[1]?.version !== 2
      )
        throw new Error("SCHEMA_VERSION_MISMATCH");
      if (options.recoverPending !== false)
        await client.query(
          "UPDATE door.device_commands SET status='failed',error_code='INTERRUPTED' WHERE command_type='display_text' AND status IN ('sent','received')",
        );
      return new Store(client);
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
  }
  async query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    sql: string,
    values: unknown[] = [],
  ) {
    try {
      return (await this.client.query<T>(sql, values)).rows;
    } catch {
      throw new StorageError();
    }
  }
  async get(id: string): Promise<Device | undefined> {
    return (
      await this.query<Device>(
        "SELECT *, COALESCE((extract(epoch from last_seen_at)*1000)::bigint,0) AS last_seen FROM door.devices WHERE id=$1",
        [id],
      )
    )[0];
  }
  async transaction<T>(operation: () => Promise<T>): Promise<T> {
    await this.query("BEGIN");
    try {
      const result = await operation();
      await this.query("COMMIT");
      return result;
    } catch (error) {
      await this.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }
  private commandSelect = `SELECT device_id,request_id,display_text AS text,
    CASE WHEN status='acknowledged' THEN 'display_flushed'
      WHEN status='expired' THEN 'timeout'
      WHEN status='failed' AND error_code='INTERRUPTED' THEN 'interrupted'
      WHEN status='failed' AND error_code='DISCONNECTED' THEN 'disconnected'
      ELSE status END AS status,
    (extract(epoch from created_at)*1000)::bigint AS created
    FROM door.device_commands WHERE command_type='display_text'`;
  async displayCommands() {
    return this.query<Command>(
      this.commandSelect +
        " ORDER BY created_at DESC,device_id,request_id LIMIT 100",
    );
  }
  async displayCommand(device: string, request: string) {
    return (
      await this.query<Command>(
        this.commandSelect + " AND device_id=$1 AND request_id=$2",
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
      `INSERT INTO door.device_commands
      (device_id,request_id,command_type,display_text,status,created_at,expires_at,sent_at,acknowledged_at,error_code)
      VALUES($1,$2,'display_text',$3,$4,$5,$6,$5,CASE WHEN $4='acknowledged' THEN $5::timestamptz ELSE NULL END,$7)`,
      [
        device,
        request,
        content,
        mapped.status,
        new Date(created),
        new Date(created + ttl),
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
      `UPDATE door.device_commands SET status=$3,error_code=$4,
      acknowledged_at=CASE WHEN $3='acknowledged' THEN clock_timestamp() ELSE NULL END
      WHERE device_id=$1 AND request_id=$2 AND command_type='display_text' AND status IN ('sent','received')`,
      [device, request, mapped.status, mapped.error],
    );
  }
  async close() {
    await this.client.end();
  }
}

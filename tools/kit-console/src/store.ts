import { DatabaseSync } from "node:sqlite";
export interface Device {
  id: string;
  token_hash: string;
  paired: number;
  code_hash: string;
  expires: number;
  attempts: number;
  firmware: string;
  ip: string;
  last_seen: number;
}
export class Store {
  readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, paired INTEGER NOT NULL,
      code_hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL, firmware TEXT NOT NULL,
      ip TEXT NOT NULL, last_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(device_id TEXT, request_id TEXT, text TEXT, status TEXT, created INTEGER,
      PRIMARY KEY(device_id, request_id));
      UPDATE commands SET status='interrupted' WHERE status IN ('sent','received');`);
  }
  get(id: string): Device | undefined {
    return this.db
      .prepare("SELECT * FROM devices WHERE id=?")
      .get(id) as unknown as Device | undefined;
  }
  close() {
    this.db.close();
  }
}

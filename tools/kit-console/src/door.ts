import { randomUUID } from "node:crypto";
import { identifier, record } from "./protocol.ts";
import {
  type parseDoorResult,
  stamp,
  validDoorDuration,
} from "./mqtt-protocol.ts";
import { activeOtaStates } from "./ota.ts";
import type { MqttBackend } from "./mqtt-backend.ts";
import type { Store } from "./store.ts";

const activeStates = "'pending','sent','triggered'";
const commandTtl = 10000;
const resultGrace = 10000;

export class DoorService {
  constructor(
    private store: Store,
    private now: () => number,
  ) {}

  private requireSchema() {
    if (this.store.schemaVersion < 7) throw new Error("DOOR_SCHEMA_REQUIRED");
  }

  private async blockReason(
    device: string,
    live: ReturnType<MqttBackend["state"]> | undefined,
  ) {
    const kit = await this.store.get(device);
    if (!kit || kit.status !== "active" || !kit.paired || !kit.token_hash)
      return "MQTT_KIT_UNCLAIMED";
    if (!live?.online || !live.boot_id) return "MQTT_OFFLINE";
    if (live.door?.proto_v !== 1 || !live.door.enabled) return "DOOR_DISABLED";

    const now = new Date(this.now());
    if (
      live.ota?.ota_state === "busy" ||
      (
        await this.store.query(
          `SELECT 1 FROM ota_jobs WHERE device_id=? AND status IN (${activeOtaStates}) AND expires_at>?
       AND (status NOT IN ('pending','sent') OR command_expires_at>? OR download_used_at IS NOT NULL)
       LIMIT 1`,
          [device, now, now],
        )
      ).length
    )
      return "OTA_BUSY";
    if (live.ota?.ota_state === "pending_verify") return "OTA_PENDING_VERIFY";

    if (
      (
        await this.store.query(
          `SELECT 1 FROM door_commands WHERE device_id=? AND status IN (${activeStates}) AND result_expires_at>? LIMIT 1`,
          [device, now],
        )
      ).length ||
      live.door.state === "unlocked"
    )
      return "DOOR_BUSY";

    const [rate] = await this.store.query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM door_commands WHERE device_id=? AND issued_at>=?",
      [device, new Date(this.now() - 60000)],
    );
    return rate && rate.n < 6 ? null : "DOOR_RATE_LIMITED";
  }

  async unlock(
    account: string,
    device: string,
    body: unknown,
    mqtt?: MqttBackend,
  ) {
    identifier(device);
    const command = await this.store.transaction(async () => {
      await this.store.requireOwner(account, device);
      this.requireSchema();
      const { duration_ms = 3000, confirm } = record(body);
      if (confirm !== "MO-CUA") throw new Error("DOOR_CONFIRMATION_REQUIRED");
      if (!validDoorDuration(duration_ms))
        throw new Error("DOOR_DURATION_INVALID");

      const live = mqtt?.state(device);
      const blocked = await this.blockReason(device, live);
      if (blocked) throw new Error(blocked);
      if (!live?.boot_id) throw new Error("MQTT_OFFLINE");

      const id = randomUUID();
      const issued = this.now();
      const expires = Math.floor(issued / 1000) * 1000 + commandTtl;
      await this.store.query(
        `INSERT INTO door_commands
         (id,device_id,account_id,target_boot_id,duration_ms,issued_at,command_expires_at,result_expires_at)
         VALUES(?,?,?,?,?,?,?,?)`,
        [
          id,
          device,
          account,
          live.boot_id,
          duration_ms,
          new Date(issued),
          new Date(expires),
          new Date(expires + resultGrace),
        ],
      );
      await this.store.query(
        "UPDATE door_commands SET dispatched_at=? WHERE id=?",
        [new Date(this.now()), id],
      );
      return { id, boot: live.boot_id, duration_ms, issued, expires };
    });

    const { id, boot, duration_ms, issued, expires } = command;
    const payload = JSON.stringify({
      v: 1,
      device_id: device,
      command_id: id,
      type: "door.unlock",
      target_boot_id: boot,
      issued_at: stamp(issued),
      command_expires_at: stamp(expires),
      payload: { duration_ms },
    });
    if (!mqtt?.publishDoor(device, id, boot, expires, payload)) {
      await this.store.query(
        `UPDATE door_commands SET status='failed',error_code='MQTT_OFFLINE',finished_at=? WHERE id=?`,
        [new Date(this.now()), id],
      );
      throw new Error("MQTT_OFFLINE");
    }
    return { id, status: "pending" as const, duration_ms };
  }

  async history(
    account: string,
    device: string,
    limit: unknown,
    mqtt?: MqttBackend,
  ) {
    identifier(device);
    await this.store.requireOwner(account, device);
    this.requireSchema();
    if (
      limit !== undefined &&
      (typeof limit !== "string" || !/^[1-9]\d?$|^100$/.test(limit))
    )
      throw new Error("INVALID_REQUEST");
    await this.expire(device);
    const blocked = await this.blockReason(device, mqtt?.state(device));
    const commands = await this.store.query<{
      status: string;
      finished_at: string | null;
    }>(
      `SELECT id,device_id,account_id,target_boot_id,duration_ms,status,error_code,issued_at,
        command_expires_at,result_expires_at,dispatched_at,triggered_at,finished_at
       FROM door_commands WHERE device_id=? ORDER BY issued_at DESC,id LIMIT ?`,
      [device, Number(limit ?? 20)],
    );
    const coolingDown = commands.some(
      ({ status, finished_at }) =>
        status === "completed" &&
        finished_at !== null &&
        this.now() < Date.parse(finished_at.replace(" ", "T") + "Z") + 2000,
    );
    return {
      commands,
      block_reason: blocked ?? (coolingDown ? "DOOR_COOLDOWN" : null),
    };
  }

  async expire(device?: string) {
    if (this.store.schemaVersion < 7) return;
    const now = new Date(this.now());
    await this.store.query(
      `UPDATE door_commands SET status='unconfirmed',finished_at=?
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
    if (this.store.schemaVersion < 7) return;
    const now = new Date(this.now());
    const match =
      "id=? AND device_id=? AND target_boot_id=? AND dispatched_at IS NOT NULL";
    const key = [result.commandId, device, result.bootId];
    if (result.status === "triggered") {
      await this.store.query(
        `UPDATE door_commands SET triggered_at=COALESCE(triggered_at,?),
           status=IF(status IN ('pending','sent') AND result_expires_at>?, 'triggered', status)
         WHERE ${match} AND status IN ('pending','sent','triggered','unconfirmed','completed')`,
        [now, now, ...key],
      );
    } else {
      await this.store.query(
        `UPDATE door_commands SET status=?,error_code=?,finished_at=?
         WHERE ${match} AND ${
           result.status === "completed"
             ? "status IN ('pending','sent','triggered','unconfirmed')"
             : "status IN ('pending','sent','unconfirmed') AND triggered_at IS NULL"
         }`,
        [result.status, result.error, now, ...key],
      );
    }
  }
}

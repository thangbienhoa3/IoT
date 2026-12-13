import { randomUUID } from "node:crypto";
import { identifier, record } from "./protocol.ts";
import {
  eventPayloadSha256,
  faceCaptureTimeoutValid,
  faceDisplayName,
  facePoseTags,
  serializeFaceCommand,
  type FaceEnrollMode,
  type FaceCatalogEvent,
  type FaceCommandResultEvent,
  type FaceCommandType,
  type FaceHealth,
  type FacePresence,
  type FaceRecognitionEvent,
  type FaceResultMessage,
  type MqttEventMessage,
} from "./mqtt-protocol.ts";
import type { Store } from "./store.ts";

export interface FaceDeviceStateRow {
  device_id: string;
  last_known_epoch: number;
  last_known_generation: number;
  last_health: string;
  last_count: number;
  rollback_detected_at: string | null;
  rollback_observed_epoch: number | null;
  rollback_observed_generation: number | null;
  rollback_cleared_at: string | null;
  rollback_cleared_by_account_id: string | null;
  updated_at: string;
}

export interface FaceCommandRow {
  id: string;
  device_id: string;
  account_id: string;
  user_id: string | null;
  template_id: number | null;
  command_type: FaceCommandType;
  target_boot_id: string;
  expected_epoch: number | null;
  expected_generation: number | null;
  capture_timeout_s: number | null;
  enroll_mode: FaceEnrollMode | null;
  allow_recovery: number;
  cursor_value: number | null;
  status:
    | "pending"
    | "sent"
    | "capturing"
    | "completed"
    | "failed"
    | "unconfirmed"
    | "timed_out";
  error_code: string | null;
  result_template_id: number | null;
  result_template_count: number | null;
  result_removed: number | null;
  result_epoch: number | null;
  result_generation: number | null;
  issued_at: string;
  command_expires_at: string;
  result_expires_at: string;
  dispatched_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface LiveDeviceSnapshot {
  online: boolean;
  boot_id?: string;
  ota?: {
    running_partition: "ota_0" | "ota_1";
    app_version: string;
    ota_state: "disabled" | "valid" | "ready" | "pending_verify" | "busy";
  };
  face?: FacePresence;
  presence: string;
}

interface CatalogAccumulator {
  bootId: string;
  epoch: number;
  generation: number;
  nextCursor: number;
  items: Map<number, string>;
}

const mutatingTypesSql =
  "'face.enroll','face.delete_template','face.delete_user','face.wipe'";

function parseDbUtc(value: string): number {
  return Date.parse(value.replace(" ", "T") + "Z");
}

function toIsoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  return new Date(parseDbUtc(value)).toISOString();
}

function requireNonNegSafeInt(value: unknown, code = "INVALID_REQUEST"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(code);
  return value;
}

export class FaceService {
  private readonly catalogBuffers = new Map<string, CatalogAccumulator>();

  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly onEvent: (deviceId: string | null, event: string) => void,
  ) {}

  // Fail-closed: thiếu migration 008 thì không ghi Face để khỏi rơi pose_tag âm thầm.
  private requireV8() {
    if (this.store.schemaVersion < 8) throw new Error("FACE_SCHEMA_REQUIRED");
  }

  private async observeStoreStateInTx(
    deviceId: string,
    observed: {
      epoch: number;
      generation: number;
      health: FaceHealth;
      count?: number;
    },
    atMs: number,
  ): Promise<{ rollback: boolean }> {
    const [existing] = await this.store.query<FaceDeviceStateRow>(
      `SELECT device_id,last_known_epoch,last_known_generation,last_health,last_count,
              rollback_detected_at,rollback_observed_epoch,rollback_observed_generation,
              rollback_cleared_at,rollback_cleared_by_account_id,updated_at
       FROM device_face_state WHERE device_id=? FOR UPDATE`,
      [deviceId],
    );
    const nowDate = new Date(atMs);
    if (!existing) {
      await this.store.query(
        `INSERT INTO device_face_state
         (device_id,last_known_epoch,last_known_generation,last_health,last_count,updated_at)
         VALUES(?,?,?,?,?,?)`,
        [
          deviceId,
          observed.epoch,
          observed.generation,
          observed.health,
          observed.count ?? 0,
          nowDate,
        ],
      );
      return { rollback: false };
    }
    const lastEpoch = Number(existing.last_known_epoch);
    const lastGen = Number(existing.last_known_generation);
    const regressed =
      observed.epoch < lastEpoch ||
      (observed.epoch === lastEpoch && observed.generation < lastGen);
    if (regressed) {
      await this.store.query(
        `UPDATE device_face_state
         SET last_health=?,
             last_count=?,
             rollback_detected_at=COALESCE(rollback_detected_at,?),
             rollback_observed_epoch=?,
             rollback_observed_generation=?,
             rollback_cleared_at=NULL,
             rollback_cleared_by_account_id=NULL,
             updated_at=?
         WHERE device_id=?`,
        [
          observed.health,
          observed.count ?? Number(existing.last_count),
          nowDate,
          observed.epoch,
          observed.generation,
          nowDate,
          deviceId,
        ],
      );
      return { rollback: true };
    }
    await this.store.query(
      `UPDATE device_face_state
       SET last_known_epoch=?,
           last_known_generation=?,
           last_health=?,
           last_count=?,
           updated_at=?
       WHERE device_id=?`,
      [
        observed.epoch,
        observed.generation,
        observed.health,
        observed.count ?? Number(existing.last_count),
        nowDate,
        deviceId,
      ],
    );
    return { rollback: false };
  }

  async observePresence(
    deviceId: string,
    face: FacePresence,
    receivedAt: number,
  ): Promise<void> {
    if (this.store.schemaVersion < 8) return;
    const { rollback } = await this.store.transaction(async () => {
      const device = await this.store.get(deviceId);
      if (
        !device ||
        device.status !== "active" ||
        !device.paired ||
        !device.token_hash
      )
        return { rollback: false };
      return this.observeStoreStateInTx(
        deviceId,
        {
          epoch: face.epoch,
          generation: face.generation,
          health: face.health,
          count: face.count,
        },
        receivedAt,
      );
    });
    if (rollback) this.onEvent(deviceId, "STORE_ROLLBACK_DETECTED");
  }

  // decide chạy trong cùng transaction với face_events của face.recognized mới; lỗi thì cả sự kiện rollback.
  async recordEvent<D = null>(
    event: MqttEventMessage,
    receivedAt: number,
    decide?: (event: FaceRecognitionEvent) => Promise<D>,
  ): Promise<{
    outcome: "accepted" | "duplicate" | "conflict" | "rejected";
    restartSync?: boolean;
    nextSyncCursor?: number | null;
    rollbackDetected?: boolean;
    decision?: D;
  }> {
    if (this.store.schemaVersion < 8) {
      if (event.type !== "device.test") return { outcome: "rejected" };
      const ok = await this.store.recordDeviceEvent(event, receivedAt);
      return { outcome: ok ? "accepted" : "rejected" };
    }

    const sha256 = eventPayloadSha256(event);
    type BufferAction =
      | { kind: "none" }
      | { kind: "set"; value: CatalogAccumulator }
      | { kind: "clear" };

    const txResult = await this.store.transaction<{
      outcome: "accepted" | "duplicate" | "conflict" | "rejected";
      bufferAction: BufferAction;
      restartSync: boolean;
      nextSyncCursor?: number;
      rollbackDetected: boolean;
      decision?: D;
    }>(async () => {
      const device = await this.store.get(event.device_id);
      if (
        !device ||
        device.status !== "active" ||
        !device.paired ||
        !device.token_hash
      )
        return {
          outcome: "rejected",
          bufferAction: { kind: "none" },
          restartSync: false,
          rollbackDetected: false,
        };

      const [dedup] = await this.store.query<{
        event_type: string;
        payload_sha256: string;
      }>(
        `SELECT event_type,payload_sha256 FROM event_dedup
         WHERE device_id=? AND event_id=? FOR UPDATE`,
        [event.device_id, event.event_id],
      );
      if (dedup) {
        return {
          outcome:
            dedup.event_type === event.type && dedup.payload_sha256 === sha256
              ? "duplicate"
              : "conflict",
          bufferAction: { kind: "none" },
          restartSync: false,
          rollbackDetected: false,
        };
      }

      // Tương thích bản ghi device_events đã tồn tại từ DB v3–v5 trước khi nâng lên v6.
      if (event.type === "device.test") {
        const [prior] = await this.store.query(
          `SELECT boot_id,event_type,
                  TIMESTAMPDIFF(MICROSECOND,'1970-01-01',occurred_at) DIV 1000 AS occurred_ms,
                  CAST(payload AS CHAR) AS payload
           FROM device_events WHERE device_id=? AND event_id=? FOR UPDATE`,
          [event.device_id, event.event_id],
        );
        const occurred =
          event.timestamp === null ? null : Date.parse(event.timestamp);
        if (prior) {
          const payload = JSON.parse(prior.payload);
          const same =
            prior.boot_id === event.boot_id &&
            prior.event_type === event.type &&
            (prior.occurred_ms === null
              ? occurred === null
              : Number(prior.occurred_ms) === occurred) &&
            Object.keys(payload).length === 2 &&
            payload.source === event.payload.source &&
            payload.seq === event.payload.seq;
          if (!same)
            return {
              outcome: "conflict",
              bufferAction: { kind: "none" },
              restartSync: false,
              rollbackDetected: false,
            };
          await this.store.query(
            `INSERT INTO event_dedup(device_id,event_id,event_type,payload_sha256,received_at)
             VALUES(?,?,?,?,?)`,
            [
              event.device_id,
              event.event_id,
              event.type,
              sha256,
              new Date(receivedAt),
            ],
          );
          return {
            outcome: "duplicate",
            bufferAction: { kind: "none" },
            restartSync: false,
            rollbackDetected: false,
          };
        }
      }

      await this.store.query(
        `INSERT INTO event_dedup(device_id,event_id,event_type,payload_sha256,received_at)
         VALUES(?,?,?,?,?)`,
        [
          event.device_id,
          event.event_id,
          event.type,
          sha256,
          new Date(receivedAt),
        ],
      );

      let bufferAction: BufferAction = { kind: "none" };
      let restartSync = false;
      let nextSyncCursor: number | undefined;
      let rollbackDetected = false;
      let decision: D | undefined;

      if (event.type === "device.test") {
        const occurred =
          event.timestamp === null ? null : Date.parse(event.timestamp);
        await this.store.query(
          `INSERT INTO device_events
           (device_id,event_id,boot_id,event_type,occurred_at,received_at,payload)
           VALUES(?,?,?,?,?,?,?)`,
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
      } else if (event.type === "face.command_result") {
        rollbackDetected = await this.applyCommandResultInTx(event, receivedAt);
      } else if (event.type === "face.catalog") {
        const res = await this.applyCatalogInTx(event, receivedAt);
        rollbackDetected = res.rollback;
        bufferAction = res.bufferAction;
        restartSync = res.restartSync;
        nextSyncCursor = res.nextSyncCursor;
      } else {
        const occurred =
          event.timestamp === null ? null : Date.parse(event.timestamp);
        await this.store.query(
          `INSERT INTO face_events
           (device_id,event_id,boot_id,event_type,user_id,template_id,score,margin,
            store_epoch,generation,seq,occurred_at,received_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            event.device_id,
            event.event_id,
            event.boot_id,
            event.type,
            event.payload.user_id,
            event.payload.template_id,
            event.payload.score,
            event.payload.margin,
            event.payload.store_epoch,
            event.payload.generation,
            event.payload.seq,
            occurred === null ? null : new Date(occurred),
            new Date(receivedAt),
          ],
        );
        if (decide && event.type === "face.recognized") decision = await decide(event);
      }

      return {
        outcome: "accepted",
        bufferAction,
        restartSync,
        nextSyncCursor,
        rollbackDetected,
        decision,
      };
    });

    const { outcome, bufferAction, restartSync, nextSyncCursor, rollbackDetected, decision } = txResult;
    // Chỉ cập nhật buffer RAM sau khi transaction MariaDB đã COMMIT thành công.
    if (outcome === "accepted") {
      if (bufferAction.kind === "set") {
        this.catalogBuffers.set(event.device_id, bufferAction.value);
      } else if (bufferAction.kind === "clear") {
        this.catalogBuffers.delete(event.device_id);
      }
    }
    if (rollbackDetected)
      this.onEvent(event.device_id, "STORE_ROLLBACK_DETECTED");
    if (outcome === "conflict")
      this.onEvent(event.device_id, "MQTT_EVENT_CONFLICT");

    return { outcome, restartSync, nextSyncCursor: nextSyncCursor ?? null, rollbackDetected, decision };
  }

  private async upsertFaceTemplateInTx(
    deviceId: string,
    storeEpoch: number,
    templateId: number,
    userId: string,
    nowDate: Date,
    resetEnrolledAt: boolean,
    // Chỉ kết quả enroll mới ghi pose_tag; catalog (undefined) giữ nguyên giá trị cũ.
    poseTag?: string | null,
  ): Promise<void> {
    const existing = await this.store.query(
      `SELECT 1 FROM face_templates
       WHERE device_id=? AND store_epoch=? AND template_id=? FOR UPDATE`,
      [deviceId, storeEpoch, templateId],
    );
    if (existing.length) {
      if (resetEnrolledAt) {
        await this.store.query(
          `UPDATE face_templates
           SET user_id=?,status='active',enrolled_at=?,deleted_at=NULL,updated_at=?,pose_tag=?
           WHERE device_id=? AND store_epoch=? AND template_id=?`,
          [userId, nowDate, nowDate, poseTag ?? null, deviceId, storeEpoch, templateId],
        );
      } else {
        await this.store.query(
          `UPDATE face_templates
           SET user_id=?,status='active',deleted_at=NULL,updated_at=?
           WHERE device_id=? AND store_epoch=? AND template_id=?`,
          [userId, nowDate, deviceId, storeEpoch, templateId],
        );
      }
    } else {
      await this.store.query(
        `INSERT INTO face_templates
         (device_id,store_epoch,template_id,user_id,status,enrolled_at,deleted_at,updated_at,pose_tag)
         VALUES(?,?,?,?,'active',?,NULL,?,?)`,
        [deviceId, storeEpoch, templateId, userId, nowDate, nowDate, poseTag ?? null],
      );
    }
  }

  private async applyCommandResultInTx(
    event: FaceCommandResultEvent,
    receivedAt: number,
  ): Promise<boolean> {
    const p = event.payload;
    const nowDate = new Date(receivedAt);
    const { rollback } = await this.observeStoreStateInTx(
      event.device_id,
      {
        epoch: p.store_epoch,
        generation: p.generation,
        health: p.store_health,
        count: p.count,
      },
      receivedAt,
    );

    const [cmd] = await this.store.query<FaceCommandRow>(
      `SELECT id,command_type,user_id,template_id,status
       FROM face_commands WHERE id=? AND device_id=? FOR UPDATE`,
      [p.command_id, event.device_id],
    );

    if (cmd && cmd.status !== "completed" && cmd.status !== "failed") {
      if (p.outcome === "completed") {
        await this.store.query(
          `UPDATE face_commands
           SET status='completed',error_code=NULL,result_template_id=?,result_template_count=?,
               result_removed=?,result_epoch=?,result_generation=?,finished_at=?,updated_at=?
           WHERE id=?`,
          [
            p.template_id,
            p.command_type === "face.enroll" && p.template_id !== null
              ? (p.template_ids?.length ?? 1)
              : null,
            p.removed,
            p.store_epoch,
            p.generation,
            nowDate,
            nowDate,
            cmd.id,
          ],
        );
      } else if (p.outcome === "failed") {
        await this.store.query(
          `UPDATE face_commands
           SET status='failed',error_code=?,result_template_id=?,result_removed=?,
               result_epoch=?,result_generation=?,finished_at=?,updated_at=?
           WHERE id=?`,
          [
            p.error_code,
            p.template_id,
            p.removed,
            p.store_epoch,
            p.generation,
            nowDate,
            nowDate,
            cmd.id,
          ],
        );
      } else {
        await this.store.query(
          `UPDATE face_commands
           SET status='unconfirmed',error_code=?,result_template_id=?,result_removed=?,
               result_epoch=?,result_generation=?,finished_at=NULL,updated_at=?
           WHERE id=?`,
          [
            p.error_code ?? "commit_unknown",
            p.template_id,
            p.removed,
            p.store_epoch,
            p.generation,
            nowDate,
            cmd.id,
          ],
        );
      }
    }

    // Đồng bộ metadata mẫu khuôn mặt khi lệnh sửa kho hoàn tất (kể cả đến muộn sau unconfirmed).
    if (p.outcome === "completed") {
      if (
        p.command_type === "face.enroll" &&
        p.template_id !== null &&
        p.user_id !== null
      ) {
        // multi_5: 5 dòng (template_ids[i], pose_tags[i]) trong cùng transaction.
        const ids = p.template_ids ?? [p.template_id];
        for (const [i, templateId] of ids.entries())
          await this.upsertFaceTemplateInTx(
            event.device_id,
            p.store_epoch,
            templateId,
            p.user_id,
            nowDate,
            true,
            p.pose_tags?.[i] ?? null,
          );
      } else if (p.command_type === "face.delete_template") {
        const templateId = p.template_id ?? cmd?.template_id ?? null;
        if (templateId !== null) {
          await this.store.query(
            `UPDATE face_templates
             SET status='deleted',deleted_at=?,updated_at=?
             WHERE device_id=? AND template_id=? AND status='active'`,
            [nowDate, nowDate, event.device_id, templateId],
          );
        }
      } else if (p.command_type === "face.delete_user") {
        const userId = p.user_id ?? cmd?.user_id ?? null;
        if (userId !== null) {
          await this.store.query(
            `UPDATE face_templates
             SET status='deleted',deleted_at=?,updated_at=?
             WHERE device_id=? AND user_id=? AND status='active'`,
            [nowDate, nowDate, event.device_id, userId],
          );
        }
      } else if (p.command_type === "face.wipe") {
        await this.store.query(
          `UPDATE face_templates
           SET status='deleted',deleted_at=?,updated_at=?
           WHERE device_id=? AND status='active'`,
          [nowDate, nowDate, event.device_id],
        );
      }
    }

    return rollback;
  }

  private async applyCatalogInTx(
    event: FaceCatalogEvent,
    receivedAt: number,
  ): Promise<{
    rollback: boolean;
    bufferAction:
      | { kind: "none" }
      | { kind: "set"; value: CatalogAccumulator }
      | { kind: "clear" };
    restartSync: boolean;
    nextSyncCursor?: number;
  }> {
    const p = event.payload;
    const nowDate = new Date(receivedAt);
    const existing = this.catalogBuffers.get(event.device_id);
    const [command] = await this.store.query(
      `SELECT id FROM face_commands
       WHERE id=? AND device_id=? AND target_boot_id=? AND cursor_value=?
         AND command_type='face.sync' AND dispatched_at IS NOT NULL
         AND status IN ('pending','sent') FOR UPDATE`,
      [p.command_id, event.device_id, event.boot_id, p.cursor],
    );
    if (!command)
      return { rollback: false, bufferAction: { kind: "none" }, restartSync: false };

    let acc: CatalogAccumulator;
    if (p.cursor === 0) {
      acc = {
        bootId: event.boot_id,
        epoch: p.store_epoch,
        generation: p.generation,
        nextCursor: 0,
        items: new Map<number, string>(),
      };
    } else if (
      existing &&
      existing.bootId === event.boot_id &&
      existing.epoch === p.store_epoch &&
      existing.generation === p.generation &&
      existing.nextCursor === p.cursor
    ) {
      acc = {
        bootId: existing.bootId,
        epoch: existing.epoch,
        generation: existing.generation,
        nextCursor: existing.nextCursor,
        items: new Map(existing.items),
      };
    } else {
      // Stamp (epoch/generation) đổi giữa các trang hoặc sai cursor: hủy bộ đệm và yêu cầu đồng bộ lại.
      const { rollback } = await this.observeStoreStateInTx(
        event.device_id,
        {
          epoch: p.store_epoch,
          generation: p.generation,
          health: p.store_health,
        },
        receivedAt,
      );
      await this.store.query(
        `UPDATE face_commands
         SET status='failed',error_code='SYNC_STAMP_CHANGED',finished_at=?,updated_at=?
         WHERE id=? AND device_id=? AND command_type='face.sync'
           AND status IN ('pending','sent')`,
        [nowDate, nowDate, p.command_id, event.device_id],
      );
      return {
        rollback,
        bufferAction: { kind: "clear" },
        restartSync: true,
      };
    }

    for (const item of p.items) {
      acc.items.set(item.template_id, item.user_id);
    }

    await this.store.query(
      `UPDATE face_commands
       SET status='completed',error_code=NULL,result_epoch=?,result_generation=?,
           finished_at=?,updated_at=?
       WHERE id=?`,
      [p.store_epoch, p.generation, nowDate, nowDate, p.command_id],
    );

    if (p.next_cursor !== null) {
      acc.nextCursor = p.next_cursor;
      const { rollback } = await this.observeStoreStateInTx(
        event.device_id,
        {
          epoch: p.store_epoch,
          generation: p.generation,
          health: p.store_health,
        },
        receivedAt,
      );
      return {
        rollback,
        bufferAction: { kind: "set", value: acc },
        restartSync: false,
        nextSyncCursor: p.next_cursor,
      };
    }

    // Trang cuối (next_cursor === null): đối soát toàn bộ face_templates trong cùng transaction.
    const { rollback } = await this.observeStoreStateInTx(
      event.device_id,
      {
        epoch: p.store_epoch,
        generation: p.generation,
        health: p.store_health,
        count: acc.items.size,
      },
      receivedAt,
    );

    const activeIds = [...acc.items.keys()];
    if (activeIds.length === 0) {
      await this.store.query(
        `UPDATE face_templates
         SET status='deleted',deleted_at=?,updated_at=?
         WHERE device_id=? AND status='active'`,
        [nowDate, nowDate, event.device_id],
      );
    } else {
      const placeholders = activeIds.map(() => "?").join(",");
      await this.store.query(
        `UPDATE face_templates
         SET status='deleted',deleted_at=?,updated_at=?
         WHERE device_id=? AND status='active'
           AND (store_epoch<>? OR template_id NOT IN (${placeholders}))`,
        [nowDate, nowDate, event.device_id, p.store_epoch, ...activeIds],
      );
    }

    for (const [templateId, userId] of acc.items) {
      await this.upsertFaceTemplateInTx(
        event.device_id,
        p.store_epoch,
        templateId,
        userId,
        nowDate,
        false,
      );
    }

    // Giải tỏa trạng thái cần đối soát cho các lệnh unconfirmed trước đó (giữ nguyên status='unconfirmed' để kiểm toán).
    await this.store.query(
      `UPDATE face_commands
       SET finished_at=?,updated_at=?
       WHERE device_id=? AND status='unconfirmed' AND finished_at IS NULL`,
      [nowDate, nowDate, event.device_id],
    );

    return {
      rollback,
      bufferAction: { kind: "clear" },
      restartSync: false,
    };
  }

  async handleResult(device: string, result: FaceResultMessage): Promise<void> {
    if (this.store.schemaVersion < 8) return;
    const nowDate = new Date(this.now());
    const [cmd] = await this.store.query<FaceCommandRow>(
      `SELECT id,command_type,status FROM face_commands
       WHERE id=? AND device_id=? AND target_boot_id=? AND dispatched_at IS NOT NULL`,
      [result.command_id, device, result.boot_id],
    );
    if (!cmd || cmd.command_type !== result.type) return;
    if (result.status === "capturing") {
      if (cmd.status === "pending" || cmd.status === "sent") {
        await this.store.query(
          `UPDATE face_commands SET status='capturing',updated_at=?
           WHERE id=? AND status IN ('pending','sent')`,
          [nowDate, cmd.id],
        );
      }
      return;
    }
    if (
      cmd.status === "pending" ||
      cmd.status === "sent" ||
      cmd.status === "capturing"
    ) {
      await this.store.query(
        `UPDATE face_commands SET status='failed',error_code=?,finished_at=?,updated_at=?
         WHERE id=? AND status IN ('pending','sent','capturing')`,
        [result.error_code, nowDate, nowDate, cmd.id],
      );
    }
  }

  async expire(): Promise<void> {
    if (this.store.schemaVersion < 8) return;
    const nowDate = new Date(this.now());
    // 1. Lệnh chưa từng được gửi MQTT và đã hết command_expires_at → timed_out.
    await this.store.query(
      `UPDATE face_commands
       SET status='timed_out',error_code=COALESCE(error_code,'COMMAND_EXPIRED'),
           finished_at=?,updated_at=?
       WHERE status='pending' AND dispatched_at IS NULL AND command_expires_at<=?`,
      [nowDate, nowDate, nowDate],
    );
    // 2. face.sync chỉ đọc quá result_expires_at → timed_out.
    await this.store.query(
      `UPDATE face_commands
       SET status='timed_out',error_code=COALESCE(error_code,'RESULT_TIMEOUT'),
           finished_at=?,updated_at=?
       WHERE command_type='face.sync' AND status IN ('pending','sent')
         AND result_expires_at<=?`,
      [nowDate, nowDate, nowDate],
    );
    // 3. Lệnh sửa kho đã gửi MQTT nhưng quá result_expires_at chưa có kết quả cuối → unconfirmed (chặn gửi mù).
    await this.store.query(
      `UPDATE face_commands
       SET status='unconfirmed',error_code=COALESCE(error_code,'RESULT_TIMEOUT'),
           finished_at=NULL,updated_at=?
       WHERE command_type IN (${mutatingTypesSql})
         AND dispatched_at IS NOT NULL
         AND status IN ('pending','sent','capturing')
         AND result_expires_at<=?`,
      [nowDate, nowDate],
    );
  }

  async revokeDevice(deviceId: string): Promise<void> {
    if (this.store.schemaVersion < 8) return;
    const nowDate = new Date(this.now());
    await this.store.query(
      `UPDATE face_commands
       SET status='failed',error_code='REVOKED',finished_at=?,updated_at=?
       WHERE device_id=? AND status='pending' AND dispatched_at IS NULL`,
      [nowDate, nowDate, deviceId],
    );
    await this.store.query(
      `UPDATE face_commands
       SET status='unconfirmed',error_code='REVOKED',finished_at=NULL,updated_at=?
       WHERE device_id=? AND command_type IN (${mutatingTypesSql})
         AND status IN ('sent','capturing')`,
      [nowDate, deviceId],
    );
    this.catalogBuffers.delete(deviceId);
  }

  async pendingForDispatch(): Promise<FaceCommandRow[]> {
    if (this.store.schemaVersion < 8) return [];
    return this.store.query<FaceCommandRow>(
      `SELECT id,device_id,account_id,user_id,template_id,command_type,target_boot_id,
              expected_epoch,expected_generation,capture_timeout_s,enroll_mode,allow_recovery,
              cursor_value,status,issued_at,command_expires_at,result_expires_at
       FROM face_commands
       WHERE status='pending' AND dispatched_at IS NULL AND command_expires_at>?
       ORDER BY issued_at,id LIMIT 16`,
      [new Date(this.now())],
    );
  }

  async checkDispatchOwnership(row: FaceCommandRow): Promise<boolean> {
    const owner = await this.store.query(
      "SELECT 1 FROM device_owners WHERE account_id=? AND device_id=?",
      [row.account_id, row.device_id],
    );
    if (!owner.length) return false;
    if (row.user_id !== null) {
      const member = await this.store.query(
        "SELECT 1 FROM device_users WHERE device_id=? AND user_id=? AND status='active'",
        [row.device_id, row.user_id],
      );
      if (!member.length) return false;
    }
    return true;
  }

  async markOwnerRevoked(commandId: string): Promise<void> {
    const nowDate = new Date(this.now());
    await this.store.query(
      `UPDATE face_commands
       SET status='failed',error_code='OWNER_REVOKED',finished_at=?,updated_at=?
       WHERE id=? AND status='pending' AND dispatched_at IS NULL`,
      [nowDate, nowDate, commandId],
    );
  }

  async prepareDispatchPayload(row: FaceCommandRow): Promise<string | null> {
    const issuedMs = parseDbUtc(row.issued_at);
    const expiresMs = parseDbUtc(row.command_expires_at);
    let payload: string;
    switch (row.command_type) {
      case "face.enroll": {
        if (
          !row.user_id ||
          row.capture_timeout_s === null ||
          row.expected_epoch === null ||
          row.expected_generation === null
        )
          return null;
        const [user] = await this.store.query<{ display_name: string }>(
          "SELECT display_name FROM users WHERE id=?",
          [row.user_id],
        );
        if (!user) return null;
        payload = serializeFaceCommand({
          device_id: row.device_id,
          command_id: row.id,
          target_boot_id: row.target_boot_id,
          issued_at: issuedMs,
          command_expires_at: expiresMs,
          type: "face.enroll",
          payload: {
            user_id: row.user_id,
            display_name: faceDisplayName(user.display_name),
            capture_timeout_s: Number(row.capture_timeout_s),
            expected_epoch: Number(row.expected_epoch),
            expected_generation: Number(row.expected_generation),
            ...(row.enroll_mode === "multi_5" ? { enroll_mode: "multi_5" as const } : {}),
          },
        });
        break;
      }
      case "face.delete_template": {
        if (
          row.template_id === null ||
          row.expected_epoch === null ||
          row.expected_generation === null
        )
          return null;
        payload = serializeFaceCommand({
          device_id: row.device_id,
          command_id: row.id,
          target_boot_id: row.target_boot_id,
          issued_at: issuedMs,
          command_expires_at: expiresMs,
          type: "face.delete_template",
          payload: {
            template_id: Number(row.template_id),
            expected_epoch: Number(row.expected_epoch),
            expected_generation: Number(row.expected_generation),
          },
        });
        break;
      }
      case "face.delete_user": {
        if (
          !row.user_id ||
          row.expected_epoch === null ||
          row.expected_generation === null
        )
          return null;
        payload = serializeFaceCommand({
          device_id: row.device_id,
          command_id: row.id,
          target_boot_id: row.target_boot_id,
          issued_at: issuedMs,
          command_expires_at: expiresMs,
          type: "face.delete_user",
          payload: {
            user_id: row.user_id,
            expected_epoch: Number(row.expected_epoch),
            expected_generation: Number(row.expected_generation),
          },
        });
        break;
      }
      case "face.wipe": {
        if (row.expected_epoch === null || row.expected_generation === null)
          return null;
        payload = serializeFaceCommand({
          device_id: row.device_id,
          command_id: row.id,
          target_boot_id: row.target_boot_id,
          issued_at: issuedMs,
          command_expires_at: expiresMs,
          type: "face.wipe",
          payload: {
            expected_epoch: Number(row.expected_epoch),
            expected_generation: Number(row.expected_generation),
            allow_recovery: Boolean(row.allow_recovery),
          },
        });
        break;
      }
      case "face.sync": {
        payload = serializeFaceCommand({
          device_id: row.device_id,
          command_id: row.id,
          target_boot_id: row.target_boot_id,
          issued_at: issuedMs,
          command_expires_at: expiresMs,
          type: "face.sync",
          payload: {
            cursor: Number(row.cursor_value ?? 0),
          },
        });
        break;
      }
    }
    const nowDate = new Date(this.now());
    await this.store.query(
      `UPDATE face_commands SET dispatched_at=?,updated_at=?
       WHERE id=? AND dispatched_at IS NULL`,
      [nowDate, nowDate, row.id],
    );
    return payload;
  }

  async markSent(commandId: string): Promise<void> {
    const nowDate = new Date(this.now());
    await this.store.query(
      `UPDATE face_commands SET status='sent',updated_at=?
       WHERE id=? AND status='pending'`,
      [nowDate, commandId],
    );
  }

  // --- API quản lý danh bạ theo kit (P0-4) ---

  async listKitUsers(accountId: string, deviceId: string) {
    this.requireV8();
    identifier(deviceId);
    await this.store.requireOwner(accountId, deviceId);
    const rows = await this.store.query(
      `SELECT du.user_id, u.display_name, du.status, du.created_at, du.updated_at,
              COUNT(ft.template_id) AS template_count
       FROM device_users du
       JOIN users u ON u.id=du.user_id
       LEFT JOIN face_templates ft
         ON ft.device_id=du.device_id AND ft.user_id=du.user_id AND ft.status='active'
       WHERE du.device_id=?
       GROUP BY du.user_id, u.display_name, du.status, du.created_at, du.updated_at
       ORDER BY du.created_at DESC, du.user_id`,
      [deviceId],
    );
    return rows.map((row) => ({
      user_id: String(row.user_id),
      display_name: String(row.display_name),
      status: String(row.status),
      template_count: Number(row.template_count),
      created_at: toIsoOrNull(row.created_at),
      updated_at: toIsoOrNull(row.updated_at),
    }));
  }

  async createKitUser(accountId: string, deviceId: string, input: unknown) {
    this.requireV8();
    identifier(deviceId);
    await this.store.requireOwner(accountId, deviceId);
    const body = record(input);
    const displayName = faceDisplayName(body.display_name);
    const userId = randomUUID();
    return this.store.transaction(async () => {
      const device = await this.store.get(deviceId);
      if (!device) throw new Error("MQTT_KIT_UNCLAIMED");
      await this.store.query(
        "INSERT INTO users(id,display_name,status) VALUES(?,?,'active')",
        [userId, displayName],
      );
      await this.store.query(
        `INSERT INTO device_users(device_id,user_id,created_by_account_id,status)
         VALUES(?,?,?,'active')`,
        [deviceId, userId, accountId],
      );
      return {
        user_id: userId,
        device_id: deviceId,
        display_name: displayName,
        status: "active",
        template_count: 0,
      };
    });
  }

  // --- API trạng thái & lệnh Face AI ---

  async deviceFaceSummaryMap(deviceIds: string[]) {
    const map = new Map<
      string,
      {
        epoch: number;
        generation: number;
        health: string;
        count: number;
        rollback_detected: boolean;
        sync_required: boolean;
      }
    >();
    if (this.store.schemaVersion < 8 || deviceIds.length === 0) return map;
    const placeholders = deviceIds.map(() => "?").join(",");
    const states = await this.store.query<FaceDeviceStateRow>(
      `SELECT device_id,last_known_epoch,last_known_generation,last_health,last_count,
              rollback_detected_at,rollback_cleared_at
       FROM device_face_state WHERE device_id IN (${placeholders})`,
      deviceIds,
    );
    const unconfirmed = await this.store.query<{ device_id: string }>(
      `SELECT DISTINCT device_id FROM face_commands
       WHERE device_id IN (${placeholders}) AND status='unconfirmed' AND finished_at IS NULL`,
      deviceIds,
    );
    const syncSet = new Set(unconfirmed.map((r) => r.device_id));
    for (const s of states) {
      map.set(s.device_id, {
        epoch: Number(s.last_known_epoch),
        generation: Number(s.last_known_generation),
        health: s.last_health,
        count: Number(s.last_count),
        rollback_detected:
          s.rollback_detected_at !== null && s.rollback_cleared_at === null,
        sync_required: syncSet.has(s.device_id),
      });
    }
    for (const id of syncSet) {
      if (!map.has(id)) {
        map.set(id, {
          epoch: 0,
          generation: 0,
          health: "healthy",
          count: 0,
          rollback_detected: false,
          sync_required: true,
        });
      }
    }
    return map;
  }

  async getKitFaceStatus(
    accountId: string,
    deviceId: string,
    live: LiveDeviceSnapshot | undefined,
  ) {
    this.requireV8();
    identifier(deviceId);
    await this.store.requireOwner(accountId, deviceId);
    // Chỉ đọc: hết hạn lệnh do sweep (MqttBackend.dispatch) xử lý, chậm tối đa một chu kỳ.
    const [stateRow] = await this.store.query<FaceDeviceStateRow>(
      `SELECT device_id,last_known_epoch,last_known_generation,last_health,last_count,
              rollback_detected_at,rollback_observed_epoch,rollback_observed_generation,
              rollback_cleared_at,rollback_cleared_by_account_id,updated_at
       FROM device_face_state WHERE device_id=?`,
      [deviceId],
    );
    const templates = await this.store.query(
      `SELECT ft.store_epoch,ft.template_id,ft.user_id,ft.pose_tag,ft.enrolled_at,ft.updated_at,
              u.display_name
       FROM face_templates ft
       LEFT JOIN device_users du
         ON du.device_id=ft.device_id AND du.user_id=ft.user_id
       LEFT JOIN users u
         ON u.id=du.user_id
       WHERE ft.device_id=? AND ft.status='active'
       ORDER BY ft.template_id ASC`,
      [deviceId],
    );
    const commands = await this.store.query<FaceCommandRow>(
      `SELECT id,device_id,account_id,user_id,template_id,command_type,target_boot_id,
              expected_epoch,expected_generation,capture_timeout_s,enroll_mode,allow_recovery,
              cursor_value,status,error_code,result_template_id,result_template_count,
              result_removed,result_epoch,result_generation,issued_at,command_expires_at,result_expires_at,dispatched_at,finished_at,updated_at
       FROM face_commands WHERE device_id=?
       ORDER BY issued_at DESC,id DESC LIMIT 30`,
      [deviceId],
    );
    const [unconfirmed] = await this.store.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM face_commands
       WHERE device_id=? AND status='unconfirmed' AND finished_at IS NULL`,
      [deviceId],
    );
    const capability = !!(live?.online && live.face);
    const rollbackDetected = !!(
      stateRow &&
      stateRow.rollback_detected_at !== null &&
      stateRow.rollback_cleared_at === null
    );
    const syncRequired = Number(unconfirmed?.n ?? 0) > 0;
    return {
      device_id: deviceId,
      capability: {
        supported: capability,
        proto_v: live?.face?.proto_v ?? null,
        online: !!live?.online,
        boot_id: live?.boot_id ?? null,
      },
      presence_face: live?.face ?? null,
      state: stateRow
        ? {
            last_known_epoch: Number(stateRow.last_known_epoch),
            last_known_generation: Number(stateRow.last_known_generation),
            last_health: stateRow.last_health,
            last_count: Number(stateRow.last_count),
            rollback_detected: rollbackDetected,
            rollback_detected_at: toIsoOrNull(stateRow.rollback_detected_at),
            rollback_observed_epoch:
              stateRow.rollback_observed_epoch === null
                ? null
                : Number(stateRow.rollback_observed_epoch),
            rollback_observed_generation:
              stateRow.rollback_observed_generation === null
                ? null
                : Number(stateRow.rollback_observed_generation),
            rollback_cleared_at: toIsoOrNull(stateRow.rollback_cleared_at),
            rollback_cleared_by_account_id:
              stateRow.rollback_cleared_by_account_id,
            updated_at: toIsoOrNull(stateRow.updated_at),
          }
        : null,
      rollback_detected: rollbackDetected,
      sync_required: syncRequired,
      templates: templates.map((t) => ({
        store_epoch: Number(t.store_epoch),
        template_id: Number(t.template_id),
        user_id: String(t.user_id),
        pose_tag: t.pose_tag === null ? null : String(t.pose_tag),
        display_name: t.display_name ? String(t.display_name) : null,
        enrolled_at: toIsoOrNull(t.enrolled_at),
        updated_at: toIsoOrNull(t.updated_at),
      })),
      commands: commands.map((c) => this.formatCommand(c)),
    };
  }

  private formatCommand(c: FaceCommandRow) {
    return {
      id: c.id,
      device_id: c.device_id,
      command_type: c.command_type,
      user_id: c.user_id,
      template_id: c.template_id === null ? null : Number(c.template_id),
      target_boot_id: c.target_boot_id,
      expected_epoch:
        c.expected_epoch === null ? null : Number(c.expected_epoch),
      expected_generation:
        c.expected_generation === null ? null : Number(c.expected_generation),
      capture_timeout_s:
        c.capture_timeout_s === null ? null : Number(c.capture_timeout_s),
      enroll_mode: c.enroll_mode ?? null,
      allow_recovery: Boolean(c.allow_recovery),
      status: c.status,
      error_code: c.error_code,
      result_template_id:
        c.result_template_id === null ? null : Number(c.result_template_id),
      result_template_count:
        c.result_template_count == null ? null : Number(c.result_template_count),
      result_removed:
        c.result_removed === null ? null : Number(c.result_removed),
      result_epoch: c.result_epoch === null ? null : Number(c.result_epoch),
      result_generation:
        c.result_generation === null ? null : Number(c.result_generation),
      issued_at: toIsoOrNull(c.issued_at),
      command_expires_at: toIsoOrNull(c.command_expires_at),
      result_expires_at: toIsoOrNull(c.result_expires_at),
      dispatched_at: toIsoOrNull(c.dispatched_at),
      finished_at: toIsoOrNull(c.finished_at),
      updated_at: toIsoOrNull(c.updated_at),
    };
  }

  private async assertMutableReadyInTx(
    accountId: string,
    deviceId: string,
    live: LiveDeviceSnapshot | undefined,
    expectedEpoch: number,
    expectedGeneration: number,
  ): Promise<{ bootId: string }> {
    await this.store.requireOwner(accountId, deviceId);
    const device = await this.store.get(deviceId);
    if (
      !device ||
      device.status !== "active" ||
      !device.paired ||
      !device.token_hash
    )
      throw new Error("MQTT_KIT_UNCLAIMED");
    if (!live?.online || !live.boot_id) throw new Error("MQTT_OFFLINE");
    if (!live.face) throw new Error("FACE_UNSUPPORTED");
    if (live.ota?.ota_state === "busy") throw new Error("OTA_BUSY");
    if (live.ota?.ota_state === "pending_verify")
      throw new Error("OTA_PENDING_VERIFY");

    const [stateRow] = await this.store.query<FaceDeviceStateRow>(
      `SELECT last_known_epoch,last_known_generation,rollback_detected_at,rollback_cleared_at
       FROM device_face_state WHERE device_id=? FOR UPDATE`,
      [deviceId],
    );
    if (
      stateRow &&
      stateRow.rollback_detected_at !== null &&
      stateRow.rollback_cleared_at === null
    )
      throw new Error("STORE_ROLLBACK_DETECTED");

    const [unconfirmed] = await this.store.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM face_commands
       WHERE device_id=? AND status='unconfirmed' AND finished_at IS NULL`,
      [deviceId],
    );
    if (Number(unconfirmed?.n ?? 0) > 0) throw new Error("FACE_SYNC_REQUIRED");

    const [active] = await this.store.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM face_commands
       WHERE device_id=? AND status IN ('pending','sent','capturing')`,
      [deviceId],
    );
    if (Number(active?.n ?? 0) > 0) throw new Error("FACE_BUSY");

    const currentEpoch = Math.max(
      live.face.epoch,
      stateRow ? Number(stateRow.last_known_epoch) : 0,
    );
    const currentGen =
      stateRow && Number(stateRow.last_known_epoch) > live.face.epoch
        ? Number(stateRow.last_known_generation)
        : stateRow && Number(stateRow.last_known_epoch) === live.face.epoch
          ? Math.max(live.face.generation, Number(stateRow.last_known_generation))
          : live.face.generation;

    if (expectedEpoch !== currentEpoch || expectedGeneration !== currentGen)
      throw new Error("STALE_STATE");

    return { bootId: live.boot_id };
  }

  async enqueueEnroll(
    accountId: string,
    deviceId: string,
    live: LiveDeviceSnapshot | undefined,
    input: unknown,
  ) {
    this.requireV8();
    identifier(deviceId);
    const body = record(input);
    const userId = identifier(body.user_id);
    const expectedEpoch = requireNonNegSafeInt(body.expected_epoch);
    const expectedGeneration = requireNonNegSafeInt(body.expected_generation);
    // Mặc định multi_5 khi kit quảng bá proto_v 2, ngược lại single (tương thích v1.1).
    const protoV = live?.face?.proto_v ?? 1;
    const enrollMode =
      body.enroll_mode === undefined
        ? protoV >= 2
          ? "multi_5"
          : "single"
        : body.enroll_mode;
    if (enrollMode !== "single" && enrollMode !== "multi_5")
      throw new Error("INVALID_REQUEST");
    const captureTimeoutS =
      body.capture_timeout_s === undefined
        ? enrollMode === "multi_5"
          ? 60
          : 30
        : body.capture_timeout_s;
    if (!faceCaptureTimeoutValid(captureTimeoutS, enrollMode))
      throw new Error("INVALID_REQUEST");
    const slots = enrollMode === "multi_5" ? facePoseTags.length : 1;

    await this.expire();
    return this.store.transaction(async () => {
      const { bootId } = await this.assertMutableReadyInTx(
        accountId,
        deviceId,
        live,
        expectedEpoch,
        expectedGeneration,
      );
      const member = await this.store.query(
        "SELECT 1 FROM device_users WHERE device_id=? AND user_id=? AND status='active'",
        [deviceId, userId],
      );
      if (!member.length) throw new Error("USER_NOT_FOUND");
      // live.face đã được assertMutableReadyInTx xác nhận.
      const face = live!.face!;
      if (enrollMode === "multi_5" && face.proto_v < 2)
        throw new Error("UNSUPPORTED_ENROLL_MODE");
      // Mẫu 1 góc khó khớp khi đứng thấp/cao hoặc nghiêng đầu; kit hỗ trợ 5 góc thì bắt buộc dùng.
      if (enrollMode === "single" && face.proto_v >= 2)
        throw new Error("MULTI_5_REQUIRED");
      // Chặn sớm trước khi bắt người dùng đứng chụp; firmware vẫn tự kiểm lại.
      if (face.count + slots > face.capacity) throw new Error("DATABASE_FULL");
      const [owned] = await this.store.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM face_templates
         WHERE device_id=? AND store_epoch=? AND user_id=? AND status='active' FOR UPDATE`,
        // expectedEpoch đã được assertMutableReadyInTx đối chiếu với epoch hiện tại;
        // dòng epoch cũ chưa sync dọn không còn trên kit.
        [deviceId, expectedEpoch, userId],
      );
      if (Number(owned?.n ?? 0) + slots > 5) throw new Error("USER_LIMIT");

      const id = randomUUID();
      const issued = Math.floor(this.now() / 1000) * 1000;
      const commandExpires = issued + 30_000;
      const resultExpires = issued + (captureTimeoutS + 30) * 1000;
      await this.store.query(
        `INSERT INTO face_commands
         (id,device_id,account_id,user_id,command_type,target_boot_id,
          expected_epoch,expected_generation,capture_timeout_s,enroll_mode,allow_recovery,
          status,issued_at,command_expires_at,result_expires_at)
         VALUES(?,?,?,?,'face.enroll',?,?,?,?,?,0,'pending',?,?,?)`,
        [
          id,
          deviceId,
          accountId,
          userId,
          bootId,
          expectedEpoch,
          expectedGeneration,
          captureTimeoutS,
          enrollMode,
          new Date(issued),
          new Date(commandExpires),
          new Date(resultExpires),
        ],
      );
      const [row] = await this.store.query<FaceCommandRow>(
        "SELECT * FROM face_commands WHERE id=?",
        [id],
      );
      return this.formatCommand(row!);
    });
  }

  async enqueueDeleteTemplate(
    accountId: string,
    deviceId: string,
    templateIdRaw: string,
    live: LiveDeviceSnapshot | undefined,
    input: unknown,
  ) {
    this.requireV8();
    identifier(deviceId);
    if (!/^[1-9]\d{0,9}$/.test(templateIdRaw)) throw new Error("INVALID_REQUEST");
    const templateId = Number(templateIdRaw);
    if (!Number.isInteger(templateId) || templateId < 1 || templateId > 0xffffffff)
      throw new Error("INVALID_REQUEST");
    const body = record(input);
    const expectedEpoch = requireNonNegSafeInt(body.expected_epoch);
    const expectedGeneration = requireNonNegSafeInt(body.expected_generation);

    await this.expire();
    return this.store.transaction(async () => {
      const { bootId } = await this.assertMutableReadyInTx(
        accountId,
        deviceId,
        live,
        expectedEpoch,
        expectedGeneration,
      );
      const id = randomUUID();
      const issued = Math.floor(this.now() / 1000) * 1000;
      await this.store.query(
        `INSERT INTO face_commands
         (id,device_id,account_id,template_id,command_type,target_boot_id,
          expected_epoch,expected_generation,allow_recovery,status,
          issued_at,command_expires_at,result_expires_at)
         VALUES(?,?,?,?,'face.delete_template',?,?,?,0,'pending',?,?,?)`,
        [
          id,
          deviceId,
          accountId,
          templateId,
          bootId,
          expectedEpoch,
          expectedGeneration,
          new Date(issued),
          new Date(issued + 30_000),
          new Date(issued + 60_000),
        ],
      );
      const [row] = await this.store.query<FaceCommandRow>(
        "SELECT * FROM face_commands WHERE id=?",
        [id],
      );
      return this.formatCommand(row!);
    });
  }

  async enqueueDeleteUser(
    accountId: string,
    deviceId: string,
    userIdRaw: string,
    live: LiveDeviceSnapshot | undefined,
    input: unknown,
  ) {
    this.requireV8();
    identifier(deviceId);
    const userId = identifier(userIdRaw);
    const body = record(input);
    const expectedEpoch = requireNonNegSafeInt(body.expected_epoch);
    const expectedGeneration = requireNonNegSafeInt(body.expected_generation);

    await this.expire();
    return this.store.transaction(async () => {
      const { bootId } = await this.assertMutableReadyInTx(
        accountId,
        deviceId,
        live,
        expectedEpoch,
        expectedGeneration,
      );
      const member = await this.store.query(
        "SELECT 1 FROM device_users WHERE device_id=? AND user_id=?",
        [deviceId, userId],
      );
      if (!member.length) throw new Error("USER_NOT_FOUND");

      const id = randomUUID();
      const issued = Math.floor(this.now() / 1000) * 1000;
      await this.store.query(
        `INSERT INTO face_commands
         (id,device_id,account_id,user_id,command_type,target_boot_id,
          expected_epoch,expected_generation,allow_recovery,status,
          issued_at,command_expires_at,result_expires_at)
         VALUES(?,?,?,?,'face.delete_user',?,?,?,0,'pending',?,?,?)`,
        [
          id,
          deviceId,
          accountId,
          userId,
          bootId,
          expectedEpoch,
          expectedGeneration,
          new Date(issued),
          new Date(issued + 30_000),
          new Date(issued + 60_000),
        ],
      );
      const [row] = await this.store.query<FaceCommandRow>(
        "SELECT * FROM face_commands WHERE id=?",
        [id],
      );
      return this.formatCommand(row!);
    });
  }

  async enqueueWipe(
    accountId: string,
    deviceId: string,
    live: LiveDeviceSnapshot | undefined,
    input: unknown,
  ) {
    this.requireV8();
    identifier(deviceId);
    const body = record(input);
    const expectedEpoch = requireNonNegSafeInt(body.expected_epoch);
    const expectedGeneration = requireNonNegSafeInt(body.expected_generation);
    if (typeof body.allow_recovery !== "boolean")
      throw new Error("INVALID_REQUEST");
    if (body.confirm !== deviceId)
      throw new Error("WIPE_CONFIRMATION_REQUIRED");

    await this.expire();
    return this.store.transaction(async () => {
      const { bootId } = await this.assertMutableReadyInTx(
        accountId,
        deviceId,
        live,
        expectedEpoch,
        expectedGeneration,
      );
      const id = randomUUID();
      const issued = Math.floor(this.now() / 1000) * 1000;
      await this.store.query(
        `INSERT INTO face_commands
         (id,device_id,account_id,command_type,target_boot_id,
          expected_epoch,expected_generation,allow_recovery,status,
          issued_at,command_expires_at,result_expires_at)
         VALUES(?,?,?,'face.wipe',?,?,?,?,'pending',?,?,?)`,
        [
          id,
          deviceId,
          accountId,
          bootId,
          expectedEpoch,
          expectedGeneration,
          body.allow_recovery ? 1 : 0,
          new Date(issued),
          new Date(issued + 30_000),
          new Date(issued + 60_000),
        ],
      );
      const [row] = await this.store.query<FaceCommandRow>(
        "SELECT * FROM face_commands WHERE id=?",
        [id],
      );
      return this.formatCommand(row!);
    });
  }

  async enqueueSync(
    accountId: string,
    deviceId: string,
    live: LiveDeviceSnapshot | undefined,
    cursor = 0,
  ) {
    this.requireV8();
    identifier(deviceId);
    await this.expire();
    return this.store.transaction(async () => {
      await this.store.requireOwner(accountId, deviceId);
      const device = await this.store.get(deviceId);
      if (
        !device ||
        device.status !== "active" ||
        !device.paired ||
        !device.token_hash
      )
        throw new Error("MQTT_KIT_UNCLAIMED");
      if (!live?.online || !live.boot_id) throw new Error("MQTT_OFFLINE");
      if (!live.face) throw new Error("FACE_UNSUPPORTED");
      const [active] = await this.store.query(
        `SELECT 1 FROM face_commands WHERE device_id=? AND command_type='face.sync'
         AND status IN ('pending','sent') LIMIT 1`,
        [deviceId],
      );
      if (active) throw new Error("FACE_BUSY");

      const id = randomUUID();
      const issued = Math.floor(this.now() / 1000) * 1000;
      await this.store.query(
        `INSERT INTO face_commands
         (id,device_id,account_id,command_type,target_boot_id,
          allow_recovery,cursor_value,status,issued_at,command_expires_at,result_expires_at)
         VALUES(?,?,?,'face.sync',?,0,?,'pending',?,?,?)`,
        [
          id,
          deviceId,
          accountId,
          live.boot_id,
          cursor,
          new Date(issued),
          new Date(issued + 30_000),
          new Date(issued + 60_000),
        ],
      );
      const [row] = await this.store.query<FaceCommandRow>(
        "SELECT * FROM face_commands WHERE id=?",
        [id],
      );
      return this.formatCommand(row!);
    });
  }

  async continueSyncPage(
    deviceId: string,
    previousCommandId: string,
    nextCursor: number,
    live: LiveDeviceSnapshot | undefined,
  ): Promise<void> {
    if (this.store.schemaVersion < 8) return;
    if (!live?.online || !live.boot_id || !live.face) return;
    const [prior] = await this.store.query<{
      account_id: string;
      target_boot_id: string;
    }>(
      `SELECT account_id,target_boot_id FROM face_commands
       WHERE id=? AND device_id=? AND command_type='face.sync'`,
      [previousCommandId, deviceId],
    );
    if (!prior) return;
    const cursor = prior.target_boot_id === live.boot_id ? nextCursor : 0;
    try {
      await this.enqueueSync(prior.account_id, deviceId, live, cursor);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !["FORBIDDEN", "MQTT_KIT_UNCLAIMED", "FACE_BUSY"].includes(error.message)
      )
        throw error;
    }
  }

  async acknowledgeRollback(accountId: string, deviceId: string) {
    this.requireV8();
    identifier(deviceId);
    return this.store.transaction(async () => {
      await this.store.requireOwner(accountId, deviceId);
      const [stateRow] = await this.store.query<FaceDeviceStateRow>(
        `SELECT device_id,last_known_epoch,last_known_generation,
                rollback_detected_at,rollback_observed_epoch,rollback_observed_generation,
                rollback_cleared_at
         FROM device_face_state WHERE device_id=? FOR UPDATE`,
        [deviceId],
      );
      if (
        !stateRow ||
        stateRow.rollback_detected_at === null ||
        stateRow.rollback_cleared_at !== null
      )
        throw new Error("ROLLBACK_NOT_ACTIVE");
      const nowDate = new Date(this.now());
      const nextEpoch =
        stateRow.rollback_observed_epoch !== null
          ? Number(stateRow.rollback_observed_epoch)
          : Number(stateRow.last_known_epoch);
      const nextGen =
        stateRow.rollback_observed_generation !== null
          ? Number(stateRow.rollback_observed_generation)
          : Number(stateRow.last_known_generation);
      await this.store.query(
        `UPDATE device_face_state
         SET last_known_epoch=?,
             last_known_generation=?,
             rollback_cleared_at=?,
             rollback_cleared_by_account_id=?,
             updated_at=?
         WHERE device_id=?`,
        [nextEpoch, nextGen, nowDate, accountId, nowDate, deviceId],
      );
      return {
        device_id: deviceId,
        rollback_cleared_at: nowDate.toISOString(),
        last_known_epoch: nextEpoch,
        last_known_generation: nextGen,
      };
    });
  }

  async listFaceEvents(
    accountId: string,
    deviceId: string,
    query: { limit?: unknown; offset?: unknown } = {},
  ) {
    this.requireV8();
    identifier(deviceId);
    await this.store.requireOwner(accountId, deviceId);
    const limitRaw = query.limit === undefined ? 50 : Number(query.limit);
    const offsetRaw = query.offset === undefined ? 0 : Number(query.offset);
    if (
      !Number.isInteger(limitRaw) ||
      limitRaw < 1 ||
      limitRaw > 200 ||
      !Number.isInteger(offsetRaw) ||
      offsetRaw < 0
    )
      throw new Error("INVALID_REQUEST");
    const rows = await this.store.query(
      `SELECT fe.device_id,fe.event_id,fe.boot_id,fe.event_type,fe.user_id,fe.template_id,
              fe.score,fe.margin,fe.store_epoch,fe.generation,fe.seq,fe.occurred_at,fe.received_at,
              u.display_name
       FROM face_events fe
       LEFT JOIN device_users du
         ON du.device_id=fe.device_id AND du.user_id=fe.user_id
       LEFT JOIN users u
         ON u.id=du.user_id
       WHERE fe.device_id=?
       ORDER BY fe.received_at DESC, fe.event_id DESC
       LIMIT ? OFFSET ?`,
      [deviceId, limitRaw, offsetRaw],
    );
    return rows.map((row) => ({
      device_id: String(row.device_id),
      event_id: String(row.event_id),
      boot_id: String(row.boot_id),
      event_type: String(row.event_type),
      user_id: row.user_id ? String(row.user_id) : null,
      display_name: row.display_name ? String(row.display_name) : null,
      template_id: row.template_id === null ? null : Number(row.template_id),
      score: row.score === null ? null : Number(row.score),
      margin: row.margin === null ? null : Number(row.margin),
      store_epoch: Number(row.store_epoch),
      generation: Number(row.generation),
      seq: Number(row.seq),
      occurred_at: toIsoOrNull(row.occurred_at),
      received_at: toIsoOrNull(row.received_at),
    }));
  }
}

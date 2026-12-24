import type { MqttConfig } from "./mqtt-config.ts";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import serveStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Store, StorageError } from "./store.ts";
import { KitService } from "./service.ts";
import { record, identifier } from "./protocol.ts";
import {
  AdminAuth,
  type AdminSession,
  csrfMatches,
  readSessionCookie,
  sessionCookie,
} from "./auth.ts";
import type { FastifyRequest } from "fastify";
import type { Command } from "./store.ts";
import {
  loadOtaAllowedSigners,
  Ota,
  OtaCooldownError,
  otaMaxSize,
  type OtaOptions,
} from "./ota.ts";
import { parseTotpKey } from "./totp.ts";

const errorMessages: Record<string, string> = {
  OTA_NOT_FOUND: "Không tìm thấy bản firmware hoặc liên kết tải đã hết hạn.",
  OTA_DISABLED: "OTA chưa bật hoặc kit chưa sẵn sàng cập nhật.",
  OTA_BUSY: "Kit đang có một lượt cập nhật firmware.",
  BODY_TOO_LARGE: "Dữ liệu gửi lên vượt quá kích thước cho phép.",
  OTA_SIZE_INVALID: "Kích thước ảnh firmware không hợp lệ.",
  OTA_SHA256_MISMATCH: "SHA-256 của ảnh không khớp.",
  OTA_IMAGE_INCOMPATIBLE:
    "Ảnh firmware không tương thích (thiếu descriptor v2 hoặc lệch profile của kit).",
  OTA_SIGNATURE_MISSING: "Ảnh firmware thiếu khối chữ ký Secure Boot v2.",
  OTA_SIGNER_UNKNOWN: "Khóa ký firmware không nằm trong danh sách cho phép.",
  OTA_DOWNGRADE_REJECTED:
    "Bản firmware có sàn bảo mật thấp hơn bản đang chạy trên kit.",
  OTA_COOLDOWN:
    "Kit vừa gặp lỗi OTA; hãy chờ hết 5 phút trước khi thử lại.",
  OTA_IMAGE_VALIDATION_FAILED:
    "Kit không xác thực được ảnh firmware (chữ ký hoặc cấu trúc ảnh lỗi).",
  OTA_SIGNING_CONFIG_INVALID: "Cấu hình danh sách khóa ký OTA không hợp lệ.",
  OTA_SKIP_PRECHECK_FORBIDDEN_IN_PRODUCTION:
    "Không được bật KIT_OTA_SKIP_PRESENCE_PRECHECK trong môi trường production.",
  OTA_CHIP_INVALID: "Tệp cần là ảnh ứng dụng ESP32-S3.",
  OTA_VERSION_INVALID:
    "Phiên bản phải khớp với phiên bản nhúng trong ảnh firmware.",
  OTA_VERSION_RUNNING: "Kit đang chạy phiên bản này.",
  OTA_STORAGE_FULL: "Kho firmware đã đầy.",
  UNAUTHORIZED:
    "Tên đăng nhập, mật khẩu hoặc mã xác thực không đúng, hoặc phiên đã hết hạn.",
  TOTP_SETUP_EXPIRED: "Mã QR đã hết hạn hoặc bị thay thế. Hãy đăng nhập lại.",
  TOTP_REQUIRED: "Nhập mã xác thực 6 chữ số từ ứng dụng xác thực.",
  TOTP_ENROLL_REQUIRED:
    "Hãy mở trang HTTPS để bật Google Authenticator. Nếu vẫn gặp lỗi, nhờ quản trị viên kiểm tra KIT_TOTP_KEY hoặc dùng totp-enroll.",
  ORIGIN_INVALID: "Nguồn của yêu cầu không khớp địa chỉ Kit Console.",
  CSRF_INVALID: "Mã bảo vệ của phiên không hợp lệ. Hãy tải lại trang.",
  FORBIDDEN: "Tài khoản của bạn không có quyền quản lý kit này.",
  RATE_LIMITED: "Có quá nhiều lượt đăng nhập. Hãy thử lại sau.",
  COMMAND_NOT_FOUND: "Không tìm thấy lệnh.",
  INVALID_ID:
    "Mã chỉ được chứa 1–64 chữ ASCII, chữ số, dấu gạch ngang hoặc gạch dưới.",
  INVALID_PASSWORD: "Mật khẩu phải dài từ 1 đến 1024 byte UTF-8.",
  INVALID_TEXT: "Nội dung LCD không hợp lệ hoặc vượt quá 128 byte UTF-8.",
  INVALID_CODE: "Mã ghép nối không đúng.",
  PAIR_UNAVAILABLE:
    "Kit hiện không thể ghép nối. Hãy kiểm tra trạng thái và thời hạn mã.",
  OFFLINE: "Kit chưa trực tuyến.",
  MQTT_REGISTRATION_DISABLED:
    "Đăng ký qua HTTP chỉ dùng trong chế độ WebSocket. Kit MQTT cần được cấp trước.",
  MQTT_OFFLINE: "Kit chưa có heartbeat MQTT mới hoặc backend mất kết nối.",
  MQTT_KIT_UNCLAIMED: "Kit chưa được đăng ký và ghép nối.",
  MQTT_PAYLOAD_TOO_LARGE: "Dữ liệu sau khi đóng gói vượt quá giới hạn MQTT.",
  ID_CONFLICT: "Mã yêu cầu đã được sử dụng cho nội dung khác.",
  QUEUE_FULL: "Hàng đợi lệnh đã đầy. Hãy thử lại sau.",
  STORAGE_UNAVAILABLE: "Tạm thời không truy cập được cơ sở dữ liệu.",
  SERVER_STOPPED: "Máy chủ đang dừng.",
  DOOR_SCHEMA_REQUIRED:
    "Cơ sở dữ liệu cần nâng lên phiên bản 10 để điều khiển cửa.",
  DOOR_FIRMWARE_REQUIRED: "Cần cập nhật firmware để điều khiển cửa.",
  DOOR_DISABLED: "Kit chưa bật ngõ ra khóa cửa.",
  DOOR_BUSY: "Kit đang xử lý lệnh cửa.",
  DOOR_RATE_LIMITED: "Đã đạt 6 lệnh cùng loại trong một phút. Hãy thử lại sau.",
  BOOT_MISMATCH: "Kit vừa khởi động lại trước khi gửi lệnh. Hãy thử lại.",
  COMMAND_EXPIRED: "Lệnh mở khóa đã hết hạn trước khi gửi. Hãy thử lại.",
  DOOR_DURATION_INVALID:
    "Lệnh cửa không còn nhận thời lượng.",
  DOOR_CONFIRMATION_REQUIRED: "Cần nhập đúng MO-CUA để xác nhận mở khóa.",
  DOOR_AUTO_SCHEMA_REQUIRED:
    "Cơ sở dữ liệu cần nâng lên phiên bản 10 cho tự mở cửa và lịch sử ra vào.",
  PERMISSION_WINDOW_INVALID:
    "Khung giờ phải là thời điểm ISO-8601 UTC và giờ kết thúc phải sau giờ bắt đầu.",
  FACE_SCHEMA_REQUIRED:
    "Cơ sở dữ liệu chưa được nâng cấp lên phiên bản 8 cho Face AI.",
  FACE_UNSUPPORTED:
    "Kit chưa hỗ trợ giao thức Face AI v1.1 hoặc chưa quảng bá capability.",
  UNSUPPORTED_ENROLL_MODE:
    "Firmware kit chưa hỗ trợ đăng ký 5 góc; hãy chọn 1 góc hoặc cập nhật firmware.",
  MULTI_5_REQUIRED:
    "Kit hỗ trợ đăng ký 5 góc nên không nhận đăng ký 1 góc; hãy chọn 5 góc.",
  DATABASE_FULL: "Kho khuôn mặt trên kit không đủ chỗ cho số mẫu cần đăng ký.",
  USER_LIMIT: "Người dùng sẽ vượt quá 5 mẫu khuôn mặt; hãy xóa bớt mẫu cũ.",
  FACE_BUSY: "Kit đang xử lý một lệnh Face AI khác.",
  FACE_SYNC_REQUIRED:
    "Có lệnh sửa kho chưa xác nhận; cần chạy face.sync để đối soát trước.",
  STALE_STATE:
    "Trạng thái kho khuôn mặt đã thay đổi; hãy tải lại trước khi thao tác.",
  STORE_ROLLBACK_DETECTED:
    "Phát hiện nghi vấn khôi phục kho khuôn mặt cũ (replay). Cần quản trị viên xác minh mở khóa.",
  ROLLBACK_NOT_ACTIVE:
    "Không có cảnh báo rollback kho khuôn mặt nào đang chờ xác minh.",
  OTA_PENDING_VERIFY: "Kit đang chờ xác minh firmware OTA mới.",
  USER_NOT_FOUND: "Không tìm thấy người dùng thuộc kit này.",
  INVALID_DISPLAY_NAME:
    "Tên hiển thị không hợp lệ hoặc vượt quá 64 byte UTF-8.",
  WIPE_CONFIRMATION_REQUIRED:
    "Cần xác nhận đúng mã thiết bị trước khi xóa trắng kho khuôn mặt.",
};

function webCommand(command: Command) {
  const aliases: Record<string, string> = {
    received: "sent",
    display_flushed: "flushed",
    timeout: "timed_out",
    interrupted: "failed",
    disconnected: "failed",
  };
  const utc = (value: string) =>
    new Date(value.replace(" ", "T") + "Z").toISOString();
  return {
    ...command,
    status: aliases[command.status] ?? command.status,
    created_at: utc(command.created_at),
    updated_at: utc(command.updated_at),
  };
}
export async function createServer(options: {
  database?: string;
  now?: () => number;
  commandMs?: number;
  webRoot?: string;
  mqtt?: MqttConfig;
  monotonic?: () => number;
  origin?: string;
  secureCookie?: boolean;
  trustProxy?: boolean;
  sessionSeconds?: number;
  ota?: OtaOptions;
  totpKey?: string;
}) {
  const skipPresencePrecheck =
    options.ota?.skipPresencePrecheck ??
    process.env.KIT_OTA_SKIP_PRESENCE_PRECHECK === "1";
  if (skipPresencePrecheck && process.env.NODE_ENV === "production")
    throw new Error("OTA_SKIP_PRECHECK_FORBIDDEN_IN_PRODUCTION");
  const origin = options.origin ?? "http://localhost:8080";
  const parsedOrigin = new URL(origin);
  if (
    !["http:", "https:"].includes(parsedOrigin.protocol) ||
    parsedOrigin.origin !== origin
  )
    throw new Error("INVALID_WEB_ORIGIN");
  const sessionSeconds = options.sessionSeconds ?? 12 * 60 * 60;
  if (
    !Number.isInteger(sessionSeconds) ||
    sessionSeconds < 1 ||
    sessionSeconds > 30 * 86400
  )
    throw new Error("INVALID_SESSION_TTL");
  const secureCookie =
    options.secureCookie ||
    parsedOrigin.protocol === "https:" ||
    process.env.NODE_ENV === "production" ||
    process.env.KIT_COOKIE_SECURE === "1";
  const cookie = (token: string, maxAge: number) =>
    `${sessionCookie}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureCookie ? "; Secure" : ""}`;
  const app = Fastify({
    logger: false,
    bodyLimit: 4096,
    trustProxy: options.trustProxy ? "loopback" : false,
  });
  // Web chỉ tải tài nguyên cùng origin (không CDN); data: cho font/ảnh nhỏ Vite có thể inline.
  app.addHook("onRequest", async (_req, reply) => {
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
  });
  const store = await Store.open(options.database, {
    now: options.now,
    requireWebAuth: true,
  });
  let service: KitService;
  try {
    service = new KitService(
      store,
      options.now,
      options.commandMs,
      options.mqtt,
      options.monotonic,
    );
  } catch (error) {
    await store.close();
    throw error;
  }
  let interval: ReturnType<typeof setInterval> | undefined;
  let sweeping = false;
  let again = false;
  function sweepNow() {
    if (!interval) return;
    if (sweeping) {
      again = true;
      return;
    }
    sweeping = true;
    void service
      .sweep()
      .catch(() => service.event(null, "STORAGE_ERROR"))
      .finally(() => {
        sweeping = false;
        if (again) {
          again = false;
          sweepNow();
        }
      });
  }
  app.addHook("onResponse", async (request, reply) => {
    if (
      request.method === "POST" &&
      request.url.startsWith("/api/") &&
      reply.statusCode < 400
    ) sweepNow();
  });
  app.addHook("onClose", async () => {
    clearInterval(interval);
    interval = undefined;
    await service.close();
    await service.store.close();
  });
  try {
    const ota = options.ota
      ? new Ota(
          store,
          {
            ...options.ota,
            allowedSigners:
              options.ota.allowedSigners ??
              (store.schemaVersion >= 11 ? loadOtaAllowedSigners() : []),
            skipPresencePrecheck,
          },
          service.now,
        )
      : undefined;
    if (service.mqtt) service.mqtt.ota = ota;
    app.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer" },
      (_req, body, done) => done(null, body),
    );
    const rawTotpKey =
      "totpKey" in options ? options.totpKey : process.env.KIT_TOTP_KEY;
    const totpKey = rawTotpKey ? parseTotpKey(rawTotpKey) : undefined;
    const auth = new AdminAuth(
      store,
      (op) => service.run(op),
      sessionSeconds,
      options.now,
      totpKey,
    );
    await auth.assertReady(store.schemaVersion);
    const sessions = new WeakMap<
      FastifyRequest,
      { token: string; session: AdminSession }
    >();
    const accountId = (req: FastifyRequest) =>
      sessions.get(req)!.session.user.id;
    const requireOrigin = (req: FastifyRequest) => {
      if (req.headers.origin !== undefined && req.headers.origin !== origin)
        throw new Error("ORIGIN_INVALID");
    };
    await app.register(websocket, { options: { maxPayload: 4096 } });
    app.setErrorHandler((error, req, reply) => {
      const code =
        error instanceof StorageError
          ? "STORAGE_UNAVAILABLE"
          : error instanceof Error &&
              /^[A-Z][A-Z0-9_]{0,63}$/.test(error.message)
            ? error.message
            : "INVALID_REQUEST";
      const statuses: Record<string, number> = {
        OTA_NOT_FOUND: 404,
        OTA_DISABLED: 409,
        OTA_BUSY: 409,
        OTA_VERSION_RUNNING: 409,
        OTA_DOWNGRADE_REJECTED: 409,
        OTA_COOLDOWN: 429,
        OTA_STORAGE_FULL: 507,
        UNAUTHORIZED: 401,
        TOTP_REQUIRED: 401,
        TOTP_ENROLL_REQUIRED: 403,
        FORBIDDEN: 403,
        MQTT_REGISTRATION_DISABLED: 403,
        ORIGIN_INVALID: 403,
        CSRF_INVALID: 403,
        COMMAND_NOT_FOUND: 404,
        RATE_LIMITED: 429,
        STORAGE_UNAVAILABLE: 503,
        SERVER_STOPPED: 503,
        OFFLINE: 409,
        ID_CONFLICT: 409,
        ALREADY_REGISTERED: 409,
        MQTT_OFFLINE: 409,
        MQTT_KIT_UNCLAIMED: 409,
        DOOR_SCHEMA_REQUIRED: 503,
        DOOR_FIRMWARE_REQUIRED: 409,
        DOOR_DISABLED: 409,
        DOOR_BUSY: 409,
        DOOR_RATE_LIMITED: 429,
        BOOT_MISMATCH: 409,
        COMMAND_EXPIRED: 409,
        DOOR_AUTO_SCHEMA_REQUIRED: 503,
        FACE_SCHEMA_REQUIRED: 503,
        FACE_UNSUPPORTED: 409,
        UNSUPPORTED_ENROLL_MODE: 400,
        MULTI_5_REQUIRED: 400,
        DATABASE_FULL: 409,
        USER_LIMIT: 409,
        FACE_BUSY: 409,
        FACE_SYNC_REQUIRED: 409,
        STALE_STATE: 409,
        STORE_ROLLBACK_DETECTED: 409,
        ROLLBACK_NOT_ACTIVE: 409,
        OTA_PENDING_VERIFY: 409,
        USER_NOT_FOUND: 404,
      };
      if (error instanceof OtaCooldownError) {
        const retryAfterS = Math.max(1, Math.ceil(error.retryAfterMs / 1000));
        const minutes = Math.floor(retryAfterS / 60);
        const seconds = retryAfterS % 60;
        reply.header("Retry-After", String(retryAfterS));
        reply.code(429).send({
          error: "OTA_COOLDOWN",
          retry_after_s: retryAfterS,
          message: `Kit vừa gặp lỗi OTA; hãy chờ thêm ${minutes > 0 ? `${minutes} phút ` : ""}${seconds} giây trước khi thử lại.`,
        });
        return;
      }
      if ((error as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") {
        const sizeError = req.routeOptions.url === "/api/admin/ota/releases"
          ? "OTA_SIZE_INVALID"
          : "BODY_TOO_LARGE";
        reply.code(413).send({ error: sizeError, message: errorMessages[sizeError] });
        return;
      }
      reply.code(statuses[code] ?? 400).send({
        error: code,
        message: errorMessages[code] ?? "Yêu cầu không hợp lệ.",
      });
    });
    app.addHook("onRequest", async (req, reply) => {
      const route = req.routeOptions.url ?? "";
      const admin =
        route.startsWith("/api/admin/") ||
        req.url.startsWith("/api/admin/") ||
        route.startsWith("/api/kits/") ||
        req.url.startsWith("/api/kits/");
      const logout = route === "/api/auth/logout";
      if (admin || route.startsWith("/api/auth/"))
        reply.header("Cache-Control", "no-store");
      if (!admin && !logout) return;
      const token = readSessionCookie(req.headers.cookie);
      if (!token) throw new Error("UNAUTHORIZED");
      const session = await auth.require(token);
      if (logout || ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
        requireOrigin(req);
        if (!csrfMatches(session.csrf_token, req.headers["x-csrf-token"]))
          throw new Error("CSRF_INVALID");
      }
      sessions.set(req, { session, token });
    });
    app.get("/api/health", async (_req, reply) => {
      reply.header("Cache-Control", "no-store");
      try {
        await store.query("SELECT 1");
        return { ok: true };
      } catch (error) {
        if (!(error instanceof StorageError)) throw error;
        return reply.code(503).send({ ok: false, error: "STORAGE_UNAVAILABLE" });
      }
    });
    app.post("/api/auth/login", { bodyLimit: 8192 }, async (req, reply) => {
      requireOrigin(req);
      if ((req.body as { setup?: unknown } | null)?.setup === true &&
          (req.headers.origin !== origin ||
           (parsedOrigin.protocol !== "https:" &&
            !["localhost", "127.0.0.1", "[::1]"].includes(parsedOrigin.hostname))))
        throw new Error("ORIGIN_INVALID");
      const result = await auth.login(req.ip, req.body);
      if ("qr" in result) return reply.send(result);
      const { token, session } = result;
      return reply
        .header("Set-Cookie", cookie(token, sessionSeconds))
        .send(session);
    });
    app.get("/api/auth/me", async (req) =>
      auth.require(readSessionCookie(req.headers.cookie)),
    );
    app.post("/api/auth/logout", async (req, reply) => {
      await auth.revoke(sessions.get(req)!.token);
      return reply.header("Set-Cookie", cookie("", 0)).code(204).send();
    });
    app.get("/api/admin/devices", async (req) => {
      const snapshot = await service.snapshot(accountId(req));
      return {
        ...snapshot,
        ota_enabled: !!(ota && service.mqtt),
        commands: snapshot.commands.map(webCommand),
      };
    });
    app.post<{ Params: { id: string } }>(
      "/api/admin/devices/:id/reset",
      async (req) => service.revoke(req.params.id, accountId(req)),
    );
    app.get("/api/admin/device-events", async (req) => ({
      events: await service.deviceEvents(undefined, accountId(req)),
    }));
    app.get<{ Params: { id: string } }>(
      "/api/admin/devices/:id/events",
      async (req) => ({
        events: await service.deviceEvents(req.params.id, accountId(req)),
      }),
    );
    app.post("/api/admin/pair", async (req) =>
      service.pair(req.body, accountId(req)),
    );
    app.post<{ Params: { id: string } }>(
      "/api/admin/devices/:id/display",
      async (req) =>
        webCommand(
          await service.display(req.params.id, req.body, accountId(req)),
        ),
    );
    app.get<{ Params: { id: string; request: string } }>(
      "/api/admin/devices/:id/commands/:request",
      async (req) =>
        webCommand(
          await service.command(
            req.params.id,
            req.params.request,
            accountId(req),
          ),
        ),
    );
    const requireOta = () => {
      if (!ota || !service.mqtt) throw new Error("OTA_DISABLED");
      return ota;
    };
    app.get("/api/admin/ota/releases", async (req) =>
      service.run(async () => ({
        releases: await requireOta().releases(accountId(req)),
      })),
    );
    app.post(
      "/api/admin/ota/releases",
      { bodyLimit: otaMaxSize },
      async (req, reply) => {
        if (!Buffer.isBuffer(req.body)) throw new Error("INVALID_REQUEST");
        const image = req.body;
        const release = await service.run(() =>
          requireOta().save(
            accountId(req),
            req.headers["x-firmware-version"],
            req.headers["x-firmware-sha256"],
            image,
          ),
        );
        return reply.code(201).send(release);
      },
    );
    app.get<{ Params: { id: string } }>(
      "/api/admin/devices/:id/ota",
      async (req) =>
        service.run(async () => {
          const id = identifier(req.params.id);
          await store.requireOwner(accountId(req), id);
          const feature = requireOta();
          const [jobs, cooldown] = await Promise.all([
            feature.jobs(id),
            feature.cooldown(id),
          ]);
          return {
            jobs,
            cooldown_remaining_s:
              cooldown.remainingMs > 0
                ? Math.ceil(cooldown.remainingMs / 1000)
                : 0,
            cooldown_until: cooldown.until,
          };
        }),
    );
    app.post<{ Params: { id: string } }>(
      "/api/admin/devices/:id/ota",
      async (req, reply) => {
        const job = await service.run(async () => {
          const id = identifier(req.params.id);
          const account = accountId(req);
          await store.requireOwner(account, id);
          const feature = requireOta();
          const release = identifier(record(req.body).release_id);
          const live = service.mqtt!.state(id);
          const device = await store.get(id);
          if (
            !device?.paired ||
            !device.token_hash ||
            device.status !== "active"
          )
            throw new Error("MQTT_KIT_UNCLAIMED");
          if (!live.online || !live.boot_id) throw new Error("MQTT_OFFLINE");
          if (!live.ota) throw new Error("OTA_DISABLED");
          return feature.enqueue(account, id, release, live.boot_id, live.ota);
        });
        return reply.code(202).send(job);
      },
    );
    app.get<{ Params: { token: string } }>(
      "/api/ota/downloads/:token",
      { exposeHeadRoute: false },
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const { stream, size } = await service.run(() =>
          requireOta().download(req.params.token),
        );
        return reply
          .type("application/octet-stream")
          .header("Content-Length", size)
          .send(stream);
      },
    );
    app.get<{ Params: { id: string } }>(
      "/api/kits/:id/users",
      async (req) =>
        service.run(async () => ({
          users: await service.face.listKitUsers(accountId(req), req.params.id),
        })),
    );
    app.post<{ Params: { id: string } }>(
      "/api/kits/:id/users",
      async (req, reply) => {
        const created = await service.run(() =>
          service.face.createKitUser(accountId(req), req.params.id, req.body),
        );
        return reply.code(201).send(created);
      },
    );
    for (const action of ["unlock", "lock"] as const) {
      app.post<{ Params: { id: string } }>(
        "/api/kits/:id/door/" + action,
        async (req, reply) => {
          const command = await service.run(() =>
            service.door.command(
              accountId(req),
              req.params.id,
              action,
              req.body ?? {},
              service.mqtt,
            ),
          );
          return reply.code(202).send(command);
        },
      );
    }
    app.get<{ Params: { id: string }; Querystring: { limit?: string; offset?: string } }>(
      "/api/kits/:id/door/commands",
      async (req) =>
        service.run(() =>
          service.door.history(
            accountId(req),
            req.params.id,
            req.query.limit,
            service.mqtt,
            req.query.offset,
          ),
        ),
    );
    app.get<{ Params: { id: string } }>(
      "/api/kits/:id/door/settings",
      async (req) =>
        service.run(() => service.door.settings(accountId(req), req.params.id)),
    );
    app.put<{ Params: { id: string } }>(
      "/api/kits/:id/door/settings",
      async (req) =>
        service.run(() =>
          service.door.updateSettings(accountId(req), req.params.id, req.body),
        ),
    );
    app.get<{ Params: { id: string } }>(
      "/api/kits/:id/permissions",
      async (req) =>
        service.run(async () => ({
          permissions: await service.door.permissions(
            accountId(req),
            req.params.id,
          ),
        })),
    );
    app.put<{ Params: { id: string; userId: string } }>(
      "/api/kits/:id/permissions/:userId",
      async (req) =>
        service.run(() =>
          service.door.setPermission(
            accountId(req),
            req.params.id,
            req.params.userId,
            req.body,
          ),
        ),
    );
    app.get<{ Params: { id: string }; Querystring: Record<string, unknown> }>(
      "/api/kits/:id/access/history",
      async (req) =>
        service.run(() =>
          service.access.history(accountId(req), req.params.id, req.query),
        ),
    );
    app.get<{ Params: { id: string }; Querystring: { range?: string } }>(
      "/api/kits/:id/access/stats",
      async (req) =>
        service.run(() =>
          service.access.stats(accountId(req), req.params.id, req.query.range),
        ),
    );
    app.get<{ Params: { id: string } }>("/api/kits/:id/face", async (req) =>
      service.run(() =>
        service.face.getKitFaceStatus(
          accountId(req),
          req.params.id,
          service.mqtt?.state(req.params.id),
        ),
      ),
    );
    app.post<{ Params: { id: string } }>(
      "/api/kits/:id/face/enroll",
      async (req, reply) => {
        const command = await service.run(() =>
          service.face.enqueueEnroll(
            accountId(req),
            req.params.id,
            service.mqtt?.state(req.params.id),
            req.body,
          ),
        );
        return reply.code(202).send(command);
      },
    );
    app.post<{ Params: { id: string; templateId: string } }>(
      "/api/kits/:id/face/templates/:templateId/delete",
      async (req, reply) => {
        const command = await service.run(() =>
          service.face.enqueueDeleteTemplate(
            accountId(req),
            req.params.id,
            req.params.templateId,
            service.mqtt?.state(req.params.id),
            req.body,
          ),
        );
        return reply.code(202).send(command);
      },
    );
    app.post<{ Params: { id: string; userId: string } }>(
      "/api/kits/:id/face/users/:userId/delete",
      async (req, reply) => {
        const command = await service.run(() =>
          service.face.enqueueDeleteUser(
            accountId(req),
            req.params.id,
            req.params.userId,
            service.mqtt?.state(req.params.id),
            req.body,
          ),
        );
        return reply.code(202).send(command);
      },
    );
    app.post<{ Params: { id: string } }>(
      "/api/kits/:id/face/wipe",
      async (req, reply) => {
        const command = await service.run(() =>
          service.face.enqueueWipe(
            accountId(req),
            req.params.id,
            service.mqtt?.state(req.params.id),
            req.body,
          ),
        );
        return reply.code(202).send(command);
      },
    );
    app.post<{ Params: { id: string } }>(
      "/api/kits/:id/face/sync",
      async (req, reply) => {
        const command = await service.run(() =>
          service.face.enqueueSync(
            accountId(req),
            req.params.id,
            service.mqtt?.state(req.params.id),
            0,
          ),
        );
        return reply.code(202).send(command);
      },
    );
    app.post<{ Params: { id: string } }>(
      "/api/kits/:id/face/acknowledge-rollback",
      async (req) =>
        service.run(() =>
          service.face.acknowledgeRollback(accountId(req), req.params.id),
        ),
    );
    app.get<{ Params: { id: string } }>(
      "/api/kits/:id/face/events",
      async (req) =>
        service.run(async () => ({
          events: await service.face.listFaceEvents(
            accountId(req),
            req.params.id,
            record(req.query),
          ),
        })),
    );
    app.post(
      "/api/v1/register",
      {
        onRequest: async () => {
          if (options.mqtt) throw new Error("MQTT_REGISTRATION_DISABLED");
        },
      },
      async (req) => service.register(req.body),
    );
    app.get(
      "/api/v1/device-channel",
      {
        websocket: true,
        preValidation: async (req, reply) => {
          try {
            const query = record(req.query);
            const id = identifier(query.device_id);
            const token =
              req.headers.authorization?.replace(/^Bearer /, "") ?? "";
            await service.authenticate(id, token);
          } catch (error) {
            if (error instanceof StorageError)
              return reply.code(503).send({ error: "STORAGE_UNAVAILABLE" });
            return reply.code(401).send({ error: "UNAUTHORIZED" });
          }
        },
      },
      (socket, req) => {
        const q = record(req.query);
        service.attach(
          String(q.device_id),
          req.headers.authorization!.replace(/^Bearer /, ""),
          socket,
        );
      },
    );
    const webRoot = options.webRoot ?? resolve(import.meta.dirname, "../dist");
    if (existsSync(webRoot)) await app.register(serveStatic, { root: webRoot });
    interval = setInterval(sweepNow, 1000);
    interval.unref();
    return { app, service };
  } catch (error) {
    await app.close().catch(() => {});
    await service.close();
    await service.store.close();
    throw error;
  }
}

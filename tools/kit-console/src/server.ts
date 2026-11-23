import type { MqttConfig } from "./mqtt-config.ts";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import serveStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Store, StorageError } from "./store.ts";
import { KitService } from "./service.ts";
import { secret, record, identifier } from "./protocol.ts";
export async function createServer(options: {
  database?: string;
  now?: () => number;
  commandMs?: number;
  webRoot?: string;
  mqtt?: MqttConfig;
  monotonic?: () => number;
}) {
  const app = Fastify({ logger: false, bodyLimit: 4096 });
  const store = await Store.open(options.database, { now: options.now });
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
  app.addHook("onClose", async () => {
    if (interval) clearInterval(interval);
    await service.close();
    await service.store.close();
  });
  try {
    const adminToken = secret();
    const isLocal = (ip: string) =>
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip);
    await app.register(websocket, { options: { maxPayload: 4096 } });
    app.setErrorHandler((error, _req, reply) => {
      const message =
        error instanceof Error ? error.message : "INVALID_REQUEST";
      reply
        .code(
          message === "UNAUTHORIZED"
            ? 401
            : message === "COMMAND_NOT_FOUND"
              ? 404
              : error instanceof StorageError || message === "SERVER_STOPPED"
                ? 503
                : [
                      "OFFLINE",
                      "ID_CONFLICT",
                      "ALREADY_REGISTERED",
                      "MQTT_OFFLINE",
                      "MQTT_KIT_UNCLAIMED",
                    ].includes(message)
                  ? 409
                  : 400,
        )
        .send({
          error:
            error instanceof StorageError
              ? "STORAGE_UNAVAILABLE"
              : /^[A-Z_]+$/.test(message)
                ? message
                : "INVALID_REQUEST",
          ...(message.startsWith("MQTT_")
            ? {
                message:
                  "Không thể gửi lệnh MQTT. Kiểm tra kit đã ghép nối, heartbeat mới và cấu hình kết nối.",
              }
            : {}),
        });
    });
    app.addHook("onRequest", async (req, reply) => {
      if (!req.url.startsWith("/api/admin/")) return;
      const host = req.headers.host ?? "";
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/.test(host))
        return reply.code(403).send({ error: "LOCAL_ADMIN_ONLY" });
      if (
        !isLocal(req.ip) ||
        (req.headers.origin &&
          req.headers.origin !== `http://${req.headers.host}`)
      )
        return reply.code(403).send({ error: "LOCAL_ADMIN_ONLY" });
      if (
        req.url !== "/api/admin/session" &&
        req.headers["x-admin-token"] !== adminToken
      )
        return reply.code(403).send({ error: "ADMIN_REQUIRED" });
    });
    app.get("/api/admin/session", async () => ({ token: adminToken }));
    app.get("/api/admin/devices", async () => ({
      devices: await service.list(),
      events: service.events,
      commands: await service.commands(),
    }));
    app.post<{ Params: { id: string } }>(
      "/api/admin/devices/:id/reset",
      async (req) => service.revoke(req.params.id),
    );
    app.get("/api/admin/device-events", async () => ({
      events: await service.deviceEvents(),
    }));
    app.get<{ Params: { id: string } }>(
      "/api/admin/devices/:id/events",
      async (req) => ({ events: await service.deviceEvents(req.params.id) }),
    );
    app.post("/api/admin/pair", async (req) => service.pair(req.body));
    app.post<{ Params: { id: string } }>(
      "/api/admin/devices/:id/display",
      async (req) => service.display(req.params.id, req.body),
    );
    app.get<{ Params: { id: string; request: string } }>(
      "/api/admin/devices/:id/commands/:request",
      async (req) => service.command(req.params.id, req.params.request),
    );
    app.post("/api/v1/register", async (req) => {
      return service.register(req.body);
    });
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
    let sweeping = false;
    interval = setInterval(
      () => {
        if (sweeping) return;
        sweeping = true;
        void service
          .sweep()
          .catch(() => service.event("server", "STORAGE_ERROR"))
          .finally(() => {
            sweeping = false;
          });
      },
      options.mqtt ? 100 : 1000,
    );
    interval.unref();
    return { app, service };
  } catch (error) {
    await app.close().catch(() => {});
    await service.close();
    await service.store.close();
    throw error;
  }
}

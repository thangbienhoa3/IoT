import { createServer, type TLSSocket } from "node:tls";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import packet from "mqtt-packet";
// LibreSSL của macOS không tạo được chứng chỉ hết hạn với -days -1.
const openssl = process.platform === "darwin"
  ? ["/opt/homebrew", "/usr/local"].map(root => root + "/opt/openssl@3/bin/openssl")
      .find(path => existsSync(path)) ?? "openssl"
  : "openssl";
let certificate: { key: Buffer; cert: Buffer } | undefined;
function testCertificate() {
  if (!certificate) {
    const dir = mkdtempSync(join(tmpdir(), "kit-mqtt-tls-"));
    execFileSync(
      openssl,
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
      ],
      { stdio: "ignore" },
    );
    certificate = {
      key: readFileSync(join(dir, "key.pem")),
      cert: readFileSync(join(dir, "cert.pem")),
    };
  }
  return certificate;
}
interface Peer {
  socket: TLSSocket;
  id: string;
  filters: string[];
  seq: number;
}
export async function testBroker(mode?: "expired" | "deny-login") {
  const cert = { ...testCertificate() };
  if (mode === "expired") {
    const dir = mkdtempSync(join(tmpdir(), "kit-expired-"));
    const key = join(dir, "key.pem");
    writeFileSync(key, cert.key, { mode: 0o600 });
    const dates = /^OpenSSL (?:3\.[4-9]|4\.)/.test(execFileSync(openssl, ["version"]).toString())
      ? ["-not_before", "20200101000000Z", "-not_after", "20200102000000Z"]
      : ["-days", "-1"];
    cert.cert = execFileSync(openssl, ["x509", "-signkey", key, ...dates],
      { input: cert.cert });
  }
  const results: Record<string, unknown>[] = [];
  const peers = new Set<Peer>();
  const retained = new Map<string, Buffer>();
  const commands: {
    topic: string;
    body: Record<string, any>;
    qos: number;
    retain: boolean;
  }[] = [];
  const eventAcks: {
    topic: string;
    body: Record<string, any>;
    qos: number;
    retain: boolean;
  }[] = [];
  let dropEventAcks = false;
  const backendIds: string[] = [];
  const held: { peer: Peer; id: number }[] = [];
  let holdCommands = false,
    denySubscriptions = false;
  const matches = (filter: string, topic: string) => {
    const a = filter.split("/"),
      b = topic.split("/");
    return a.length === b.length && a.every((s, i) => s === "+" || s === b[i]);
  };
  const send = (peer: Peer, topic: string, payload: Buffer, retain = false) => {
    if (!peer.socket.destroyed)
      peer.socket.write(
        packet.generate({
          cmd: "publish",
          qos: 1,
          dup: false,
          retain,
          topic,
          payload,
          messageId: ++peer.seq,
        }),
      );
  };
  function broadcast(topic: string, payload: Buffer, retain = false) {
    for (const peer of peers)
      if (peer.filters.some((f) => matches(f, topic)))
        send(peer, topic, payload, retain);
  }
  let offline = false;
  const server = createServer(cert, (socket) => {
    if (offline) return socket.destroy();
    const peer: Peer = { socket, id: "", filters: [], seq: 1 };
    peers.add(peer);
    const parser = packet.parser({ protocolVersion: 4 });
    socket.on("error", () => {});
    socket.on("close", () => peers.delete(peer));
    socket.on("data", (bytes) => parser.parse(bytes));
    parser.on("error", () => socket.destroy());
    parser.on("packet", (value) => {
      if (value.cmd === "connect") {
        peer.id = value.clientId;
        if (peer.id === "backend-worker-1") backendIds.push(peer.id);
        socket.write(
          packet.generate({
            cmd: "connack",
            sessionPresent: false,
            returnCode: mode === "deny-login" ? 5 : 0,
          }),
        );
      } else if (value.cmd === "subscribe") {
        const denied = denySubscriptions && peer.id === "backend-worker-1";
        peer.filters = denied ? [] : value.subscriptions.map((s) => s.topic);
        socket.write(
          packet.generate({
            cmd: "suback",
            messageId: value.messageId,
            granted: value.subscriptions.map(() => (denied ? 0 : 1)),
          }),
        );
        for (const [topic, payload] of retained)
          if (peer.filters.some((f) => matches(f, topic)))
            send(peer, topic, payload, true);
      } else if (value.cmd === "publish") {
        const bytes = Buffer.isBuffer(value.payload)
          ? value.payload
          : Buffer.from(value.payload);
        if (value.topic.endsWith("/results")) results.push(JSON.parse(bytes.toString()));
        if (value.retain) retained.set(value.topic, bytes);
        if (value.topic.endsWith("/commands")) {
          commands.push({
            topic: value.topic,
            body: JSON.parse(bytes.toString()),
            qos: value.qos,
            retain: value.retain,
          });
          if (holdCommands) held.push({ peer, id: value.messageId! });
          else
            socket.write(
              packet.generate({ cmd: "puback", messageId: value.messageId! }),
            );
        } else
          socket.write(
            packet.generate({ cmd: "puback", messageId: value.messageId! }),
          );
        if (value.topic.endsWith("/event-acks"))
          eventAcks.push({
            topic: value.topic,
            body: JSON.parse(bytes.toString()),
            qos: value.qos,
            retain: value.retain,
          });
        if (!dropEventAcks || !value.topic.endsWith("/event-acks"))
          broadcast(value.topic, bytes);
      } else if (value.cmd === "pingreq")
        socket.write(packet.generate({ cmd: "pingresp" }));
      else if (value.cmd === "disconnect") socket.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Thiếu cổng broker thử");
  return {
    ca: cert.cert,
    port: address.port,
    host: address.address,
    commands,
    backendIds,
    results,
    retainCommand: (topic: string, body: unknown) => retained.set(topic, Buffer.from(JSON.stringify(body))),
    eventAcks,
    dropEventAcks: (drop: boolean) => {
      dropEventAcks = drop;
    },
    disconnectBackend: async () => {
      offline = true;
      for (const peer of peers)
        if (peer.id === "backend-worker-1") peer.socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 5000));
      offline = false;
    },
    backendReady: () =>
      [...peers].some(
        (p) => p.id === "backend-worker-1" && p.filters.length === 3,
      ),
    hold: (value: boolean) => {
      holdCommands = value;
    },
    deny: () => {
      denySubscriptions = true;
    },
    release: () => {
      for (const { peer, id } of held.splice(0))
        if (!peer.socket.destroyed)
          peer.socket.write(packet.generate({ cmd: "puback", messageId: id }));
    },
    publish: (topic: string, body: unknown, retain = false) =>
      broadcast(topic, Buffer.from(JSON.stringify(body)), retain),
    close: async () => {
      for (const peer of peers) peer.socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

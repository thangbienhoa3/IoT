import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const safeErrors = new Set([
  'Thiếu cấu hình đo hợp lệ',
  'Không nhận được heartbeat trực tiếp',
  'Kit từ chối lệnh đo',
  'Không nhận được results khớp trong phiên đo',
]);
export function safeErrorMessage(error) {
  return error instanceof Error && safeErrors.has(error.message)
    ? error.message : 'Lỗi cấu hình, thư viện hoặc kết nối MQTT/TLS';
}

// Chỉ ghi metadata, không ghi credential hoặc nội dung LCD.
export function measureCommand(client, topic, command, {
  wall = Date.now, mono = () => performance.now(), timeoutMs = 12000,
} = {}) {
  return new Promise((resolve, reject) => {
    let publishedAt, started;
    const cleanup = () => {
      clearTimeout(timer);
      client.off('message', receive);
      client.off('close', closed);
    };
    const fail = () => { cleanup(); reject(new Error('Không nhận được results khớp trong phiên đo')); };
    const closed = () => fail();
    const receive = (receivedTopic, bytes) => {
      const resultAt = wall(), ended = mono();
      if (receivedTopic !== topic.results || bytes.length > 1024) return;
      let result;
      try { result = JSON.parse(bytes.toString('utf8')); } catch { return; }
      if (result.v !== 1 || result.device_id !== command.device_id ||
          result.boot_id !== command.target_boot_id || result.command_id !== command.command_id ||
          !['flushed', 'failed'].includes(result.status)) return;
      cleanup();
      resolve({ command_id: command.command_id, boot_id: result.boot_id,
        issued_at: command.issued_at, published_at: new Date(publishedAt).toISOString(),
        result_at: new Date(resultAt).toISOString(), kit_timestamp: result.timestamp,
        rtt_ms: ended - started, utc_rtt_ms: resultAt - publishedAt,
        status: result.status, error_code: result.error_code });
    };
    const timer = setTimeout(fail, timeoutMs);
    client.on('message', receive);
    client.once('close', closed);
    const payload = JSON.stringify(command);
    // Cùng máy đo hai đầu; không lấy timestamp của Kit để tính RTT.
    publishedAt = wall();
    started = mono();
    try {
      client.publish(topic.commands, payload, { qos: 1, retain: false }, (error) => {
        if (error) fail();
      });
    } catch { fail(); }
  });
}

async function main() {
  const env = process.env;
  const count = Number(env.MQTT_MEASURE_COUNT ?? 20);
  const device = env.MQTT_DEVICE_ID ?? 'kit-01';
  if (!env.MQTT_HOST || !env.MQTT_BACKEND_USERNAME || !env.MQTT_BACKEND_PASSWORD ||
      !/^[A-Za-z0-9_-]{1,64}$/u.test(device) || !Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error('Thiếu cấu hình đo hợp lệ');
  }
  const { default: mqtt } = await import('mqtt');
  const topic = Object.fromEntries(['commands', 'results', 'presence']
    .map((name) => [name, `door/v1/devices/${device}/${name}`]));
  const client = mqtt.connect({ protocol: 'mqtts', host: env.MQTT_HOST, port: 8883,
    servername: env.MQTT_HOST, rejectUnauthorized: true, protocolVersion: 4,
    username: env.MQTT_BACKEND_USERNAME, password: env.MQTT_BACKEND_PASSWORD,
    clientId: `d3-measure-${randomUUID()}`, clean: true, reconnectPeriod: 0, connectTimeout: 6000 });
  client.on('error', () => {});
  try {
    // Chờ heartbeat trực tiếp; retained không chứng minh Kit còn hoạt động.
    const boot = await new Promise((resolve, reject) => {
      const timer = setTimeout(fail, 45000);
      function cleanup() {
        clearTimeout(timer);
        client.off('message', receive);
        client.off('close', fail);
        client.off('error', fail);
      }
      function fail() { cleanup(); reject(new Error('Không nhận được heartbeat trực tiếp')); }
      function receive(name, bytes, packet) {
        if (name !== topic.presence || packet.retain || bytes.length > 1024) return;
        let value;
        try { value = JSON.parse(bytes.toString('utf8')); } catch { return; }
        if (value.v === 1 && value.device_id === device && value.status === 'online' &&
            typeof value.timestamp === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value.boot_id)) {
          cleanup(); resolve(value.boot_id);
        }
      }
      client.on('message', receive);
      client.once('close', fail);
      client.once('error', fail);
      client.once('connect', () => client.subscribe([topic.results, topic.presence], { qos: 1 },
        (error, grants) => {
          if (error || grants?.length !== 2 || grants.some((grant) => grant.qos !== 1)) fail();
        }));
    });
    const rtts = [];
    for (let index = 1; index <= count; ++index) {
      const issued = Date.now();
      const command = { v: 1, device_id: device, command_id: `d3-${randomUUID()}`,
        type: 'display.set', target_boot_id: boot,
        issued_at: new Date(issued).toISOString().replace(/\.\d{3}Z$/u, 'Z'),
        expires_at: new Date(issued + 30000).toISOString().replace(/\.\d{3}Z$/u, 'Z'),
        payload: { text: `Đo RTT lần ${index}` } };
      const result = await measureCommand(client, topic, command);
      console.log(JSON.stringify(result));
      if (result.status !== 'flushed') throw new Error('Kit từ chối lệnh đo');
      rtts.push(result.rtt_ms);
    }
    rtts.sort((a, b) => a - b);
    const percentile = (p) => rtts[Math.ceil(rtts.length * p) - 1];
    console.log(JSON.stringify({ thong_ke: 'RTT theo đồng hồ đơn điệu', so_mau: rtts.length,
      p50_ms: percentile(0.5), p95_ms: percentile(0.95) }));
  } finally { client.end(true); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Phép đo dừng: ${safeErrorMessage(error)}. Không tự gửi lại lệnh.`);
    process.exitCode = 1;
  });
}

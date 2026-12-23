import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createKit, timestamp, topics } from './kit.mjs';
import { runAcl } from './acl.mjs';

const acl = process.argv[2] === '--acl';
const env = process.env;
const required = ['MQTT_HOST', 'MQTT_BACKEND_USERNAME', 'MQTT_BACKEND_PASSWORD',
  'MQTT_KIT_USERNAME', 'MQTT_KIT_PASSWORD', 'MQTT_KIT02_USERNAME', 'MQTT_KIT02_PASSWORD'];
const missing = required.filter((key) => !env[key]);
if (!acl && env.MQTT_ACL_VERIFIED !== '1') missing.push('MQTT_ACL_VERIFIED=1');
if (!acl && env.MQTT_CLOCK_SYNCED !== '1') missing.push('MQTT_CLOCK_SYNCED=1');
if (missing.length) {
  console.log('BLOCKED preflight missing=' + missing.join(','));
  process.exit(2);
}

const host = env.MQTT_HOST;
const usernames = [env.MQTT_BACKEND_USERNAME, env.MQTT_KIT_USERNAME, env.MQTT_KIT02_USERNAME];
if (!/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/iu.test(host) || /[\r\n]/u.test(host)
    || usernames.some((name) => !/^[a-z0-9_-]{1,64}$/iu.test(name) || /\s/u.test(name))
    || new Set(usernames).size !== 3) {
  console.log('BLOCKED preflight invalid_host_or_roles');
  process.exit(2);
}

if (acl && usernames.join(',') !== 'backend-test,kit-test-a,kit-test-b') {
  console.log('BLOCKED preflight test_accounts_only');
  process.exit(2);
}
const device = acl ? env.MQTT_KIT_USERNAME : 'kit-01';
const boot = randomUUID();
const run = randomUUID();
const own = topics(device);
const other = topics(acl ? env.MQTT_KIT02_USERNAME : 'kit-02');
const timeout = 8000;
const clients = new Set();
const transportCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH',
  'EHOSTUNREACH', 'EPERM', 'EACCES', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT']);
const credentials = {
  backend: [env.MQTT_BACKEND_USERNAME, env.MQTT_BACKEND_PASSWORD],
  kit: [env.MQTT_KIT_USERNAME, env.MQTT_KIT_PASSWORD],
  kit02: [env.MQTT_KIT02_USERNAME, env.MQTT_KIT02_PASSWORD],
};
let stage = 'tls_config';

class CheckError extends Error {}
function check(condition, tag) {
  if (!condition) throw new CheckError(tag);
}

function timed(tag, promise, ms = timeout) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CheckError(tag + '_timeout')), ms);
  })]).finally(() => clearTimeout(timer));
}

function tcpMqtt(role, label, will, wrongPassword = false, protocolVersion = 4) {
  const [username, password] = credentials[role];
  const client = mqtt.connect({
    protocol: 'mqtts', host, port: 8883, servername: host,
    ca: env.MQTT_CA_FILE ? readFileSync(env.MQTT_CA_FILE) : undefined,
    rejectUnauthorized: true, protocolVersion, clean: true, keepalive: 15,
    reconnectPeriod: 0, connectTimeout: 6000, clientId: 'd22-' + label + '-' + run.slice(0, 8),
    username, password: wrongPassword ? randomUUID() : password, will,
  });
  client.on('error', () => {});
  clients.add(client);
  return client;
}

async function connect(client) {
  const result = await timed('connack', new Promise((resolve) => {
    client.once('connect', () => resolve(0));
    client.once('error', (error) => resolve(error.code));
    client.once('close', () => resolve(undefined));
  }));
  // Chỉ xuất mã CONNACK đã định nghĩa. Lỗi TLS/socket không phải phủ định ACL.
  if (Number.isInteger(result) && result >= 0 && result <= 5) return result;
  return transportCodes.has(result) ? result : null;
}

async function openClient(role, label, will) {
  const client = tcpMqtt(role, label, will);
  const code = await connect(client);
  check(code === 0, 'connection_failed_' + label + '_' + (code ?? 'closed'));
  return client;
}

async function suback(client, topic) {
  return timed('suback', new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: 1 }, (error, grants) => {
      // MQTT.js 4 có thể báo lỗi callback dù SUBACK chứa 0x80.
      if (grants?.length === 1) resolve(grants[0].qos);
      else reject(error ?? new CheckError('missing_suback'));
    });
  }));
}

function publish(client, topic, payload, retain = false) {
  return timed('puback', new Promise((resolve, reject) => {
    client.publish(topic, payload, { qos: 1, retain }, (error) => error ? reject(error) : resolve());
  }));
}

function json(payload) {
  try {
    return payload.length <= 1024 ? JSON.parse(payload.toString('utf8')) : null;
  } catch {
    return null;
  }
}

async function observe(client, accept, action, ms = timeout) {
  const seen = Promise.withResolvers();
  function listener(topic, payload, packet) {
    const value = accept(topic, payload, packet);
    if (value !== undefined) seen.resolve(value);
  }
  client.on('message', listener);
  try {
    await action();
    return await Promise.race([seen.promise, delay(ms, undefined, { ref: false })]);
  } finally {
    client.off('message', listener);
  }
}

function close(client, force = false) {
  clients.delete(client);
  return timed('disconnect', new Promise((resolve) => client.end(force, resolve)));
}

async function denyPublish(caseId, probe, observer, allowedSender, topic) {
  stage = caseId;
  const marker = JSON.stringify({ probe: randomUUID() });
  const match = (value) => (received, payload) =>
    received === topic && payload.equals(Buffer.from(value)) ? true : undefined;
  async function verifyAllowedDelivery() {
    const control = JSON.stringify({ probe: randomUUID() });
    check(await observe(observer, match(control), () => publish(allowedSender, topic, control)), 'control_not_delivered');
  }
  await verifyAllowedDelivery();

  const outcome = Promise.withResolvers();
  const onClose = () => outcome.resolve('disconnected');
  probe.once('close', onClose);
  let packet;
  const delivery = await observe(observer, match(marker), async () => {
    try {
      packet = await Promise.race([publish(probe, topic, marker).then(() => 'PUBACK'), outcome.promise]);
    } finally {
      probe.off('close', onClose);
    }
  }, acl ? 3000 : 2000);
  check(!delivery, 'unauthorized_publish_delivered');
  await verifyAllowedDelivery();
  console.log('PASS ' + caseId + ' observation=' + packet + '+no_delivery+controls_ok');
}

async function runCloud() {
  let flushes = 0;
  let lastDisplay;
  const drops = [];
  const kit = createKit({
    device, boot, synced: () => true, flush: (value) => { lastDisplay = value; flushes++; },
    observe: (reason) => drops.push(reason),
  });

  stage = 'backend_connect';
  const backend = await openClient('backend', 'backend');
  let onlineAt = -Infinity;
  let onlineBoot;
  backend.on('close', () => { onlineAt = -Infinity; });
  backend.on('message', (topic, payload, packet) => {
    if (topic !== own.presence || packet.qos !== 1 || packet.retain) return;
    const data = json(payload);
    if (data?.v !== 1 || data.device_id !== device || data.boot_id !== boot) return;
    if (data.status === 'online' && typeof data.timestamp === 'string') {
      onlineBoot = data.boot_id;
      onlineAt = performance.now();
    } else if (data.status === 'offline' && onlineBoot === boot) {
      onlineAt = -Infinity;
    }
  });
  check(await suback(backend, own.results) === 1, 'backend_results_denied');
  check(await suback(backend, own.presence) === 1, 'backend_presence_denied');

  async function startKit() {
    const simulated = await openClient('kit', 'kit01', {
      topic: own.presence, payload: JSON.stringify(kit.presence('offline', true)), qos: 1, retain: true,
    });
    matchingKit = simulated;
    simulated.on('message', (topic, bytes, packet) => {
      if (packet.retain || packet.qos !== 1) return;
      kit.receive(topic, bytes).then((result) => {
        if (result) return publish(simulated, own.results, JSON.stringify(result));
      }).catch(() => { onlineAt = -Infinity; });
    });
    check(await suback(simulated, own.commands) === 1, 'kit_commands_denied');
    const seen = await observe(backend, (topic, payload, packet) => {
      const data = json(payload);
      if (topic === own.presence && !packet.retain && packet.qos === 1
          && data?.device_id === device && data.boot_id === boot && data.status === 'online') return true;
    }, () => publish(simulated, own.presence, JSON.stringify(kit.presence('online')), true));
    check(seen, 'online_not_delivered');

    const heartbeat = setInterval(() => {
      publish(simulated, own.presence, JSON.stringify(kit.presence('online')), true)
        .catch(() => { onlineAt = -Infinity; });
    }, 15_000);
    simulated.once('close', () => clearInterval(heartbeat));
    return simulated;
  }

  stage = 'kit_connect';
  let matchingKit;
  await startKit();
  console.log('PASS presence-online protocol=3.1.1 tls=8883 qos=1 boot_id=' + boot);

  function command(id) {
    const now = Math.floor(Date.now() / 1000) * 1000;
    return {
      v: 1, device_id: device, command_id: run + '-' + id, type: 'display.set',
      target_boot_id: boot, issued_at: timestamp(now), expires_at: timestamp(now + 10_000),
      payload: { text: 'Xin chào Thắng ' + id },
    };
  }

  async function exchange(outgoing, expected) {
    check(onlineBoot === boot && performance.now() - onlineAt < 45_000, 'presence_stale');
    const deadline = performance.now() + timeout;
    const result = await observe(backend, (topic, payload, packet) => {
      const data = json(payload);
      if (topic !== own.results || packet.retain || packet.qos !== 1 || data?.v !== 1
          || data.device_id !== device || data.command_id !== outgoing.command_id || data.boot_id !== boot
          || performance.now() >= deadline) return;
      return data;
    }, () => publish(backend, own.commands, JSON.stringify(outgoing)));
    check(result && result.status === (expected ? 'failed' : 'flushed') && result.error_code === expected
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(result.timestamp), 'unexpected_result');
    return result;
  }

  for (let i = 1; i <= 10; i++) {
    stage = 'round-' + String(i).padStart(2, '0');
    const outgoing = command(stage);
    await exchange(outgoing, null);
    check(flushes === i && lastDisplay === outgoing.payload.text, 'display_count_or_text');
    console.log('PASS ' + stage + ' status=flushed command_id=' + outgoing.command_id + ' boot_id=' + boot + ' device_id=' + device);
  }

  stage = 'json-malformed';
  const priorDrops = drops.length;
  const priorFlushes = flushes;
  const response = await observe(backend, (topic, payload) => {
    if (topic === own.results && json(payload)?.command_id?.startsWith?.(run + '-')) return true;
  }, () => publish(backend, own.commands, '{"command_id":"' + run + '-bad",'), 1500);
  check(!response && drops.slice(priorDrops).includes('malformed_json_or_utf8') && flushes === priorFlushes,
    'malformed_json_not_dropped');
  console.log('PASS json-malformed observed_drop=1 flush_delta=0');

  stage = 'json-missing-id';
  const noId = command(stage);
  delete noId.command_id;
  const beforeMissing = drops.length;
  await publish(backend, own.commands, JSON.stringify(noId));
  await exchange(command('control-missing-id'), null);
  check(drops.slice(beforeMissing).includes('missing_command_id') && flushes === priorFlushes + 1, 'missing_id_not_dropped');
  console.log('PASS json-missing-id observed_drop=1 flush_delta=0');

  const expired = command('expired');
  expired.issued_at = timestamp(Date.now() - 20_000);
  expired.expires_at = timestamp(Date.now() - 10_000);
  for (const [name, outgoing, expected] of [
    ['json-missing-field', { ...command('missing'), payload: undefined }, 'invalid_command'],
    ['expired', expired, 'expired'],
    ['wrong-boot-id', { ...command('wrong-boot'), target_boot_id: 'previous-boot' }, 'wrong_boot_id'],
  ]) {
    stage = name;
    const before = flushes;
    await exchange(outgoing, expected);
    check(flushes === before, 'unexpected_display');
    console.log('PASS ' + name + ' error_code=' + expected + ' flush_delta=0');
  }

  stage = 'duplicate-same';
  const repeated = command('duplicate');
  const cached = await exchange(repeated, null);
  const beforeDuplicate = flushes;
  const duplicate = await exchange(repeated, null);
  check(JSON.stringify(cached) === JSON.stringify(duplicate) && beforeDuplicate === flushes, 'duplicate_not_cached');
  console.log('PASS duplicate-same cached_result=1 flush_delta=0');
  stage = 'duplicate-conflict';
  await exchange({ ...repeated, payload: { text: 'Nội dung khác' } }, 'duplicate_conflict');
  check(beforeDuplicate === flushes, 'unexpected_display');
  console.log('PASS duplicate-conflict error_code=duplicate_conflict flush_delta=0');

  stage = 'auth-wrong-password';
  const invalid = tcpMqtt('kit', 'bad-auth', undefined, true);
  const code = await connect(invalid);
  check(code === 4 || code === 5, 'wrong_password_not_confirmed_' + (code ?? 'closed'));
  console.log('PASS auth-wrong-password connack=' + code);

  for (const [caseId, role, filter] of [
    ['acl-sub-other', 'kit', other.commands],
    ['acl-sub-bare-hash', 'kit', '#'],
    ['acl-sub-prefix-hash', 'kit', 'door/v1/devices/#'],
    ['acl-sub-prefix-plus', 'kit', 'door/v1/devices/+/commands'],
    ['acl-backend-sub-own-commands', 'backend', topics(env.MQTT_BACKEND_USERNAME).commands],
  ]) {
    stage = caseId;
    const probe = await openClient(role, 'sub-probe');
    const grant = await suback(probe, filter).catch(async (error) => {
      if (filter !== '#') throw error;
      return probe.connected ? null : 'disconnected';
    });
    check(grant === 128 || (filter === '#' && grant === 'disconnected'), 'subscription_denial_not_confirmed');
    console.log('PASS ' + caseId + ' suback=' + (grant === 128 ? '0x80' : grant));
    await close(probe, true);
  }

  stage = 'acl_publish_controls';
  const peer = await openClient('kit02', 'kit02');
  check(await suback(backend, other.results) === 1, 'backend_other_results_denied');
  const authorityProbe = await openClient('kit', 'pub-other');
  await denyPublish('acl-pub-other', authorityProbe, backend, peer, other.results);
  await close(authorityProbe, true);
  const ownProbe = await openClient('kit', 'pub-own');
  await denyPublish('acl-pub-commands', ownProbe, matchingKit, backend, own.commands);
  await close(ownProbe, true);

  stage = 'presence-lwt';
  check(await observe(backend, (topic, payload, packet) => {
    const data = json(payload);
    if (topic === own.presence && !packet.retain && packet.qos === 1 && data?.v === 1
        && data.device_id === device && data.boot_id === boot && data.status === 'offline' && data.timestamp === null) return true;
  }, () => { matchingKit.stream.destroy(); }), 'lwt_not_delivered');
  check(onlineAt === -Infinity, 'offline_not_applied');
  const retainedReader = await openClient('backend', 'retained');
  check(await observe(retainedReader, (topic, payload, packet) => {
    const data = json(payload);
    if (topic === own.presence && packet.retain && packet.qos === 1 && data?.device_id === device
        && data.boot_id === boot && data.status === 'offline' && data.timestamp === null) return true;
  }, async () => check(await suback(retainedReader, own.presence) === 1, 'retained_subscription_denied')),
  'retained_lwt_not_delivered');
  console.log('PASS presence-lwt retained=1 status=offline timestamp=null boot_id=' + boot);

  stage = 'reconnect-clean';
  const reconnected = await startKit();
  const graceful = kit.presence('offline');
  check(await observe(backend, (topic, payload, packet) => {
    const data = json(payload);
    if (topic === own.presence && !packet.retain && packet.qos === 1 && data?.device_id === device
        && data.boot_id === boot && data.status === 'offline' && data.timestamp === graceful.timestamp) return true;
  }, () => publish(reconnected, own.presence, JSON.stringify(graceful), true)), 'graceful_offline_not_delivered');
  check(onlineAt === -Infinity, 'graceful_offline_not_applied');
  await close(reconnected);
  console.log('PASS reconnect-clean boot_id=' + boot + ' graceful_offline_puback=1');
  console.log('PASS cloud-suite');
}

async function checkAcl() {
  let failed = 0, blocked = 0, passed = 0, seq = 0;
  async function probe(id, topic, action) {
    const label = id + ' ' + topic;
    try {
      const proof = await action();
      if (proof === undefined) {
        ++blocked;
        console.log('BLOCKED ' + label + ' no_explicit_denial');
      } else {
        ++passed;
        if (proof) console.log('PASS ' + label + ' ' + proof);
      }
    } catch (error) {
      ++failed;
      console.log('FAIL ' + label + ' ' + (error instanceof CheckError ? error.message : 'transport_error'));
    }
  }
  async function isolated(role, action) {
    const client = await openClient(role, 'acl' + ++seq);
    try { return await action(client); }
    finally { if (client.connected) await close(client, true); }
  }
  await runAcl({
    open: openClient,
    subscribe: (id, who, topic, expected) => probe(id, topic, async () => {
      const qos = typeof who === 'string' ? await isolated(who, c => suback(c, topic)) : await suback(who, topic);
      check(qos === expected, 'unexpected_suback=' + qos);
      return 'SUBACK=' + qos;
    }),
    publish: (id, sender, receiver, topic) => probe(id, topic, async () => {
      const nonce = JSON.stringify({ probe: randomUUID() });
      const delivered = await observe(receiver, (received, bytes, packet) =>
        received === topic && packet.qos === 1 && !packet.retain && bytes.toString() === nonce ? true : undefined,
      () => publish(sender, topic, nonce));
      check(delivered, 'missing_delivery');
      return 'delivered';
    }),
    denyPublish: (id, role, observer, sender, topic) => probe(id, topic, async () => {
      await isolated(role, c => denyPublish(id + ' ' + topic, c, observer, sender, topic));
      return '';
    }),
    outside: (id, role, topic) => probe(id, topic, async () => {
      // Không tài khoản thử nào được đọc test/x. PUBACK thành công chưa chứng minh bị chặn.
      const c = tcpMqtt(role, 'outside', undefined, false, 5);
      check(await connect(c) === 0, 'mqtt5_unavailable');
      const reason = await timed('reason', new Promise((resolve, reject) => {
        c.once('disconnect', packet => resolve(packet.reasonCode));
        c.once('close', () => resolve(undefined));
        c.publish(topic, JSON.stringify({ probe: randomUUID() }), { qos: 1, retain: false },
          (err, packet) => err && err.code !== 135 ? reject(err) : resolve(err?.code ?? packet?.reasonCode));
      }));
      return reason === 135 ? 'reason=0x87' : undefined;
    }),
  });
  console.log('ACL PASS=' + passed + ' FAIL=' + failed + ' BLOCKED=' + blocked);
  process.exitCode = failed ? 1 : blocked ? 2 : 0;
}

try {
  if (acl) await checkAcl();
  else await runCloud();
} catch (error) {
  console.log('FAIL ' + stage + ' reason=' + (error instanceof CheckError ? error.message : 'transport_or_config_error'));
  process.exitCode = 1;
} finally {
  await Promise.allSettled([...clients].map((client) => close(client, true)));
}

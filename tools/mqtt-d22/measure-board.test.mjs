import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureCommand, safeErrorMessage } from './measure-board.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const topic = { commands: 'commands', results: 'results' };
const command = { v: 1, device_id: 'kit-01', command_id: 'test-1',
  target_boot_id: 'boot-1', issued_at: '2026-11-23T00:00:00Z' };
const result = { v: 1, device_id: 'kit-01', command_id: 'test-1', boot_id: 'boot-1',
  status: 'flushed', error_code: null, timestamp: '2026-11-23T00:00:00Z' };

test('Đo tại publish thật; chỉ nhận results đúng phiên, giữ kết quả tới trước PUBACK', async () => {
  const client = new EventEmitter();
  let clock = 0;
  client.publish = (name, bytes, options, callback) => {
    assert.equal(name, topic.commands);
    assert.deepEqual(JSON.parse(bytes), command);
    assert.deepEqual(options, { qos: 1, retain: false });
    clock = 5;
    client.emit('message', topic.results, Buffer.from(JSON.stringify({ ...result, boot_id: 'old' })));
    clock = 19;
    client.emit('message', topic.results, Buffer.from(JSON.stringify(result)));
    callback();
  };
  const measured = await measureCommand(client, topic, command, {
    wall: () => Date.parse(command.issued_at) + 7000 + clock, mono: () => clock,
  });
  assert.equal(measured.published_at, '2026-11-23T00:00:07.000Z');
  assert.equal(measured.result_at, '2026-11-23T00:00:07.019Z');
  assert.equal(measured.rtt_ms, 19);
  assert.equal(measured.utc_rtt_ms, 19);
  assert.equal(client.listenerCount('message'), 0);
  assert.equal(client.listenerCount('close'), 0);
});

test('Timeout hoặc disconnect dọn listener và không tự publish lại', async () => {
  for (const disconnect of [false, true]) {
    const client = new EventEmitter();
    let publishes = 0;
    client.publish = () => { ++publishes; if (disconnect) client.emit('close'); };
    await assert.rejects(measureCommand(client, topic, command, { timeoutMs: 5 }));
    assert.equal(publishes, 1);
    assert.equal(client.listenerCount('message'), 0);
    assert.equal(client.listenerCount('close'), 0);
  }
});

test('Chỉ hiển thị lỗi đã kiểm soát; che credential, URI và stack từ lỗi khác', () => {
  for (const message of ['Thiếu cấu hình đo hợp lệ', 'Không nhận được heartbeat trực tiếp',
    'Kit từ chối lệnh đo', 'Không nhận được results khớp trong phiên đo']) {
    assert.equal(safeErrorMessage(new Error(message)), message);
  }
  for (const error of [new Error('mqtts://sample-user:synthetic-secret@broker.example.com'),
    new Error('Thiếu cấu hình đo hợp lệ: password=synthetic-secret'),
    new TypeError('synthetic-secret'), 'synthetic-secret', null, { message: 'synthetic-secret' }]) {
    assert.equal(safeErrorMessage(error), 'Lỗi cấu hình, thư viện hoặc kết nối MQTT/TLS');
  }
});

test('CLI thiếu cấu hình báo đúng lỗi tiếng Việt và không in stack', () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./measure-board.mjs', import.meta.url))],
    { env: {}, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, 'Phép đo dừng: Thiếu cấu hình đo hợp lệ. Không tự gửi lại lệnh.\n');
});

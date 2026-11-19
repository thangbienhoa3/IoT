import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit, timestamp, topics } from './kit.mjs';

const start = Date.parse('2026-11-19T07:00:00Z');
const channel = topics('kit-01').commands;

function fixture() {
  const command = {
    v: 1, device_id: 'kit-01', command_id: 'test-01', type: 'display.set',
    target_boot_id: 'boot-test', issued_at: timestamp(start), expires_at: timestamp(start + 10_000),
    payload: { text: 'Xin chào Thắng' },
  };
  const state = { now: start, synced: true, flushes: [], drops: [] };
  const kit = createKit({
    device: 'kit-01', boot: 'boot-test', now: () => state.now, synced: () => state.synced,
    flush: (text) => { state.flushes.push(text); return state.pending; },
    observe: (reason) => state.drops.push(reason),
  });
  const send = (payload = command, topic = channel) => kit.receive(topic,
    Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  return { kit, command, state, send };
}

const cases = [
  ['JSON lỗi', ({ send }) => send('{"command_id":'), null, 'malformed_json_or_utf8'],
  ['JSON lỗi sau object', ({ send, command }) => send(JSON.stringify(command) + '\u0000'), null, 'malformed_json_or_utf8'],
  ['Thiếu command_id', ({ send, command }) => send({ ...command, command_id: undefined }), null, 'missing_command_id'],
  ['Thiếu payload', ({ send, command }) => send({ ...command, payload: undefined }), 'invalid_command'],
  ['Thiếu device_id', ({ send, command }) => send({ ...command, device_id: undefined }), 'invalid_command'],
  ['Sai kiểu device_id', ({ send, command }) => send({ ...command, device_id: null }), 'invalid_command'],
  ['Sai topic', ({ send, command }) => send(command, topics('kit-02').commands), null, 'wrong_topic'],
  ['Sai device_id', ({ send, command }) => send({ ...command, device_id: 'kit-02' }), null, 'wrong_device'],
  ['Sai boot_id', ({ send, command }) => send({ ...command, target_boot_id: 'boot-old' }), 'wrong_boot_id'],
  ['Hết hạn đúng tại expires_at', ({ send, state }) => { state.now += 10_000; return send(); }, 'expired'],
  ['Giờ phát vượt dung sai 2 giây', ({ send, command }) => send({ ...command, issued_at: timestamp(start + 3000) }), 'invalid_command'],
  ['Đồng hồ chưa đồng bộ', ({ send, state }) => { state.synced = false; return send(); }, 'clock_unsynced'],
  ['TTL 31 giây', ({ send, command }) => send({ ...command, expires_at: timestamp(start + 31_000) }), 'invalid_command'],
  ['Ngày UTC không hợp lệ', ({ send, command }) => send({ ...command, issued_at: '2026-02-30T07:00:00Z' }), 'invalid_command'],
  ['Khóa gốc trùng', ({ send, command }) => send(JSON.stringify(command).replace('"v":1', '"v":1,"v":1')), 'invalid_command'],
  ['Khóa payload trùng sau giải mã', ({ send, command }) => send(JSON.stringify(command).replace('"text":', '"te\\u0078t":"old","text":')), 'invalid_command'],
  ['Trường lạ', ({ send, command }) => send({ ...command, extra: true }), 'invalid_command'],
  ['UTF-8 lỗi', ({ send }) => send(Buffer.from([0xc0, 0xaf])), null, 'malformed_json_or_utf8'],
  ['Text 129 byte', ({ send, command }) => send({ ...command, payload: { text: 'ắ'.repeat(43) } }), 'invalid_command'],
  ['Text chứa surrogate lẻ', ({ send, command }) => send({ ...command, payload: { text: '\uD800' } }), 'invalid_command'],
  ['Text chỉ có khoảng trắng Unicode', ({ send, command }) => send({ ...command, payload: { text: '\u00a0\u2003' } }), 'invalid_command'],
  ['Text chứa ký tự điều khiển', ({ send, command }) => send({ ...command, payload: { text: 'A\u0085' } }), 'invalid_command'],
  ['Payload 1.025 byte', ({ send, command }) => send(JSON.stringify(command).padEnd(1025)), null, 'oversize'],
  ['Loại lệnh khác', ({ send, command }) => send({ ...command, type: 'display.other' }), 'unsupported_type'],
];

for (const [label, run, expected, reason] of cases) {
  test(label, async () => {
    const sample = fixture();
    const result = await run(sample);
    assert.equal(result?.error_code ?? null, expected);
    if (expected === null) assert.equal(result, null);
    else {
      assert.equal(result.status, 'failed');
      assert.equal(result.boot_id, 'boot-test');
      assert.equal(result.device_id, 'kit-01');
      assert.equal(result.command_id, 'test-01');
    }
    if (reason) assert.deepEqual(sample.state.drops, [reason]);
    if (expected === 'clock_unsynced') assert.equal(result.timestamp, null);
    assert.equal(sample.state.flushes.length, 0);
  });
}

test('Text 128 byte, JSON 1.024 byte, TTL 30 giây và dung sai 2 giây', async () => {
  const { command, state, send } = fixture();
  command.payload.text = 'ắ'.repeat(42) + 'ab';
  command.issued_at = timestamp(start + 2000);
  command.expires_at = timestamp(start + 32_000);
  const json = JSON.stringify(command);
  const bytes = Buffer.from(json.padEnd(json.length + 1024 - Buffer.byteLength(json)));
  assert.equal(bytes.length, 1024);
  assert.equal((await send(bytes)).status, 'flushed');
  assert.deepEqual(state.flushes, [command.payload.text]);
});

test('Trùng ID, nội dung giống nhau trả lại đúng kết quả đã lưu', async () => {
  const { command, state, send } = fixture();
  const first = await send();
  state.now += 1000;
  const { payload, ...rest } = command;
  assert.deepEqual(await send(JSON.stringify({ payload, ...rest }, null, 1)), first);
  assert.equal(state.flushes.length, 1);
});

test('Trùng ID, nội dung khác trả duplicate_conflict', async () => {
  const { command, state, send } = fixture();
  await send();
  assert.equal((await send({ ...command, payload: { text: 'Khác' } })).error_code, 'duplicate_conflict');
  assert.equal(state.flushes.length, 1);
});

test('Trùng ID khi đang cập nhật không thực thi lần hai', async () => {
  const { state, send } = fixture();
  const display = Promise.withResolvers();
  state.pending = display.promise;
  const running = send();
  assert.equal(await send(), null);
  display.resolve();
  assert.equal((await running).status, 'flushed');
  assert.equal(state.flushes.length, 1);
});

test('Cache 32 mục trả busy và cho nhận lệnh mới khi mục cũ hết hạn', async () => {
  const { command, state, send } = fixture();
  for (let i = 0; i < 32; i++) assert.equal((await send({ ...command, command_id: 'cache-' + i })).status, 'flushed');
  assert.equal((await send()).error_code, 'busy');
  assert.equal(state.flushes.length, 32);
  state.now += 10_000;
  const fresh = { ...command, issued_at: timestamp(state.now), expires_at: timestamp(state.now + 10_000) };
  assert.equal((await send(fresh)).status, 'flushed');
  assert.equal(state.flushes.length, 33);
});

test('Lỗi LCD trả display_error và cache kết quả', async () => {
  const { state, send } = fixture();
  const display = Promise.withResolvers();
  state.pending = display.promise;
  const running = send();
  display.reject(new Error('LCD mô phỏng lỗi'));
  const first = await running;
  assert.equal(first.error_code, 'display_error');
  assert.deepEqual(await send(), first);
  assert.equal(state.flushes.length, 1);
});

test('Presence online và LWT offline mang cùng boot_id', () => {
  const { kit } = fixture();
  assert.deepEqual(kit.presence('online'), {
    v: 1, device_id: 'kit-01', boot_id: 'boot-test', status: 'online', timestamp: timestamp(start),
  });
  assert.deepEqual(kit.presence('offline', true), {
    v: 1, device_id: 'kit-01', boot_id: 'boot-test', status: 'offline', timestamp: null,
  });
});

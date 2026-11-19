import { TextDecoder } from 'node:util';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const id = /^[A-Za-z0-9_-]{1,64}$/u;
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
const commandKeys = ['v', 'device_id', 'command_id', 'type', 'target_boot_id', 'issued_at', 'expires_at', 'payload'];

export const timestamp = (instant) => new Date(instant).toISOString().replace(/\.\d{3}Z$/u, 'Z');
export const topics = (device) => Object.fromEntries(
  ['commands', 'results', 'presence'].map((suffix) => [suffix, 'door/v1/devices/' + device + '/' + suffix]),
);

const validId = (value) => typeof value === 'string' && id.test(value) && !/\s/u.test(value);
const hasKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function parseInstant(value) {
  if (typeof value !== 'string' || value.length !== 20 || !utc.test(value)) return NaN;
  const instant = Date.parse(value);
  return Number.isFinite(instant) && timestamp(instant) === value ? instant : NaN;
}

// JSON.parse xác nhận cú pháp trước. Token hóa lại để giữ thông tin khóa
// trùng đã mất sau parse, kể cả hai khóa có cách escape khác nhau.
function hasDuplicateKeys(source) {
  const containers = [];
  for (const [token, colon] of source.matchAll(/("(?:[^"\\]|\\[\s\S])*")(\s*:)?|[{}\[\]]/gu)) {
    if (token === '{' || token === '[') containers.push(new Set());
    else if (token === '}' || token === ']') containers.pop();
    else if (colon !== undefined) {
      const key = JSON.parse(colon);
      const keys = containers.at(-1);
      if (keys.has(key)) return true;
      keys.add(key);
    }
  }
  return false;
}

export function createKit({ device, boot, now = Date.now, synced, flush, observe = () => {} }) {
  const ownTopics = topics(device);
  const cache = new Map();

  function result(command_id, error_code) {
    return {
      v: 1, device_id: device, command_id, boot_id: boot,
      status: error_code ? 'failed' : 'flushed', error_code,
      timestamp: synced() ? timestamp(now()) : null,
    };
  }

  function drop(reason) {
    observe(reason);
    return null;
  }

  return {
    presence(status, will = false) {
      return {
        v: 1, device_id: device, boot_id: boot, status,
        timestamp: !will && synced() ? timestamp(now()) : null,
      };
    },

    async receive(topic, bytes) {
      if (topic !== ownTopics.commands) return drop('wrong_topic');
      if (bytes.length > 1024) return drop('oversize');
      let source;
      let command;
      try {
        source = decoder.decode(bytes);
        command = JSON.parse(source);
      } catch {
        return drop('malformed_json_or_utf8');
      }
      if (!validId(command?.command_id)) return drop('missing_command_id');
      const commandId = command.command_id;
      if (validId(command.device_id) && command.device_id !== device) return drop('wrong_device');

      const { v, type, target_boot_id: targetBoot, payload } = command;
      const issued = parseInstant(command.issued_at);
      const expires = parseInstant(command.expires_at);
      const text = payload?.text;
      if (!hasKeys(command, commandKeys) || !hasKeys(payload, ['text']) || hasDuplicateKeys(source)
          || v !== 1 || !validId(command.device_id)
          || typeof type !== 'string' || !type.trim() || !validId(targetBoot)
          || !(expires > issued && expires - issued <= 30_000)
          || typeof text !== 'string' || !text.trim() || /^\p{White_Space}+$/u.test(text)
          || !text.isWellFormed() || /[\u0000-\u001f\u007f-\u009f]/u.test(text)
          || Buffer.byteLength(text) > 128) {
        return result(commandId, 'invalid_command');
      }
      if (type !== 'display.set') return result(commandId, 'unsupported_type');
      if (targetBoot !== boot) return result(commandId, 'wrong_boot_id');
      if (!synced()) return result(commandId, 'clock_unsynced');
      const current = now();
      if (issued > current + 2000) return result(commandId, 'invalid_command');

      for (const [key, entry] of cache) {
        if (entry.done && entry.expires <= current) cache.delete(key);
      }
      const content = JSON.stringify([v, device, type, targetBoot, issued, expires, text]);
      const previous = cache.get(commandId);
      if (previous) {
        if (previous.content !== content) return result(commandId, 'duplicate_conflict');
        return previous.done ? previous.result : drop('duplicate_in_progress');
      }
      if (current >= expires) return result(commandId, 'expired');
      if (cache.size >= 32) return result(commandId, 'busy');

      const entry = { expires, content, done: false };
      cache.set(commandId, entry);
      if (now() >= expires) {
        entry.result = result(commandId, 'expired');
      } else {
        try {
          await flush(text);
          entry.result = result(commandId, null);
        } catch {
          entry.result = result(commandId, 'display_error');
        }
      }
      entry.done = true;
      return entry.result;
    },
  };
}

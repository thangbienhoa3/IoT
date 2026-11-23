import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
const html = readFileSync(
  new URL("../main/portal.html", import.meta.url),
  "utf8",
);
const elements = new Map();
const calls = [];
let allowRecovery = false;
let status = { transport: "websocket", error: "ALREADY_REGISTERED", networks: [] };
let poll;
let mqttSaved = false;
const element = (id) => {
  if (!elements.has(id))
    elements.set(id, { value: "", textContent: "", replaceChildren() {} });
  return elements.get(id);
};
const context = {
  document: { getElementById: element },
  fetch: async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, body, token: options.headers["X-Portal-Token"] });
    if (url.endsWith("/mqtt")) mqttSaved = true;
    return {
      ok: true,
      json: async () =>
        url.endsWith("/status")
          ? status
          : { status: mqttSaved ? "saved" : "queued" },
    };
  },
  Option: class {},
  setInterval(fn) { poll = fn; },
  confirm: () => allowRecovery,
};
vm.runInNewContext(html.split("<script>")[1].split("</script>")[0], context);
await new Promise((resolve) => setImmediate(resolve));
assert.match(element("auth_hint").textContent, /đã đăng ký/);
element("ssid").value = "synthetic-network";
element("password").value = "synthetic-password";
element("server").value = "http://192.0.2.1:8080";
await element("form").onsubmit({ preventDefault() {} });
assert.equal(calls.at(-1).url, "/api/v1/provision");
assert.equal(Object.hasOwn(calls.at(-1).body, "reset_auth"), false);
const count = calls.length;
await element("auth_recover").onclick();
assert.equal(calls.length, count, "cancel must not request recovery");
allowRecovery = true;
await element("auth_recover").onclick();
assert.equal(calls.at(-1).url, "/api/v1/auth/recover");
await element("auth_retry").onclick();
assert.equal(calls.at(-1).url, "/api/v1/auth/retry");
console.log(
  "PORTAL01 passed: preserve enrollment on network submit, explain conflict, cancel/confirm recovery, retry existing token",
);


assert.equal(element("mqtt_form").hidden, true);
status = {
  transport: "mqtt",
  networks: [],
  mqtt: { hostname: "broker.example.com", device_id: "kit-01", username: "user-test", clock_synced: true },
};
await poll();
assert.equal(element("mqtt_form").hidden, false);
assert.equal(element("ws_auth").hidden, true);
assert.equal(element("server").disabled, true);
assert.equal(element("mqtt_device_id").value, "kit-01");
assert.equal(element("mqtt_hostname").value, "broker.example.com");
assert.equal(element("mqtt_username").value, "user-test");
assert.equal(element("mqtt_password").value, "");
await element("form").onsubmit({ preventDefault() {} });
assert.equal(Object.hasOwn(calls.at(-1).body, "server"), false);
element("mqtt_password").value = "synthetic-secret";
element("mqtt_hostname").value = "new-broker.example.com";
await poll();
assert.equal(element("mqtt_hostname").value, "new-broker.example.com");
await element("mqtt_form").onsubmit({ preventDefault() {} });
assert.deepEqual(calls.at(-1), {
  url: "/api/v1/mqtt",
  token: "__TOKEN__",
  body: {
    hostname: "new-broker.example.com",
    device_id: "kit-01",
    username: "user-test",
    password: "synthetic-secret",
  },
});
assert.equal(element("mqtt_password").value, "");
assert.match(element("mqtt_result").textContent, /Đã lưu/);
await poll();
assert.doesNotMatch(element("status").textContent, /password|synthetic-secret/);
console.log("PORTAL02 passed: MQTT form and token, Wi-Fi without LAN URL, write-only password");


status = { ...status, server: "MQTT_ONLINE" };
await poll();
assert.equal(element("mqtt_test_section").hidden, false);
assert.equal(element("test_event").disabled, false);
await element("test_event").onclick();
assert.equal(calls.at(-1).url, "/api/v1/test-event");
assert.equal(calls.at(-1).token, "__TOKEN__");
assert.deepEqual(calls.at(-1).body, {});
assert.equal(element("test_event").disabled, true);
assert.match(element("event_result").textContent, /Backend đã lưu/);
status = { ...status, server: "MQTT_PRESENCE_PENDING" };
await poll();
assert.equal(element("test_event").disabled, true);
console.log("PORTAL03 đạt: nút thử chỉ bật khi MQTT online, có token và không sửa BOOT");

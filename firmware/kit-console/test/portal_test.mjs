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
const element = (id) => {
  if (!elements.has(id))
    elements.set(id, { value: "", textContent: "", replaceChildren() {} });
  return elements.get(id);
};
const context = {
  document: { getElementById: element },
  fetch: async (url, options) => {
    calls.push({ url, body: options.body && JSON.parse(options.body) });
    return {
      ok: true,
      json: async () =>
        url.endsWith("/status")
          ? { error: "ALREADY_REGISTERED", networks: [] }
          : { status: "queued" },
    };
  },
  Option: class {},
  setInterval() {},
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

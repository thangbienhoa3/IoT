import assert from "node:assert/strict";
import { test } from "node:test";
import { pollVisible } from "../web/api.ts";

test("Polling nghỉ khi ẩn, tải ngay khi hiện và dừng sau cleanup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tab = Object.assign(new EventTarget(), { hidden: true });
  Object.defineProperty(globalThis, "document", {
    value: tab,
    configurable: true,
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
  });

  let calls = 0;
  const stop = pollVisible(async () => {
    calls++;
  });
  t.mock.timers.tick(1500);
  assert.equal(calls, 0);
  tab.hidden = false;
  tab.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls, 1);
  await Promise.resolve();
  t.mock.timers.tick(1500);
  assert.equal(calls, 2);
  await Promise.resolve();
  tab.hidden = true;
  tab.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(1500);
  assert.equal(calls, 2);
  stop();
  tab.hidden = false;
  tab.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(1500);
  assert.equal(calls, 2);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { api, ApiError, pollVisible } from "../web/api.ts";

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

test("Ẩn đường dẫn Fastify khi thiếu API, giữ lỗi nghiệp vụ cùng mã 404", async (t) => {
  const path = "kits/kit-01/access/history?limit=50&offset=0";
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: "Not Found", message: `Route GET:/api/${path} not found` },
      { status: 404 },
    ),
  );
  await assert.rejects(api(path, () => {}), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.status, 404);
    assert.doesNotMatch(err.message, /Route GET|kit-01|limit=50/);
    assert.match(err.message, /quản trị viên/);
    return true;
  });

  fetchMock.mock.mockImplementation(async () =>
    Response.json(
      { error: "USER_NOT_FOUND", message: "Không tìm thấy người dùng." },
      { status: 404 },
    ),
  );
  await assert.rejects(api(path, () => {}), {
    code: "USER_NOT_FOUND",
    message: "Không tìm thấy người dùng.",
  });
});

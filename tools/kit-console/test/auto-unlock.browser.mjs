import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { chromium, errors } from "playwright";
import { createServer } from "vite";

let vite, browser;
before(async () => {
  browser = await chromium.launch();
  vite = await createServer({
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await vite.listen();
});
after(async () => {
  await browser?.close();
  await vite?.close();
});

async function panel(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  const now = new Date("2026-12-14T09:59:55+07:00");
  await page.clock.install({ time: new Date(now.getTime() - 60000) });
  await page.clock.pauseAt(now);
  const settings = { auto_unlock_enabled: true, auto_unlock_duration_ms: 3000 };
  const person = {
    user_id: "alice",
    display_name: "Alice",
    user_status: "active",
    valid_from: null,
    valid_until: "2026-12-14T10:00:00+07:00",
  };
  await page.route("**/api/kits/demo/door/settings", (route) => {
    if (route.request().method() === "PUT")
      Object.assign(settings, route.request().postDataJSON());
    return route.fulfill({ json: settings });
  });
  await page.route("**/api/kits/demo/permissions", async (route) => {
    const time = await page.evaluate(() => Date.now());
    const permission =
      time >= Date.parse(person.valid_until) ? "expired" : "active";
    await route.fulfill({ json: { permissions: [{ ...person, permission }] } });
  });
  const body = await vite.transformIndexHtml(
    "/panel",
    `<div id="root"></div><script type="module">
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { AutoUnlockPanel } from "/auto-unlock-panel.tsx";
      createRoot(document.querySelector("#root")).render(createElement(AutoUnlockPanel,
        { deviceId: "demo", csrf: "test", endSession() {} }));
    </script>`,
  );
  await page.route("**/panel", (route) =>
    route.fulfill({ contentType: "text/html", body }),
  );
  await page.goto(vite.resolvedUrls.local[0] + "panel");
  await page.getByText("Được mở cửa", { exact: true }).waitFor();
  const slider = page.getByRole("slider");
  await slider.press("Home");
  await slider.press("ArrowRight");
  await slider.press("ArrowRight");
  assert.equal(await slider.inputValue(), "1500");
  return { page, slider, settings };
}

test("P1 phiên cũ chỉ gửi thời lượng khi lưu", async (t) => {
  const { page, settings } = await panel(t);
  settings.auto_unlock_enabled = false;
  const put = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith("/door/settings"),
  );
  await page.getByText("Lưu cấu hình").click();
  assert.deepEqual((await put).postDataJSON(), {
    auto_unlock_duration_ms: 1500,
  });
});

test("P2 quyền hết hạn khi đang sửa, nhãn đổi và bản nháp vẫn lưu được", async (t) => {
  const { page, slider } = await panel(t);
  await page.clock.runFor(15000);
  const badge = page.getByRole("listitem").locator(".badge");
  try {
    await page.getByText("Ngoài khung giờ", { exact: true }).waitFor();
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
  }
  assert.deepEqual(
    [
      await badge.innerText(),
      await slider.inputValue(),
      await page.getByText("Lưu cấu hình").isEnabled(),
    ],
    ["Ngoài khung giờ", "1500", true],
  );
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, after, test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { chromium } from "playwright";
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

async function panel(t, open = false) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  const now = new Date("2026-12-14T09:59:55+07:00");
  await page.clock.install({ time: new Date(now.getTime() - 60000) });
  await page.clock.pauseAt(now);
  const settings = { auto_unlock_enabled: true };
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
  let status;
  await page.route("**/api/kits/demo/permissions/alice", (route) => {
    status = route.request().postDataJSON().status;
    return route.fulfill({ json: { ...person, permission: status } });
  });
  await page.route("**/api/kits/demo/permissions", async (route) => {
    const time = await page.evaluate(() => Date.now());
    const permission =
      status ?? (time >= Date.parse(person.valid_until) ? "expired" : "active");
    await route.fulfill({ json: { permissions: [{ ...person, permission }] } });
  });
  const commands = Array.from({ length: 12 }, (_, i) => ({
    id: String(i), status: i === 0 && open ? "triggered" : "completed",
    action: i === 1 ? "lock" : "unlock", duration_ms: i < 2 ? null : 3000,
    issued_at: new Date(now.getTime() - i * 60000).toISOString(),
  }));
  await page.route("**/api/kits/demo/door/commands?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    const start = Number(q.get("offset"));
    const end = start + Number(q.get("limit"));
    return route.fulfill({ json: {
      opened_at: open ? new Date(now.getTime() - 601000).toISOString() : null,
      opened_by: open ? "admin" : null, lock_block_reason: null,
      commands: commands.slice(start, end), has_more: end < commands.length, block_reason: null,
    } });
  });
  const body = await vite.transformIndexHtml(
    open ? "/panel-open" : "/panel",
    `<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root" class="tab-panel" style="background:white"></div><script type="module">
      import "/style.css";
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { DoorPanel } from "/door-panel.tsx";
      createRoot(document.querySelector("#root")).render(createElement(DoorPanel,
        { device: { id: "demo", paired: 1, presence: "online", door: { proto_v: 2, enabled: true, state: "${open ? "unlocked" : "locked"}" } },
          fresh: true, csrf: "test", endSession() {} }));
    </script>`,
  );
  await page.route(open ? "**/panel-open" : "**/panel", (route) =>
    route.fulfill({ contentType: "text/html", body }),
  );
  await page.goto(vite.resolvedUrls.local[0] + (open ? "panel-open" : "panel"));
  await page.getByRole("switch", { name: "Quyền mở cửa của Alice", checked: true }).waitFor();
  assert.equal(await page.getByRole("slider").count(), 0);
  return { page, settings };
}

test("DL-18 Giữ mở quá 10 phút, khóa ngay không cần xác nhận", async (t) => {
  const { page } = await panel(t, true);
  await page.getByRole("heading", { name: /Cửa đang mở.*admin.*10 phút/ }).waitFor();
  const lock = page.getByRole("button", { name: "Khóa cửa", exact: true });
  assert.ok(await lock.isEnabled());
  assert.ok(await page.getByRole("button", { name: "Mở khóa", exact: true }).isDisabled());
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    if (process.env.KIT_DOOR_SCREENSHOTS)
      await page.screenshot({ path: process.env.KIT_DOOR_SCREENSHOTS + "/door-" + width + ".png", fullPage: true });
  }
  await page.route("**/door/lock", r => r.fulfill({ status: 202, json: { id: "lock" } }));
  const request = page.waitForRequest(r => r.url().endsWith("/door/lock"));
  await lock.click();
  assert.deepEqual((await request).postDataJSON(), {});
  assert.equal(await page.getByRole("dialog").isVisible(), false);
});

test("Cửa tách trạng thái hiện tại khỏi lịch sử và yêu cầu xác nhận", async (t) => {
  const { page } = await panel(t);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByText("Hoàn tất").first().waitFor();
  assert.ok(await page.getByRole("button", { name: "Khóa cửa", exact: true }).isDisabled());
  await page.getByRole("heading", { name: "Cửa đã khóa", exact: true }).waitFor();
  await page.clock.runFor(15000);
  await page.getByText("Chưa có hiệu lực hoặc đã hết hạn").waitFor();
  await page.getByRole("list", { name: "Quyền mở cửa theo người dùng" }).locator("strong").evaluate((el) => el.textContent = "A".repeat(80));
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.getByRole("button", { name: "Mở khóa", exact: true }).click();
  const submit = page.getByRole("button", { name: "Xác nhận mở khóa" });
  assert.ok(await submit.isDisabled());
  await page.getByLabel("Nhập MO-CUA để xác nhận").fill("MO-CUA");
  assert.ok(await submit.isEnabled());
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("dialog").isVisible(), false);
  await page.route("**/door/unlock", r => r.fulfill({ status: 202, json: { id: "unlock" } }));
  await page.getByRole("button", { name: "Mở khóa", exact: true }).click();
  await page.getByLabel("Nhập MO-CUA để xác nhận").fill("MO-CUA");
  const request = page.waitForRequest(r => r.url().endsWith("/door/unlock"));
  await submit.click();
  assert.deepEqual((await request).postDataJSON(), { confirm: "MO-CUA" });
});

test("Lệnh mở khóa phân trang 5/10, đổi cỡ về đầu và dừng ở trang cuối", async (t) => {
  const { page } = await panel(t);
  const rows = page.getByRole("table", { name: "Lịch sử lệnh cửa" }).locator("tbody tr");
  const next = page.getByRole("button", { name: "Trang sau" });
  const prev = page.getByRole("button", { name: "Trang trước" });
  await rows.first().waitFor();
  assert.equal(await rows.count(), 5);
  assert.ok(await prev.isDisabled());
  const first = await rows.first().innerText();
  await next.click();
  await page.getByText("Trang 2", { exact: true }).waitFor();
  assert.notEqual(await rows.first().innerText(), first);
  await page.getByLabel("Số dòng mỗi trang").selectOption("10");
  await page.getByText("Trang 1", { exact: true }).waitFor();
  assert.equal(await rows.count(), 10);
  assert.equal(await rows.first().innerText(), first);
  await next.click();
  await page.getByText("Trang 2", { exact: true }).waitFor();
  assert.equal(await rows.count(), 2);
  assert.ok(await next.isDisabled());
  await prev.click();
  await page.getByText("Trang 1", { exact: true }).waitFor();
});

test("P1 lưu công tắc tự mở ngay, không gửi thời lượng", async (t) => {
  const { page } = await panel(t);
  const put = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith("/door/settings"),
  );
  await page.getByLabel("Bật tự mở cửa").click();
  assert.deepEqual((await put).postDataJSON(), {
    auto_unlock_enabled: false,
  });
});

test("P2 quyền hết hạn, nhãn đổi và vẫn hủy được lịch", async (t) => {
  const { page } = await panel(t);
  await page.clock.runFor(15000);
  await page.getByText("Chưa có hiệu lực hoặc đã hết hạn").waitFor();
  assert.equal(await page.getByRole("switch", { name: /Quyền/ }).isChecked(), false);
  const request = page.waitForRequest((r) => r.method() === "PUT");
  await page.getByRole("button", { name: "Hủy quyền theo lịch" }).click();
  assert.deepEqual((await request).postDataJSON(), { status: "revoked" });
});

test("Công tắc mở cửa gửi đúng quyền bằng chuột và bàn phím", async (t) => {
  const { page } = await panel(t);
  const toggle = page.getByRole("switch", { name: /Quyền/ });
  for (const status of ["revoked", "active"]) {
    const request = page.waitForRequest((r) => r.method() === "PUT");
    if (status === "revoked") await toggle.click();
    else await toggle.press("Space");
    assert.deepEqual((await request).postDataJSON(), { status });
    await page.getByRole("switch", { name: /Quyền/, checked: status === "active" }).waitFor();
  }
  await page.route("**/permissions/alice", (r) => r.fulfill({ status: 500, json: {} }));
  await toggle.click();
  await page.getByRole("alert").waitFor();
  assert.ok(await toggle.isChecked());
});

test("Lịch sử đổi 5/10 dòng, về trang đầu và giữ bộ lọc", async (t) => {
  const page = await browser.newPage({ timezoneId: "America/New_York" });
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  const items = Array.from({ length: 12 }, (_, i) => ({
    ref_id: String(i), at: "2026-12-14T01:00:00Z", type: "recognized",
    display_name: "Người " + (i + 1), result: "denied", score: null,
  }));
  await page.route("**/api/kits/demo/users", (r) => r.fulfill({ json: { users: [] } }));
  await page.route("**/api/kits/demo/users", r => r.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.route("**/api/kits/demo/access/history?*", (r) => {
    const q = new URL(r.request().url()).searchParams;
    const start = Number(q.get("offset"));
    const end = start + Number(q.get("limit"));
    return r.fulfill({ json: { items: items.slice(start, end), has_more: end < items.length } });
  });
  const body = await vite.transformIndexHtml("/history", `
    <div id="root"></div><script type="module">
      import "/style.css";
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { AccessPanel } from "/access-panel.tsx";
      createRoot(document.querySelector("#root")).render(createElement(AccessPanel,
        { deviceId: "demo", endSession() {} }));
    </script>`);
  await page.route("**/history", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto(vite.resolvedUrls.local[0] + "history");
  await page.getByText("Không tải được danh sách người dùng.").waitFor();
  await page.getByRole("button", { name: "Tải lại danh sách" }).click();
  await page.locator("select:disabled").waitFor({ state: "detached" });
  await page.getByLabel("Từ ngày").fill("2026-12-14");
  const request = page.waitForRequest(r => r.url().includes("to="));
  await page.getByLabel("Đến ngày").fill("2026-12-14");
  const params = new URL((await request).url()).searchParams;
  assert.equal(params.get("from"), "2026-12-13T17:00:00.000Z");
  assert.equal(params.get("to"), "2026-12-14T17:00:00.000Z");
  const rows = page.locator("tbody tr");
  const next = page.getByRole("button", { name: "Trang sau" });
  await page.getByLabel("Loại sự kiện").selectOption("recognized");
  await next.click();
  await page.getByText("Người 6", { exact: true }).waitFor();
  assert.equal(await rows.count(), 5);
  await page.getByLabel("Số dòng mỗi trang").selectOption("10");
  await page.getByText("Người 1", { exact: true }).waitFor();
  assert.equal(await rows.count(), 10);
  assert.equal(await page.getByLabel("Loại sự kiện").inputValue(), "recognized");
  await next.click();
  await page.getByText("Người 12", { exact: true }).waitFor();
  assert.equal(await rows.count(), 2);
  assert.ok(await next.isDisabled());
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
});

async function facePanel(t, events = [], commands = [], presence = {}) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, timezoneId: "Asia/Ho_Chi_Minh" });
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  const users = ["a", "b", "c"].map((user_id, i) => ({
    user_id, display_name: "An", status: "active", template_count: 2 - i,
  }));
  const templates = ["b", "a", "a", "d"].map((user_id, i) => ({
    user_id, template_id: i + 1, store_epoch: i === 2 ? 1 : 2, pose_tag: "front",
  }));
  const face = {
    capability: { supported: true, online: true, boot_id: "boot" },
    presence_face: { health: "healthy", camera_ok: true, epoch: 2, generation: 3, ...presence },
    templates, commands,
  };
  for (const [path, json] of [["face", face], ["users", { users }], ["face/events", { events }]])
    await page.route("**/api/kits/demo/" + path, (r) => r.fulfill({ json }));
  const body = await vite.transformIndexHtml("/directory", `
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <main class="container"><section class="surface"><div id="root" class="tab-panel"></div></section></main><script type="module">
      import "/style.css";
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { FacePanel } from "/face-panel.tsx";
      createRoot(document.querySelector("#root")).render(createElement(FacePanel,
        { device: { id: "demo", face_supported: true, presence: "online", boot_id: "boot" },
          fresh: true, csrf: "test", endSession() {} }));
    </script>`);
  await page.route("**/directory", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto(vite.resolvedUrls.local[0] + "directory");
  return { page, face };
}

const people = (page) =>
  page.getByRole("table", { name: "Danh sách người dùng" }).getByRole("button");

test("MH-S01 kho mới rỗng yêu cầu đăng ký lại từng mẫu cũ", async (t) => {
  const { page } = await facePanel(t, [], [], { epoch: 3, generation: 0, count: 0 });
  await people(page).first().waitFor();
  let again = 0;
  for (const person of await people(page).all()) {
    await person.click();
    again += await page.getByText("Cần đăng ký lại", { exact: true }).count();
    assert.equal(await page.getByText("Chờ đối soát", { exact: true }).count(), 0);
  }
  assert.equal(again, 4);
});

test("Danh sách người dùng nhóm mẫu theo ID và giữ mẫu chưa liên kết", async (t) => {
  const { page, face } = await facePanel(t);
  await people(page).first().waitFor();
  assert.equal(await people(page).count(), 4);
  const card = page.getByRole("region", { name: /Mẫu khuôn mặt của/ });
  const samples = card.getByRole("listitem").filter({ hasText: "Mẫu #" });
  assert.match(await samples.nth(0).innerText(), /Góc thẳng\s+Mẫu #2/);
  assert.match(await samples.nth(1).innerText(), /Mẫu #3, epoch 1\s+Chờ đối soát/);
  assert.equal(await card.getByText(/còn thiếu/).count(), 4);
  const buttons = card.getByRole("button", { name: "Xóa mẫu góc thẳng của An" });
  assert.ok(await buttons.first().isEnabled());
  assert.ok(await buttons.last().isDisabled());
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await buttons.first().click();
  const dialog = page.getByRole("dialog");
  assert.ok(await dialog.getByText(/Không thể đăng ký bù/).isVisible());
  assert.ok(await dialog.getByText("Hủy").evaluate(el => el === document.activeElement));
  face.presence_face.generation++;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await dialog.getByText(/Kho đã thay đổi/).waitFor();
  assert.ok(await dialog.getByText("Xác nhận xóa", { exact: true }).isDisabled());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await card.getByRole("button", { name: "Xóa toàn bộ mẫu" }).click();
  assert.ok(await dialog.getByText(/Xóa 1 mẫu của An/).isVisible());
  await dialog.getByText("Hủy").click();
  await people(page).nth(1).click();
  assert.ok(await card.getByText("Mẫu #1", { exact: true }).isVisible());
  await people(page).nth(2).click();
  assert.ok(await card.getByText("Chưa lưu mẫu khuôn mặt.").isVisible());
  await people(page).nth(3).click();
  assert.ok(await card.getByText("Mẫu #4", { exact: true }).isVisible());
  assert.equal(await card.getByRole("button", { name: /Đăng ký|Xóa toàn bộ/ }).count(), 0);
  await page.getByLabel("Tìm theo tên").fill("Bình");
  await page.getByText("Không có người phù hợp").waitFor();
  await page.getByText("Xóa bộ lọc").click();
  assert.equal(await people(page).count(), 4);
});

test("Lịch sử Face AI phân biệt góc, mẫu đã xóa, giờ kit và kết quả lệnh", async (t) => {
  const time = (s) => `2026-01-02T02:03:${s}Z`;
  const event = {
    event_type: "face.recognized", user_id: "a", display_name: "An", store_epoch: 2,
    template_id: 2, score: 0.865, margin: 0.152, received_at: time("19"),
  };
  const command = {
    command_type: "face.enroll", user_id: "a", status: "completed",
    result_template_id: 2, result_removed: null, issued_at: time("01"), finished_at: time("12"),
  };
  const { page } = await facePanel(t, [
    { ...event, event_id: "1", occurred_at: time("14") },
    { ...event, event_id: "2", occurred_at: time("07"), template_id: 99 },
    { ...event, event_id: "3", occurred_at: null, store_epoch: 1, score: null, margin: null },
  ], [
    { ...command, id: "1", enroll_mode: "multi_5", result_template_count: 5 },
    { ...command, id: "2", status: "failed", error_code: "CAMERA_ERROR", result_template_id: null },
    { ...command, id: "3", enroll_mode: "single", result_template_count: 1 },
  ]);
  await page.getByRole("button", { name: "Lịch sử nhận diện và lệnh" }).click();
  const tables = page.getByRole("table");
  const eventRows = tables.first().locator("tbody tr");
  assert.deepEqual(await eventRows.locator("td:nth-child(2) strong + span").allTextContents(), [
    "Góc thẳng, mẫu #2, điểm 0.865, chênh lệch 0.152",
    "mẫu #99, điểm 0.865, chênh lệch 0.152",
    "mẫu #2",
  ]);
  assert.deepEqual(await eventRows.locator("td:last-child span").allTextContents(), [
    "Máy chủ nhận trễ 12 giây", "Kit chưa đồng bộ giờ",
  ]);
  assert.match(await eventRows.last().locator("td:last-child").innerText(), /^02\/01\/2026 09:03:19/);
  const rows = tables.last().locator("tbody tr");
  assert.match(await rows.first().innerText(), /An\s+Đã lưu 5 mẫu.*mất 11 giây/s);
  assert.match(await rows.nth(1).innerText(), /CAMERA_ERROR/);
  assert.match(await rows.last().innerText(), /Mẫu #2/);
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  }
});

test("Hai bảng Face AI chuyển trang độc lập", async (t) => {
  const at = "2026-12-14T01:00:00Z";
  const { page } = await facePanel(t,
    Array.from({ length: 6 }, (_, i) => ({
      event_id: String(i), event_type: "face.unknown", occurred_at: at,
      received_at: at, score: null, margin: null, template_id: null,
    })),
    Array.from({ length: 8 }, (_, i) => ({
      id: String(i), command_type: "face.enroll", status: "completed",
      issued_at: at, finished_at: at, result_template_id: i + 1,
    })),
  );
  await page.getByRole("button", { name: "Lịch sử nhận diện và lệnh" }).click();
  const events = page.locator("section").filter({ has: page.getByRole("table", { name: "Lịch sử nhận diện" }) }).last();
  const commands = page.locator("section").filter({ has: page.getByRole("table", { name: "Lịch sử thao tác" }) }).last();
  await events.getByRole("button", { name: "Trang sau" }).click();
  assert.equal(await events.locator("tbody tr").count(), 1);
  assert.equal(await commands.locator("tbody tr").count(), 5);
  await commands.getByLabel("Số dòng mỗi trang").selectOption("10");
  assert.equal(await commands.locator("tbody tr").count(), 8);
  assert.equal(await events.locator("tbody tr").count(), 1);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
});

test("Sự kiện gần nhất nhóm đúng ID, giữ cảnh báo và căn giờ trên màn hình hẹp", async (t) => {
  const page = await browser.newPage({ timezoneId: "America/New_York" });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await page.clock.setFixedTime(new Date("2026-12-14T12:00:00+07:00"));
  const totals = { recognized: 4, opened: 4, remote: 2, unknown: 0, ambiguous: 0 };
  const series = Array.from({ length: 24 }, (_, i) => ({
    ...totals, recognized: i % 4, remote: i % 2, t: new Date(Date.UTC(2026, 11, 13, 17 + i)).toISOString(),
  }));
  const top_users = [{ user_id: "a", display_name: "Người dùng A", count: 3 },
    { user_id: "b", display_name: "Người dùng B", count: 1 }];
  await page.route("**/access/stats?*", (r) => r.fulfill({ json: {
    range: "today", bucket: "hour", series, totals, top_users,
  } }));
  await page.route("**/access/stats?*", r => r.fulfill({ status: 503, json: {} }), { times: 1 });
  const face = { user_id: "a", display_name: "Người dùng A", type: "recognized", result: "opened", duration_ms: 3000 };
  const remote = { type: "remote", actor: "admin", result: "opened", duration_ms: 3000 };
  const items = [
    { ...face, at: "11:52:55" },
    { ...remote, at: "11:50:03" },
    { ...face, at: "11:49:47" },
    { ...face, at: "11:49:42" },
    { ...face, user_id: "b", at: "11:49:38" },
    { ...remote, at: "15:22:55", duration_ms: 5000, result: "unconfirmed" },
  ].map((item, i) => ({ ...item, ref_id: String(i),
    at: (i === 5 ? "2026-12-13T" : "2026-12-14T") + item.at + "+07:00" }));
  await page.route("**/access/history?*", (r) => r.fulfill({ json: { items } }));
  const body = await vite.transformIndexHtml("/overview", `
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <main class="container"><section class="surface"><div id="root" class="tab-panel"></div></section></main>
    <script type="module">
      import "/style.css";
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { OverviewPanel } from "/overview-panel.tsx";
      createRoot(document.querySelector("#root")).render(createElement(OverviewPanel,
        { deviceId: "demo", online: false, endSession() {} }));
    </script>`);
  await page.route("**/overview", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto(vite.resolvedUrls.local[0] + "overview");
  await page.getByRole("button", { name: "Thử lại" }).click();
  await page.getByText(/Số liệu đã lưu/).waitFor();
  assert.equal(await page.locator(".chart-tick").first().textContent(), "0 giờ");
  const rows = page.getByRole("list", { name: "Sự kiện gần nhất" }).getByRole("listitem");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 5);
  assert.match(await rows.first().innerText(), /Khuôn mặt · Mở 3 s/);
  assert.match(await rows.nth(1).innerText(), /admin \(quản trị\)/);
  assert.match(await rows.nth(2).innerText(), /×2/);
  assert.match(await rows.last().innerText(), /15:22:55\s+13\/12[\s\S]*admin[\s\S]*Yêu cầu 5 s[\s\S]*Chưa xác nhận/);
  for (const width of [1440, 820, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 320) await rows.first().locator("strong").evaluate(el => el.textContent = "A".repeat(80));
    assert.ok(await rows.evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth)));
    const edges = await rows.locator("time").evaluateAll(els => els.map(el => el.getBoundingClientRect().right));
    assert.ok(Math.max(...edges) - Math.min(...edges) < 1);
  }
});

test("Đăng ký Google Authenticator lần đầu trên màn hình nhỏ", async (t) => {
  const page = await browser.newPage({ viewport: { width: 375, height: 720 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route("**/api/auth/me", r => r.fulfill({ status: 401, json: {} }));
  let request;
  await page.route("**/api/auth/login", r => {
    request = r.request().postDataJSON();
    if (request.code) return r.fulfill({ status: 401, json: { error: "UNAUTHORIZED", message: "Mã sai" } });
    return r.fulfill({ json: { enrollment: "demo", qr: "data:image/png;base64,", manual: "A".repeat(32) } });
  });
  await page.goto(vite.resolvedUrls.local[0]);
  await page.getByLabel("Tên đăng nhập").fill("demo");
  await page.getByLabel("Mật khẩu").fill("demo");
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await page.getByAltText("Mã QR thiết lập Google Authenticator").waitFor();
  assert.equal(request.setup, true);
  await page.locator("summary").click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByLabel("Mã xác thực").fill("001234");
  await page.getByRole("button", { name: "Bật 2FA và đăng nhập" }).click();
  await page.getByText("Mã sai").waitFor();
  assert.equal(request.enrollment, "demo");
  assert.equal(request.code, "001234");
  await page.getByRole("button", { name: "Nhập lại tài khoản" }).click();
  assert.equal(await page.getByAltText("Mã QR thiết lập Google Authenticator").count(), 0);
});

test("Xuất Excel lấy đủ mọi trang theo bộ lọc, bỏ dòng trùng và báo lỗi", async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const items = Array.from({ length: 450 }, (_, i) => ({
    ref_id: String(i), at: "2026-12-14T01:00:00Z", type: "recognized", user_id: "a",
    display_name: "Người " + i, result: "opened", score: 0.8, reason: null,
  }));
  const queries = [];
  await page.route("**/api/kits/demo/users", (r) => r.fulfill({ json: { users: [] } }));
  await page.route("**/api/kits/demo/access/history?*", (r) => {
    const q = new URL(r.request().url()).searchParams;
    if (q.get("limit") !== "200") return r.fulfill({ json: { items: items.slice(0, 5), has_more: true } });
    queries.push(q);
    const start = Number(q.get("offset"));
    // Trang 2 lặp lại một dòng của trang 1.
    const rows = items.slice(start ? start - 1 : 0, start + 200);
    return r.fulfill({ json: { items: rows, has_more: start + 200 < items.length } });
  });
  const body = await vite.transformIndexHtml("/export", `
    <div id="root"></div><script type="module">
      import "/style.css";
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { AccessPanel } from "/access-panel.tsx";
      createRoot(document.querySelector("#root")).render(createElement(AccessPanel,
        { deviceId: "demo", endSession() {} }));
    </script>`);
  await page.route("**/export", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto(vite.resolvedUrls.local[0] + "export");
  await page.getByLabel("Loại sự kiện").selectOption("recognized");
  await page.getByRole("button", { name: "Xuất Excel" }).click();
  const dialog = page.getByRole("dialog");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Tải file Excel" }).click();
  const file = await download;
  assert.match(file.suggestedFilename(), /^lich-su-ra-vao_demo_\d{4}-\d\d-\d\d\.xlsx$/);
  const xml = strFromU8(unzipSync(readFileSync(await file.path()))["xl/worksheets/sheet1.xml"]);
  assert.equal(xml.match(/<row /g).length, 451);
  assert.deepEqual(queries.map((q) => q.get("offset")), ["0", "200", "400"]);
  assert.ok(queries.every((q) => q.get("type") === "recognized"));
  assert.equal(new Set(queries.map((q) => q.get("to"))).size, 1);
  await dialog.waitFor({ state: "hidden" });

  await page.route("**/access/history?*limit=200*", (r) => r.fulfill({ status: 503, json: {} }));
  await page.getByRole("button", { name: "Xuất Excel" }).click();
  await dialog.getByRole("button", { name: "Tải file Excel" }).click();
  await dialog.getByRole("alert").waitFor();
  assert.ok(await dialog.getByRole("button", { name: "Tải file Excel" }).isEnabled());
});

test("Khung trang: menu máy tính, thanh dưới điện thoại và xác nhận OTA", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const kit = {
    id: "kit-01", paired: 1, presence: "online", transport: "mqtt", ip: "192.0.2.1", firmware: "0.1.2",
    app_version: "0.1.2", boot_id: "boot", last_seen: Date.now(), ota_state: "ready", running_partition: "ota_0",
    door: { proto_v: 2, enabled: true, state: "locked" },
  };
  const json = {
    "auth/me": { user: { id: "1", username: "admin" }, csrf_token: "t", expires_at: "2027-01-01T00:00:00Z" },
    "admin/devices": { devices: [kit], ota_enabled: true },
    "admin/ota/releases": { releases: [{ id: "r1", version: "0.1.3", profile: "secure", floor: 1, size: 10, sha256: "a".repeat(64) }] },
  };
  let started = 0;
  await page.route("**/api/**", (r) => {
    const path = new URL(r.request().url()).pathname.replace("/api/", "");
    if (r.request().method() === "POST") { started++; return r.fulfill({ status: 202, json: {} }); }
    if (json[path]) return r.fulfill({ json: json[path] });
    if (path.endsWith("/ota")) return r.fulfill({ json: { jobs: [] } });
    return r.fulfill({ status: 503, json: {} });
  });
  await page.goto(vite.resolvedUrls.local[0]);
  const nav = page.getByRole("navigation", { name: "Khu vực" });
  await nav.getByRole("button", { name: "Tổng quan", exact: true }).waitFor();
  assert.equal(await nav.getByRole("button").count(), 6);
  await nav.getByRole("button", { name: "Cập nhật OTA" }).click();
  await page.getByLabel("Bản firmware đã lưu").selectOption("r1");
  await page.getByRole("button", { name: "Kích hoạt OTA" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Hủy" }).click();
  assert.equal(started, 0);
  await page.getByRole("button", { name: "Kích hoạt OTA" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Xác nhận cập nhật" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(started, 1);
  await page.setViewportSize({ width: 375, height: 812 });
  await nav.getByRole("button", { name: "Thêm" }).waitFor();
  assert.equal(await nav.getByRole("button").count(), 5);
  await nav.getByRole("button", { name: "Thêm" }).click();
  await page.getByRole("button", { name: /^Thiết bị/ }).waitFor();
  // Mục Thêm không có trên máy tính nên phải về Tổng quan.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("heading", { name: "Tổng quan", level: 1 }).waitFor();
  assert.equal(await nav.locator('[aria-current="page"]').innerText(), "Tổng quan");
});

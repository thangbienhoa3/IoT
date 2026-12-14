import assert from "node:assert/strict";
import { test } from "node:test";
import { groupTemplates, type FaceTemplate } from "../web/face-templates.js";

const poses = ["front", "left", "right", "up", "down"] as const;
const full: FaceTemplate[] = poses.map((pose_tag, i) => ({
  user_id: "a",
  display_name: null,
  store_epoch: 2,
  template_id: i + 1,
  enrolled_at: "2026-12-14T03:00:00Z",
  pose_tag,
}));
const legacy = { ...full[0]!, template_id: 6, pose_tag: null };

test("Một lần đăng ký đủ 5 góc", () => {
  const result = groupTemplates(full, 2);
  assert.deepEqual([...result.registrations.values()], [full]);
  assert.equal(result.poseCount, 5);
});

test("Một mẫu cũ chưa xác định được góc", () => {
  const result = groupTemplates([legacy], 2);
  assert.deepEqual(result.legacy, [legacy]);
  assert.equal(result.poseCount, 0);
  assert.equal(result.registrations.size, 0);
});

test("Mẫu cũ cùng thời điểm vẫn nằm ngoài nhóm 5 góc", () => {
  const result = groupTemplates([legacy, ...full], 2);
  assert.deepEqual(result.legacy, [legacy]);
  assert.deepEqual([...result.registrations.values()], [full]);
  assert.equal(result.poseCount, 5);
});

test("Sai epoch thì chờ đối soát, kể cả mẫu cũ", () => {
  const rows = [full[0]!, legacy];
  const result = groupTemplates(rows, 3);
  assert.deepEqual(result.pending, rows);
  assert.equal(result.poseCount, 0);
  assert.equal(result.legacy.length + result.registrations.size, 0);
});

test("Người chưa có mẫu", () => {
  assert.deepEqual(groupTemplates([], 2), {
    registrations: new Map(),
    legacy: [],
    pending: [],
    poseCount: 0,
  });
});

test("Hai lần đăng ký cùng góc chỉ tính một góc", () => {
  const front = full[0]!;
  const later = {
    ...front,
    template_id: 7,
    enrolled_at: "2026-12-15T03:00:00Z",
  };
  const result = groupTemplates([front, later], 2);
  assert.equal(result.registrations.size, 2);
  assert.equal(result.poseCount, 1);
});

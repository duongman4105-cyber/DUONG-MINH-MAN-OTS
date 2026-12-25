import test from "node:test";
import assert from "node:assert/strict";
import { buildReviewItems, itemsForFilter } from "./reviewQueue.js";

const candidates = [
  { id: 1, tracklet_a: "A1", tracklet_b: "B1", camera_a: "CAM1", camera_b: "CAM2", score: 0.8, status: "pending" },
  { id: 2, tracklet_a: "A2", tracklet_b: "B2", camera_a: "CAM1", camera_b: "CAM2", score: 0.6, status: "same" },
  { id: 3, tracklet_a: "A3", tracklet_b: "B3", camera_a: "CAM2", camera_b: "CAM3", score: 0.5, status: "different" },
];

test("a decided pair leaves the queue and keeps the candidate's photos and score", () => {
  const decisions = [{ id: 9, tracklet_a: "B2", tracklet_b: "A2", decision: "same", decided_by: "admin", updated_at: "2026-12-25T10:00:00+07:00" }];
  const { pending, reviewed } = buildReviewItems(candidates, decisions);
  assert.deepEqual(pending.map((c) => c.id), [1, 3]);
  assert.equal(reviewed.length, 1);
  assert.equal(reviewed[0].id, 2);
  assert.equal(reviewed[0].tracklet_a, "A2");
  assert.equal(reviewed[0].score, 0.6);
  assert.equal(reviewed[0].decided_by, "admin");
});

test("an undone decision puts the pair back in the queue as pending", () => {
  const { pending } = buildReviewItems(candidates, []);
  assert.equal(pending.find((c) => c.id === 3).status, "pending");
});

test("decisions stay listed after a new match run, with cameras from the sightings", () => {
  const decisions = [
    { id: 4, tracklet_a: "X1", tracklet_b: "Y1", decision: "different", decided_by: "admin", updated_at: "2026-12-25T09:00:00+07:00" },
    { id: 5, tracklet_a: "X2", tracklet_b: "Y2", decision: "same", decided_by: "admin", updated_at: "2026-12-25T08:00:00+07:00" },
  ];
  const details = new Map([["X1", { cam_id: "CAM1" }], ["Y1", { cam_id: "CAM3" }]]);
  const items = buildReviewItems([], decisions, details);
  assert.deepEqual(items.reviewed.map((r) => r.id), ["decision-4", "decision-5"]);
  assert.equal(items.reviewed[0].camera_a, "CAM1");
  assert.equal(items.reviewed[0].camera_b, "CAM3");
  assert.equal(items.reviewed[1].camera_a, null);
  assert.deepEqual(itemsForFilter(items, "same").map((r) => r.id), ["decision-5"]);
  assert.deepEqual(itemsForFilter(items, "different").map((r) => r.id), ["decision-4"]);
  assert.equal(itemsForFilter(items, "pending").length, 0);
  assert.equal(itemsForFilter(items, "all").length, 2);
});

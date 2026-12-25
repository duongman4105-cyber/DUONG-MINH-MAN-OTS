// Run from Frontend/: node --test src/lib/matchSettings.test.js
import assert from "node:assert/strict";
import test from "node:test";
import { routeGapWarnings } from "./matchSettings.js";

const route = (from, to, min_s, max_s) => ({ from, to, min_s, max_s });
const CAMS = ["CAM1", "CAM2", "CAM3"];

test("route map of the 26/11 batch gives no warning at 30 s", () => {
  const routes = [route("CAM1", "CAM2", -0.7, 11.4), route("CAM2", "CAM3", -46.5, 0.1), route("CAM1", "CAM3", -1.3, 10.5)];
  assert.deepEqual(routeGapWarnings(routes, 30, CAMS), []);
});

test("a direct route longer than the gap is reported", () => {
  const warnings = routeGapWarnings([route("CAM1", "CAM3", -3, 40)], 30, CAMS);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Tuyến CAM1 → CAM3 cho tới 40 giây nhưng khoảng lệch tối đa chỉ 30 giây/);
  assert.deepEqual(routeGapWarnings([route("CAM1", "CAM3", -3, 30)], 30, CAMS), []);
});

test("a pair joined only through a middle camera counts the 30 s spent there", () => {
  const warnings = routeGapWarnings([route("CAM1", "CAM2", -3, 15), route("CAM2", "CAM3", -3, 10)], 30, CAMS);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^CAM1 → CAM3 không có tuyến thẳng, đi qua CAM2 mất tới 55 giây \(tính cả 30 giây ở camera giữa\)/);
  assert.deepEqual(routeGapWarnings([route("CAM1", "CAM2", -3, 15), route("CAM2", "CAM3", -3, 10)], 55, CAMS), []);
});

test("a pair with its own route ignores longer routes through other cameras", () => {
  const routes = [route("CAM1", "CAM2", -3, 15), route("CAM2", "CAM3", -3, 10), route("CAM1", "CAM3", -3, 20)];
  assert.deepEqual(routeGapWarnings(routes, 30, CAMS), []);
});

test("longer chains add 30 s for each middle camera and the longest path is named", () => {
  const routes = [route("A", "B", 0, 5), route("B", "C", 0, 5), route("C", "D", 0, 5)];
  const warnings = routeGapWarnings(routes, 30, ["A", "B", "C", "D"]);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.some((text) => text.startsWith("A → C không có tuyến thẳng, đi qua B mất tới 40 giây (tính cả 30 giây")));
  assert.ok(warnings.some((text) => text.startsWith("B → D không có tuyến thẳng, đi qua C mất tới 40 giây")));
  assert.ok(warnings.some((text) => text.startsWith("A → D không có tuyến thẳng, đi qua B, C mất tới 75 giây (tính cả 60 giây")));
});

test("cameras outside the batch are not reported, but can be the middle camera", () => {
  const routes = [route("CAM1", "CAM9", 0, 40), route("CAM9", "CAM2", 0, 5)];
  const warnings = routeGapWarnings(routes, 30, ["CAM1", "CAM2"]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^CAM1 → CAM2 không có tuyến thẳng, đi qua CAM9 mất tới 75 giây/);
});

test("direction matters and unfinished rows are skipped", () => {
  assert.deepEqual(routeGapWarnings([route("CAM1", "CAM2", 0, 10), route("CAM2", "CAM1", 0, 10)], 30, CAMS), []);
  assert.deepEqual(routeGapWarnings([route("CAM1", "", 0, 90), route("CAM1", "CAM2", 0, "")], 30, CAMS), []);
  assert.deepEqual(routeGapWarnings([route("CAM1", "CAM2", 0, 90)], "", CAMS), []);
});

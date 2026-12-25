import test from "node:test";
import assert from "node:assert/strict";
import { hitTestBoxes } from "./trackOverlay.js";

const far = { id: "far", x: 100, y: 100, width: 10, height: 8 };
const big = { id: "big", x: 0, y: 0, width: 90, height: 90 };

test("a finger reaches a small box from farther away than a mouse", () => {
  assert.equal(hitTestBoxes([far], 126, 104), null);
  assert.equal(hitTestBoxes([far], 126, 104, { touch: true })?.id, "far");
  assert.equal(hitTestBoxes([far], 140, 104, { touch: true }), null);
});

test("a box under the point beats a nearby one, then the smallest wins", () => {
  const inner = { id: "inner", x: 20, y: 20, width: 20, height: 20 };
  assert.equal(hitTestBoxes([big, far], 95, 104, { touch: true })?.id, "far");
  assert.equal(hitTestBoxes([big, far], 85, 85, { touch: true })?.id, "big");
  assert.equal(hitTestBoxes([big, inner], 30, 30)?.id, "inner");
});

import test from "node:test";
import assert from "node:assert/strict";
import { insertIndex } from "./roi.js";

const square = [[0, 0], [100, 0], [100, 100], [0, 100]];

test("fewer than 3 points: the new point is appended", () => {
  assert.equal(insertIndex([], [5, 5]), 0);
  assert.equal(insertIndex([[0, 0], [10, 0]], [5, 5]), 2);
});

test("a point near a side goes between that side's corners", () => {
  assert.equal(insertIndex(square, [50, -3]), 1);
  assert.equal(insertIndex(square, [103, 50]), 2);
  assert.equal(insertIndex(square, [50, 104]), 3);
  assert.equal(insertIndex(square, [-2, 40]), 4);
});

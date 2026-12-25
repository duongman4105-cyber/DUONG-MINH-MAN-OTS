import test from "node:test";
import assert from "node:assert/strict";
import { formatTimeTyping, normalizeTime, startFromFileName, stepTime } from "./timeInput.js";

test("typing digits puts the colons in", () => {
  assert.equal(formatTimeTyping("1"), "1");
  assert.equal(formatTimeTyping("13"), "13");
  assert.equal(formatTimeTyping("130"), "13:0");
  assert.equal(formatTimeTyping("130935"), "13:09:35");
  assert.equal(formatTimeTyping("13093599"), "13:09:35");
  assert.equal(formatTimeTyping("13:9:5"), "13:9:5");
  assert.equal(formatTimeTyping("13::09"), "13:09");
  assert.equal(formatTimeTyping("13h09"), "13:09");
  assert.equal(formatTimeTyping("13:0935"), "13:09:35");
});

test("leaving the box fills in zeros, and keeps text that is not a time", () => {
  assert.equal(normalizeTime("13:9:5"), "13:09:05");
  assert.equal(normalizeTime("1309"), "13:09:00");
  assert.equal(normalizeTime("13:09"), "13:09:00");
  assert.equal(normalizeTime("7"), "07:00:00");
  assert.equal(normalizeTime("13:09:"), "13:09:00");
  assert.equal(normalizeTime("25:00:00"), "25:00:00");
  assert.equal(normalizeTime("13:60"), "13:60");
  assert.equal(normalizeTime("130"), "130");
  assert.equal(normalizeTime(""), "");
});

test("arrow keys step the time and wrap round midnight", () => {
  assert.equal(stepTime("13:09:59", 1), "13:10:00");
  assert.equal(stepTime("00:00:00", -1), "23:59:59");
  assert.equal(stepTime("23:59:30", 60), "00:00:30");
  assert.equal(stepTime("13:9", 1), "13:09:01");
  assert.equal(stepTime("abc", 1), "abc");
});

test("date and time are read from file names like the desktop app", () => {
  assert.deepEqual(startFromFileName("CAM1_20261126_130935.mp4"), { date: "2026-11-26", time: "13:09:35" });
  assert.deepEqual(startFromFileName("C:\\videos\\cam_02-20261218205700.mp4"), { date: "2026-12-18", time: "20:57:00" });
  assert.equal(startFromFileName("CAM1.mp4"), null);
  assert.equal(startFromFileName("CAM1_20260231_130935.mp4"), null);
  assert.equal(startFromFileName("CAM1_20261126_250935.mp4"), null);
});

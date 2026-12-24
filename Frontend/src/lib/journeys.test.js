// Run from Frontend/: node --test src/lib/journeys.test.js
import assert from "node:assert/strict";
import test from "node:test";
import { orderStops } from "./journeyOrder.js";
import { describeColor, describePlate, groupEvents } from "./journeys.js";

// Đợt 26/11: CAM2 and CAM3 watch the same stretch, so CAM3 often sees the
// vehicle before CAM2 even though the road goes CAM1 → CAM2 → CAM3.
const topology = {
  routes: [
    { from: "CAM1", to: "CAM2", min_s: -3, max_s: 15 },
    { from: "CAM2", to: "CAM3", min_s: -3, max_s: 10 },
    { from: "CAM1", to: "CAM3", min_s: -3, max_s: 40 },
  ],
  overlap: [["CAM2", "CAM3"]],
};

const at = (seconds) => new Date(Date.UTC(2026, 10, 26, 6, 14, seconds)).toISOString();
const sighting = (event_id, cam_id, start, end, extra = {}) => ({
  event_id, cam_id, timestamp: at(start), t_end: at(end),
  batch_id: "batch_e2e_035", global_id: "G000313", ...extra,
});

const cams = (stops) => stops.map((stop) => stop.cam_id);

test("routes put CAM2 before CAM3 even when CAM3 saw the vehicle first", () => {
  const events = [
    sighting(1, "CAM1", 0, 2),
    sighting(3, "CAM3", 5, 9),
    sighting(2, "CAM2", 6, 10),
  ];
  const stops = orderStops(events, topology);
  assert.deepEqual(cams(stops), ["CAM1", "CAM2", "CAM3"]);
  assert.equal(stops[2].together, true, "CAM3 within 3 s of CAM2 on an overlap pair");
  assert.equal(stops[1].together, false);
});

test("no vehicle of the batch shows CAM3 → CAM2", () => {
  for (let lead = 0; lead <= 2.9; lead += 0.5) {
    const events = [
      sighting(1, "CAM1", 0, 3),
      sighting(2, "CAM2", 8, 12),
      sighting(3, "CAM3", 8 - lead, 11),
    ];
    const ids = groupEvents(events, () => topology)[0].camera_ids;
    assert.deepEqual(ids, ["CAM1", "CAM2", "CAM3"], `CAM3 ${lead}s earlier`);
  }
  const onlyTwo = groupEvents([sighting(3, "CAM3", 4, 8), sighting(2, "CAM2", 5, 9)], () => topology)[0];
  assert.deepEqual(onlyTwo.camera_ids, ["CAM2", "CAM3"]);
});

test("route through an intermediate camera still orders the pair", () => {
  const chain = { routes: [{ from: "CAM1", to: "CAM2" }, { from: "CAM2", to: "CAM3" }], overlap: [] };
  const stops = orderStops([sighting(3, "CAM3", 1, 2), sighting(1, "CAM1", 4, 5)], chain);
  assert.deepEqual(cams(stops), ["CAM1", "CAM3"]);
});

test("cameras without a route between them keep time order", () => {
  const partial = { routes: [{ from: "CAM1", to: "CAM2" }], overlap: [] };
  const stops = orderStops([sighting(4, "CAM4", 1, 2), sighting(2, "CAM2", 3, 4), sighting(1, "CAM1", 5, 6)], partial);
  assert.deepEqual(cams(stops), ["CAM4", "CAM1", "CAM2"]);
});

test("without routes the order is by time in", () => {
  const events = [sighting(1, "CAM1", 0, 2), sighting(3, "CAM3", 5, 9), sighting(2, "CAM2", 6, 10)];
  assert.deepEqual(cams(orderStops(events, null)), ["CAM1", "CAM3", "CAM2"]);
  assert.deepEqual(cams(orderStops(events, { routes: [], overlap: [] })), ["CAM1", "CAM3", "CAM2"]);
});

test("events on one camera merge into one stop [min timestamp, max t_end]", () => {
  const stops = orderStops([
    sighting(2, "CAM1", 4, 6),
    sighting(1, "CAM1", 1, 3),
    sighting(3, "CAM2", 8, 9),
  ], topology);
  assert.equal(stops.length, 2);
  assert.equal(stops[0].t_in, Date.parse(at(1)));
  assert.equal(stops[0].t_out, Date.parse(at(6)));
  assert.deepEqual(stops[0].events.map((ev) => ev.event_id), [1, 2]);
});

test("overlap pair more than 3 s apart is not seen together", () => {
  const stops = orderStops([sighting(2, "CAM2", 0, 2), sighting(3, "CAM3", 4, 6)], topology);
  assert.equal(stops[1].together, false);
});

test("grouping reports the plate and colour most cameras agree on", () => {
  const events = [
    sighting(1, "CAM1", 0, 2, { plate_text: "50E56501", color: "gray", vehicle_type: "car" }),
    sighting(2, "CAM2", 6, 10, { plate_text: "50E56501", color: "gray", vehicle_type: "car" }),
    sighting(3, "CAM3", 5, 9, { plate_text: "30E56501", color: "black", vehicle_type: "car" }),
  ];
  const [track] = groupEvents(events, () => topology);
  assert.equal(track.plate_text, "50E56501");
  assert.equal(track.plate_hits, 2);
  assert.equal(track.plate_reads, 3);
  assert.deepEqual(track.plate_others, [{ cam_id: "CAM3", value: "30E56501" }]);
  assert.equal(track.color, "gray");
  assert.deepEqual(track.color_others, [{ cam_id: "CAM3", value: "black" }]);
  assert.equal(describePlate(track), "Biển 50E56501 · khớp 2/3 lần đọc (CAM3 đọc 30E56501)");
  assert.equal(describeColor(track), "Xám (CAM3 ghi Đen)");
  assert.equal(track.start_time, at(0));
  assert.equal(track.end_time, at(10));
  assert.equal(track.duration_seconds, 10);
});

test("a plate tie goes to the highest plate_conf, else the first read", () => {
  const rated = groupEvents([
    sighting(1, "CAM1", 0, 2, { plate_text: "30E56501", plate_conf: 0.4 }),
    sighting(2, "CAM2", 6, 8, { plate_text: "50E56501", plate_conf: 0.9 }),
  ], () => topology)[0];
  assert.equal(rated.plate_text, "50E56501");
  assert.equal(rated.plate_hits, 1);

  const unrated = groupEvents([
    sighting(1, "CAM1", 0, 2, { plate_text: "30E56501" }),
    sighting(2, "CAM2", 6, 8, { plate_text: "50E56501" }),
  ], () => topology)[0];
  assert.equal(unrated.plate_text, "30E56501");
});

test("unread plates are not counted as reads", () => {
  const [track] = groupEvents([
    sighting(1, "CAM1", 0, 2, { plate_text: "50E56501", color: "white" }),
    sighting(2, "CAM2", 6, 8, { plate_text: "", color: "white" }),
  ], () => topology);
  assert.equal(track.plate_reads, 1);
  assert.equal(describePlate(track), "Biển 50E56501 · khớp 1/1 lần đọc");
  assert.equal(describeColor(track), "Trắng");
  assert.equal(describePlate({ plate_text: "" }), "Chưa đọc được biển");
});

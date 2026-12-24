// Group sightings into vehicles and summarise what the cameras read.
import { labelColor } from "./labels.js";
import { orderStops } from "./journeyOrder.js";

export function normalizePlate(value) {
  return String(value || "").replace(/[.\s-]/g, "").toUpperCase();
}

function colorKey(value) {
  return labelColor(value).toLowerCase();
}

function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * The value read most often. A tie goes to the read with the highest
 * confidence when events carry one, otherwise to the first read.
 * `others` lists the cameras whose read differs from the chosen value.
 */
export function summarizeReads(events, { valueOf, keyOf, confOf = () => null }) {
  const reads = events
    .map((event) => ({ event, value: valueOf(event) }))
    .filter((read) => read.value != null && String(read.value).trim() !== "")
    .map((read) => ({ ...read, key: keyOf(read.value), conf: finiteOrNull(confOf(read.event)) }));
  if (!reads.length) return { value: "", hits: 0, reads: 0, others: [] };

  const counts = new Map();
  reads.forEach((read) => counts.set(read.key, (counts.get(read.key) || 0) + 1));
  const top = Math.max(...counts.values());
  const tied = reads.filter((read) => counts.get(read.key) === top);
  const rated = tied.filter((read) => read.conf != null);
  const chosen = rated.length
    ? rated.reduce((best, read) => (read.conf > best.conf ? read : best))
    : tied[0];

  const others = [];
  const seen = new Set();
  reads.forEach((read) => {
    const id = `${read.event.cam_id}|${read.key}`;
    if (read.key === chosen.key || seen.has(id)) return;
    seen.add(id);
    others.push({ cam_id: read.event.cam_id || "", value: read.value });
  });
  return { value: chosen.value, hits: counts.get(chosen.key), reads: reads.length, others };
}

export function groupEvents(events, topologyFor = () => null) {
  const groups = new Map();
  (events || []).forEach((ev) => {
    const key = JSON.stringify([ev.batch_id, ev.global_id || null,
      ev.global_id ? null : ev.vehicle_id ?? ev.event_id]);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        batch_id: ev.batch_id || "",
        global_id: ev.global_id || "",
        vehicle_id: ev.vehicle_id || "",
        events: [],
      });
    }
    groups.get(key).events.push(ev);
  });

  return Array.from(groups.values()).map((g) => {
    const stops = orderStops(g.events, topologyFor(g.batch_id));
    const ordered = stops.flatMap((stop) => stop.events);
    const plate = summarizeReads(ordered, {
      valueOf: (ev) => ev.plate_text,
      keyOf: normalizePlate,
      confOf: (ev) => ev.plate_conf,
    });
    const color = summarizeReads(ordered, {
      valueOf: (ev) => ev.color,
      keyOf: colorKey,
      confOf: (ev) => ev.color_conf,
    });
    const scores = ordered.map((e) => finiteOrNull(e.confidence_score)).filter((s) => s != null);
    const avgScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

    let first = null;
    let last = null;
    ordered.forEach((ev) => {
      const tIn = Date.parse(ev.timestamp || "");
      const tOut = Date.parse(ev.t_end || ev.timestamp || "");
      if (Number.isFinite(tIn) && (!first || tIn < first.ms)) first = { ms: tIn, value: ev.timestamp };
      if (Number.isFinite(tOut) && (!last || tOut > last.ms)) last = { ms: tOut, value: ev.t_end || ev.timestamp };
    });
    const cameraIds = stops.map((stop) => stop.cam_id).filter(Boolean);

    return {
      ...g,
      events: ordered,
      stops: stops.map(({ events: stopEvents, ...stop }) => ({
        ...stop,
        event_ids: stopEvents.map((ev) => ev.event_id),
      })),
      camera_ids: cameraIds,
      camera_count: cameraIds.length,
      plate_text: plate.value,
      plate_hits: plate.hits,
      plate_reads: plate.reads,
      plate_others: plate.others,
      color: color.value,
      color_hits: color.hits,
      color_others: color.others,
      vehicle_type: ordered.find((ev) => ev.vehicle_type)?.vehicle_type || "",
      start_time: first?.value || null,
      end_time: last?.value || null,
      duration_seconds: first && last ? Math.max(0, (last.ms - first.ms) / 1000) : null,
      score: avgScore,
    };
  });
}

// "Biển 50E56501 · khớp 2/3 lần đọc (CAM3 đọc 30E56501)"
export function describePlate(track) {
  if (!track?.plate_text) return "Chưa đọc được biển";
  const others = (track.plate_others || []).map((o) => `${o.cam_id} đọc ${o.value}`).join(", ");
  return `Biển ${track.plate_text} · khớp ${track.plate_hits}/${track.plate_reads} lần đọc${others ? ` (${others})` : ""}`;
}

// "Xám (CAM3 ghi Đen)"
export function describeColor(track) {
  const base = labelColor(track?.color);
  const others = (track?.color_others || []).map((o) => `${o.cam_id} ghi ${labelColor(o.value)}`).join(", ");
  return others ? `${base} (${others})` : base;
}

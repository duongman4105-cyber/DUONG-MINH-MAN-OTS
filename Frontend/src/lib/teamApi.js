import { labelColor } from "./labels.js";

const PAGE_SIZE = 200;

export async function readEventPages(read, filters, token, signal) {
  const events = new Map();
  let offset = 0;
  let total = Infinity;
  while (offset < total) {
    signal?.throwIfAborted();
    const page = await read({ ...filters, limit: PAGE_SIZE, offset }, token, signal);
    if (!page.data.length) break;
    for (const event of page.data) events.set(event.event_id, event);
    total = Math.min(total, page.total);
    offset += page.data.length;
  }
  return Array.from(events.values());
}

export function trackletDetails(events) {
  const details = new Map();
  for (const event of events) {
    if (event.vehicle_id && !details.has(event.vehicle_id)) details.set(event.vehicle_id, event);
  }
  return Object.fromEntries(details);
}

function plate(value) {
  return String(value || "").replace(/[.\s-]/g, "").toUpperCase();
}

function sameColor(value, color) {
  return labelColor(value).toLowerCase() === labelColor(color).toLowerCase()
    || (color === "blue" && value?.toLowerCase() === "xanh");
}

export function filterSightings(events, { has_image, plate_text, color }) {
  const term = plate(plate_text);
  return events.filter((ev) => (!has_image || ev.image_path)
    && (!term || plate(ev.plate_text).includes(term))
    && (!color || sameColor(ev.color, color)));
}

const methods = {
  vector: ["vector", "reid_vector"],
  manual: ["người xác nhận", "manual"],
  mutual: ["chọn nhau", "mutual"],
  plate: ["biển số giống", "plate_match", "plate"],
  single_camera: ["một camera", "single_camera"],
};

export async function filterJourneys(groups, filters, readRuns, signal) {
  const { cameras, min_cameras, vehicle_type, color, match_method, mode, offset, limit, sort } = filters;
  const term = plate(filters.plate_text);
  const accepted = methods[match_method] || [match_method];
  let tracks = groups.filter((tr) =>
    tr.camera_count >= min_cameras && cameras.every((id) => tr.camera_ids.includes(id))
    && (!term || tr.events.some((ev) => plate(ev.plate_text).includes(term)))
    && (!vehicle_type || tr.events.some((ev) => ev.vehicle_type?.toLowerCase() === vehicle_type))
    && (!color || tr.events.some((ev) => sameColor(ev.color, color)))
    && (!match_method || tr.events.some((ev) => accepted.includes(ev.match_method))));
  if (mode) {
    const ids = [...new Set(tracks.map((tr) => tr.batch_id).filter(Boolean))];
    const matching = new Set();
    for (let i = 0; i < ids.length; i += 3) {
      signal?.throwIfAborted();
      await Promise.all(ids.slice(i, i + 3).map(async (id) => {
        const { data } = await readRuns(id, signal);
        if (data.some((run) => run.is_active && run.params?.mode === mode)) matching.add(id);
      }));
    }
    tracks = tracks.filter((tr) => matching.has(tr.batch_id));
  }
  tracks.sort((a, b) => (sort === "cams" ? b.camera_count - a.camera_count : 0)
    || Date.parse(b.start_time) - Date.parse(a.start_time)
    || b.events[0].event_id - a.events[0].event_id);
  return { tracks: tracks.slice(offset, offset + limit), total: tracks.length };
}

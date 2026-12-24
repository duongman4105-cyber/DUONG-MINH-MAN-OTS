// Order the cameras a vehicle passed along the site's route map (SPEC app §7).
// Two cameras that watch the same stretch of road can see a vehicle in either
// order, so recorded time alone is not the direction of travel.

export const SIMULTANEOUS_SECONDS = 3;

function toMs(value) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : null;
}

function compareMs(a, b) {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a - b;
}

export function routeEnds(route) {
  return [route?.from ?? route?.source ?? "", route?.to ?? route?.target ?? ""];
}

export function findRoute(topology, fromCam, toCam) {
  return (topology?.routes || []).find((route) => {
    const [from, to] = routeEnds(route);
    return from === fromCam && to === toCam;
  }) || null;
}

export function isOverlap(topology, camA, camB) {
  return (topology?.overlap || []).some((pair) =>
    Array.isArray(pair) && pair.includes(camA) && pair.includes(camB) && camA !== camB);
}

// "a leads to b" through direct routes or through cameras in between.
function reachability(routes) {
  const next = new Map();
  for (const route of routes) {
    const [from, to] = routeEnds(route);
    if (!from || !to || from === to) continue;
    if (!next.has(from)) next.set(from, new Set());
    next.get(from).add(to);
  }
  const reach = new Map();
  for (const start of next.keys()) {
    const seen = new Set();
    const stack = [...next.get(start)];
    while (stack.length) {
      const cam = stack.pop();
      if (seen.has(cam)) continue;
      seen.add(cam);
      next.get(cam)?.forEach((to) => stack.push(to));
    }
    reach.set(start, seen);
  }
  return (from, to) => Boolean(reach.get(from)?.has(to));
}

// One stop per camera: [t_in, t_out] = [min timestamp, max t_end].
export function groupStops(events) {
  const byCam = new Map();
  for (const event of events || []) {
    const camId = event?.cam_id || "";
    const tIn = toMs(event?.timestamp);
    const tOut = toMs(event?.t_end) ?? tIn;
    if (!byCam.has(camId)) byCam.set(camId, { cam_id: camId, t_in: tIn, t_out: tOut, events: [] });
    const stop = byCam.get(camId);
    stop.events.push(event);
    if (compareMs(tIn, stop.t_in) < 0) stop.t_in = tIn;
    if (tOut != null && (stop.t_out == null || tOut > stop.t_out)) stop.t_out = tOut;
  }
  const stops = Array.from(byCam.values());
  stops.forEach((stop) => stop.events.sort((a, b) =>
    compareMs(toMs(a.timestamp), toMs(b.timestamp)) || (a.event_id ?? 0) - (b.event_id ?? 0)));
  return stops;
}

/**
 * Returns the stops in travel order. Each stop has
 * { cam_id, t_in, t_out (ms), events, together }, where `together` marks a stop
 * seen at the same time as the previous one by an overlapping camera.
 */
export function orderStops(events, topology) {
  const byTime = (a, b) => compareMs(a.t_in, b.t_in) || a.cam_id.localeCompare(b.cam_id);
  const remaining = groupStops(events).sort(byTime);
  const routes = Array.isArray(topology?.routes) ? topology.routes : [];
  let ordered = remaining;

  if (routes.length) {
    const leadsTo = reachability(routes);
    // A must come before B when a route leads A → B but none leads back.
    const mustPrecede = (a, b) => leadsTo(a.cam_id, b.cam_id) && !leadsTo(b.cam_id, a.cam_id);
    ordered = [];
    while (remaining.length) {
      // Earliest stop that no remaining stop has to precede (topological order).
      const index = remaining.findIndex((stop) =>
        !remaining.some((other) => other !== stop && mustPrecede(other, stop)));
      ordered.push(remaining.splice(Math.max(0, index), 1)[0]);
    }
  }

  return ordered.map((stop, index) => {
    const previous = ordered[index - 1];
    const together = Boolean(previous && stop.t_in != null && previous.t_in != null
      && isOverlap(topology, previous.cam_id, stop.cam_id)
      && Math.abs(stop.t_in - previous.t_in) < SIMULTANEOUS_SECONDS * 1000);
    return { ...stop, together };
  });
}

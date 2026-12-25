// Default cross-camera matching settings, the same values the backend uses for a batch without its own.
export const DEFAULT_MATCH_SETTINGS = Object.freeze({
  mode: "hybrid",
  type_mode: "coarse",
  max_gap_s: 30,
  mutual_enabled: true,
  plate_enabled: false,
  same_view_thr_auto: 0.5,
  same_view_thr_candidate: 0.4,
  cross_view_thr_auto: 0.55,
  cross_view_thr_candidate: 0.45,
});

export function matchSettingsErrors(settings) {
  const errors = [];
  const gap = Number(settings.max_gap_s);
  if (!(Number.isInteger(gap) && gap >= 1 && gap <= 600)) errors.push("Khoảng lệch tối đa phải là số nguyên từ 1 đến 600 giây.");
  const thresholds = ["same_view_thr_auto", "same_view_thr_candidate", "cross_view_thr_auto", "cross_view_thr_candidate"];
  if (thresholds.some((key) => settings[key] === "" || !(Number(settings[key]) >= 0 && Number(settings[key]) <= 1))) {
    errors.push("Các ngưỡng ghép phải nằm trong khoảng 0 đến 1.");
  }
  if (
    Number(settings.same_view_thr_candidate) >= Number(settings.same_view_thr_auto)
    || Number(settings.cross_view_thr_candidate) >= Number(settings.cross_view_thr_auto)
  ) errors.push("Ngưỡng ứng viên phải nhỏ hơn ngưỡng tự ghép.");
  return errors;
}

const SETTING_KEYS = Object.keys(DEFAULT_MATCH_SETTINGS);
const NUMBER_KEYS = ["max_gap_s", "same_view_thr_auto", "same_view_thr_candidate", "cross_view_thr_auto", "cross_view_thr_candidate"];

// Form values for a batch: its saved options over the defaults (a batch with none uses the defaults).
export function settingsFromOptions(options) {
  const settings = { ...DEFAULT_MATCH_SETTINGS };
  for (const key of SETTING_KEYS) {
    if (options?.[key] !== undefined && options[key] !== null) settings[key] = options[key];
  }
  return settings;
}

// Body for the backend: only the known keys, numbers as numbers.
export function toMatchOptions(settings) {
  const options = {};
  for (const key of SETTING_KEYS) {
    options[key] = NUMBER_KEYS.includes(key) ? Number(settings[key]) : settings[key];
  }
  return options;
}

export function sameMatchSettings(a, b) {
  return SETTING_KEYS.every((key) => String(a?.[key]) === String(b?.[key]));
}

// The matcher drops a pair whose time gap exceeds max_gap_s before it looks at the route map,
// so a route allowing longer than that is cut short. Same route closure as the matcher:
// up to 4 hops, never straight back, and each middle camera adds the time a vehicle may stay in view.
const ROUTE_MAX_HOPS = 4;
const MIDDLE_CAMERA_DWELL_S = 30;

function formatSeconds(value) {
  return String(Math.round(value * 10) / 10).replace(".", ",");
}

function chainedRoutes(direct) {
  const all = direct.map((route) => ({ ...route, hops: 1, via: [], dwell: 0 }));
  const base = [...all];
  for (let round = 0; round < ROUTE_MAX_HOPS - 1; round += 1) {
    const keys = new Set(all.map((route) => `${route.from}\0${route.to}\0${route.hops}`));
    const added = [];
    for (const first of all) {
      for (const next of base) {
        if (first.to !== next.from || next.to === first.from || first.hops >= ROUTE_MAX_HOPS) continue;
        const ownDwell = next.dwell_s === undefined || next.dwell_s === null || next.dwell_s === "" ? NaN : Number(next.dwell_s);
        const dwell = Number.isFinite(ownDwell) ? ownDwell : MIDDLE_CAMERA_DWELL_S;
        const route = {
          from: first.from,
          to: next.to,
          hops: first.hops + 1,
          max_s: first.max_s + next.max_s + dwell,
          via: [...first.via, first.to],
          dwell: first.dwell + dwell,
        };
        if (!keys.has(`${route.from}\0${route.to}\0${route.hops}`)) added.push(route);
      }
    }
    if (!added.length) break;
    all.push(...added);
  }
  return all;
}

// Warnings for routes that allow longer than the maximum gap. cameraIds limits them to the batch's cameras.
export function routeGapWarnings(routes, maxGap, cameraIds = null) {
  const gap = Number(maxGap);
  if (maxGap === "" || !Number.isFinite(gap) || gap <= 0) return [];
  const inBatch = (id) => !cameraIds || cameraIds.includes(id);
  const direct = (routes || [])
    .filter((route) => route.max_s !== "" && route.max_s !== null && route.max_s !== undefined)
    .map((route) => ({
      from: String(route.from || route.source || "").trim(),
      to: String(route.to || route.target || "").trim(),
      max_s: Number(route.max_s),
      dwell_s: route.dwell_s,
    }))
    .filter((route) => route.from && route.to && route.from !== route.to && Number.isFinite(route.max_s));
  const pairKey = (route) => `${route.from}\0${route.to}`;
  const directPairs = new Set(direct.map(pairKey));
  const longest = new Map();
  for (const route of chainedRoutes(direct)) {
    if (route.from === route.to || !inBatch(route.from) || !inBatch(route.to)) continue;
    // A pair with its own route is judged by that route only.
    if (route.hops > 1 && directPairs.has(pairKey(route))) continue;
    const current = longest.get(pairKey(route));
    if (!current || route.max_s > current.max_s) longest.set(pairKey(route), route);
  }
  const warnings = [];
  for (const route of longest.values()) {
    if (route.max_s <= gap) continue;
    const limit = `khoảng lệch tối đa chỉ ${formatSeconds(gap)} giây: xe đi lâu hơn ${formatSeconds(gap)} giây sẽ không được ghép.`;
    warnings.push(route.hops === 1
      ? `Tuyến ${route.from} → ${route.to} cho tới ${formatSeconds(route.max_s)} giây nhưng ${limit}`
      : `${route.from} → ${route.to} không có tuyến thẳng, đi qua ${route.via.join(", ")} mất tới ${formatSeconds(route.max_s)} giây (tính cả ${formatSeconds(route.dwell)} giây ở camera giữa) nhưng ${limit}`);
  }
  return warnings;
}

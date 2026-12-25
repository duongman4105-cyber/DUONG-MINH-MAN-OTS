import { groupEvents } from "./lib/journeys.js";
import { filterJourneys, filterSightings, readEventPages, trackletDetails } from "./lib/teamApi.js";

// The team's existing API exposes sightings. Enable the new endpoints only on upgraded servers.
export const extendedApi = import.meta.env.VITE_EXTENDED_API === "true";
export const preview = import.meta.env.G310_PREVIEW === "true";
const API_BASE = preview ? "" : (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");
export const TOKEN_KEY = "mtmct_access_token";
export const USER_KEY = "mtmct_user";

export function resolveApiUrl(value) {
  const url = String(value || "");
  if (!url) return "";
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return url;

  const base = API_BASE.replace(/\/+$/, "");
  const path = base && url.startsWith(base) ? url.slice(base.length) : url;
  return `${base}/${path.replace(/^\/+/, "")}`;
}

function formatApiError(status, body, path) {
  const detail = body?.detail;
  const isVideoUpload = path === "/api/v1/jobs/upload";
  const isKaggleTrigger = path === "/api/v1/worker/trigger-kaggle";
  const isBatchMatch = /^\/api\/v1\/batches\/[^/]+\/match$/.test(path);
  const isVideoStreamUrl = /^\/api\/v1\/videos\/[^/]+\/stream-url$/.test(path);
  const detailText = Array.isArray(detail)
    ? detail.map((item) => item.msg || String(item)).join(", ")
    : typeof detail === "string"
      ? detail
      : detail?.message
        ? detail.message
      : body?.message;

  if (status === 400) return `Dữ liệu không hợp lệ${detailText ? `: ${detailText}` : "."}`;
  if (status === 404 && isVideoUpload) return `Không tìm thấy đợt hoặc camera${detailText ? `: ${detailText}` : "."}`;
  if (status === 409 && isVideoUpload) {
    return detailText?.toLowerCase().includes("camera")
      ? `Camera này đã có video trong đợt. Chi tiết: ${detailText}`
      : `Đợt video không thể nhận thêm file${detailText ? `: ${detailText}` : "."}`;
  }
  if (status === 413 && isVideoUpload) return "Tệp video vượt quá giới hạn 2,5 GB của máy chủ.";
  if (status === 429 && isVideoUpload) return `Hàng đợi xử lý đang đầy.${detailText ? ` ${detailText}` : ""}`;
  if (status === 409 && isKaggleTrigger) return `Không thể kích hoạt Kaggle khi máy đang chạy hoặc đang chờ.${detailText ? ` ${detailText}` : ""}`;
  if (status === 503 && isKaggleTrigger) return `Kaggle chưa sẵn sàng trên máy chủ.${detailText ? ` ${detailText}` : ""}`;
  if (status === 422 && isBatchMatch) return `Dữ liệu đầu vào hoặc đặc trưng chưa sẵn sàng để ghép.${detailText ? ` ${detailText}` : ""}`;
  if (status === 404 && isVideoStreamUrl) return `Video gốc đã quá hạn lưu trữ 7 ngày hoặc không còn trên máy chủ.`;
  return detailText || `Lỗi máy chủ (${status})`;
}

function handleAuthResponse(status, path) {
  const cleanPath = path.split("?")[0];
  if (status === 401 && cleanPath !== "/api/v1/auth/login") {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    window.dispatchEvent(new Event("auth:expired"));
  } else if (status === 403) {
    window.dispatchEvent(new Event("api:forbidden"));
  }
}

async function responseError(response, path) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const error = new Error(formatApiError(response.status, body, path));
  error.status = response.status;
  if (body?.detail?.code) error.code = body.detail.code;
  return error;
}

export async function apiFetch(path, { token, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body instanceof FormData) headers.delete("Content-Type");
  const isLogin = path.split("?")[0] === "/api/v1/auth/login";
  const accessToken = token || (!isLogin && localStorage.getItem(TOKEN_KEY));
  if (accessToken && !isLogin) headers.set("Authorization", `Bearer ${accessToken}`);

  const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  handleAuthResponse(response.status, path);
  return response;
}

export async function request(path, options = {}) {
  const response = await apiFetch(path, options);
  if (!response.ok) throw await responseError(response, path);
  return response.status === 204 ? null : response.json();
}

export async function getAuthenticatedBlobUrl(path) {
  const response = await apiFetch(path);
  if (!response.ok) throw await responseError(response, path);
  return URL.createObjectURL(await response.blob());
}

// === Health & Overview ===
export const getHealth = () => request("/health");
export const getOverviewStats = (token) => request("/api/v1/stats/overview", { token });

// === Auth & Users ===
export const loginRequest = (username, password) =>
  request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });

export const getMe = (token) => request("/api/v1/auth/me", { token });

export const changePassword = (oldPassword, newPassword) =>
  request("/api/v1/auth/change-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
  });

export const listUsers = () => request("/api/v1/users");
export const createUser = (payload) =>
  request("/api/v1/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const updateUser = (userId, payload) =>
  request(`/api/v1/users/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const deleteUser = (userId) =>
  request(`/api/v1/users/${encodeURIComponent(userId)}`, { method: "DELETE" });

export function listAuditLogs(limit = 100, { action, offset = 0, signal } = {}) {
  const params = new URLSearchParams({ limit, offset });
  if (action) params.set("action", action);
  return request("/api/v1/audit-logs?" + params, { signal });
}

// === Cameras & Topologies ===
export const listCameras = (token) => request("/api/v1/cameras", { token });
export const createCamera = (payload) =>
  request("/api/v1/cameras", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const deleteCamera = (camId) =>
  request(`/api/v1/cameras/${encodeURIComponent(camId)}`, { method: "DELETE" });

export const listCameraConfigs = (cameraId) =>
  request(`/api/v1/cameras/${encodeURIComponent(cameraId)}/configs`);
export const createCameraConfig = (cameraId, payload) =>
  request(`/api/v1/cameras/${encodeURIComponent(cameraId)}/configs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export const listTopologies = (siteId) =>
  request(`/api/v1/sites/${encodeURIComponent(siteId)}/topologies`);
export const saveTopology = (siteId, payload) =>
  request(`/api/v1/sites/${encodeURIComponent(siteId)}/topologies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

// === Batches, Jobs & Worker ===
export const listBatches = (limit = 50, token, offset = 0) =>
  request(`/api/v1/batches?offset=${offset}&limit=${limit}`, { token });
export async function listAllBatches(token) {
  const batches = new Map();
  let offset = 0;
  while (true) {
    const { data, total } = await listBatches(100, token, offset);
    data.forEach((item) => batches.set(item.batch_id, item));
    offset += data.length;
    if (!data.length || offset >= total) return { data: Array.from(batches.values()) };
  }
}

export const createBatch = (payload) =>
  request("/api/v1/batches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const getBatchDetails = (batchId) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}`);
export const checkDuplicateVideos = (payload) =>
  request("/api/v1/jobs/check-duplicates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const getBatchVideoOverlays = (batchId) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/video-overlays`);
export const deleteBatch = (batchId) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}`, { method: "DELETE" });
export const sealBatch = (batchId) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/seal`, { method: "POST" });
export const getJobDetails = (jobId) =>
  request(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
export const getWorkerStatus = () => request("/api/v1/worker/status");
export const triggerKaggle = () => request("/api/v1/worker/trigger-kaggle", { method: "POST" });

// === Media ===
export const getVideoFirstFrame = (videoId) =>
  getAuthenticatedBlobUrl(`/api/v1/videos/${encodeURIComponent(videoId)}/first-frame`);
export const getVideoStreamUrl = (videoId) =>
  request(`/api/v1/videos/${encodeURIComponent(videoId)}/stream-url`);

// === Matching Review & Search ===
const readRuns = (batchId, signal) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/match-runs`, { signal });
const readCandidates = (batchId, status = "all") =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/candidates?status=${encodeURIComponent(status)}`);

async function withDetails(batchId, response) {
  if (response.tracklets || !response.data.length) return response;
  const events = await readEventPages(readEvents, { batch_id: batchId, sort: "asc" });
  return { ...response, tracklets: trackletDetails(events) };
}

export const listMatchRuns = async (batchId) => withDetails(batchId, await readRuns(batchId));
export async function listCandidates(batchId, status, { reuseDetails = false } = {}) {
  const response = await readCandidates(batchId, status);
  // Saving or undoing a decision changes status only. Re-reading the same
  // sightings would also append a SEARCH_EVENTS record after the decision.
  return reuseDetails ? response : withDetails(batchId, response);
}

// Without options the batch is matched again with its own saved options;
// with options they replace the saved ones once the run succeeds.
export const runBatchMatch = (batchId, options) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/match`, options === undefined
    ? { method: "POST" }
    : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });
export const listMatchDecisions = (batchId) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/decisions`);
// Sighting details per tracklet, for reviewed pairs that are no longer candidates of the active run.
export const listBatchTracklets = async (batchId) =>
  trackletDetails(await readEventPages(readEvents, { batch_id: batchId, sort: "asc" }));
const splitOnServer = (batchId, payload) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/split`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const saveMatchDecision = (batchId, decision) =>
  request(`/api/v1/batches/${encodeURIComponent(batchId)}/decisions`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(decision),
  });
export async function splitJourney(batchId, payload) {
  if (extendedApi) return splitOnServer(batchId, payload);
  const events = await readEventPages(readEvents, { batch_id: batchId, global_id: payload.global_id });
  const target = events.find((ev) => ev.event_id === payload.event_id)?.vehicle_id;
  if (!target || events.length !== payload.event_ids.length || events.some((ev) => !payload.event_ids.includes(ev.event_id))) {
    throw new Error("Hành trình đã thay đổi. Hãy mở lại trước khi tách.");
  }
  const others = [...new Set(events.map((ev) => ev.vehicle_id))].filter((id) => id !== target);
  if (!others.length || others.some((id) => !id)) throw new Error("Thiếu mã xe để tách hành trình.");
  let saved = 0;
  for (const other of others) {
    try {
      await saveMatchDecision(batchId, { tracklet_a: target, tracklet_b: other, decision: "different" });
      saved += 1;
    } catch (err) {
      throw new Error("Đã lưu " + saved + "/" + others.length + " cặp. Kiểm tra trước khi ghép lại. " + err.message);
    }
  }
}

export const deleteMatchDecision = (batchId, trackletA, trackletB) => {
  const params = new URLSearchParams({ tracklet_a: trackletA, tracklet_b: trackletB });
  return request(`/api/v1/batches/${encodeURIComponent(batchId)}/decisions?${params.toString()}`, {
    method: "DELETE",
  });
};
export const decideCandidateById = (candidateId, decision) =>
  request(`/api/v1/candidates/${encodeURIComponent(candidateId)}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision }),
  });

const readEvents = (paramsObj = {}, token, signal) => {
  const params = new URLSearchParams();
  Object.entries(paramsObj).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== "") params.set(k, String(v).trim());
  });
  return request(`/api/v1/events/search?${params.toString()}`, { token, signal });
};

export async function searchEventsApi(params = {}, token, signal) {
  if (extendedApi || !(params.has_image || params.plate_text || params.color)) return readEvents(params, token, signal);
  const { has_image, plate_text, color, limit = 50, offset = 0, ...filters } = params;
  const events = await readEventPages(readEvents, filters, token, signal);
  const matches = filterSightings(events, { has_image, plate_text, color });
  return { data: matches.slice(offset, offset + limit), total: matches.length, limit, offset };
}

export async function listReports(token) {
  const { data } = await request("/api/v1/reports", { token });
  return data.map((r) => ({
    ...r,
    car: `${r.plate_text || "Chưa đọc biển"} · ${r.camera_id}`,
    what: `Lần xuất hiện ở ${r.camera_id} không phải xe này`,
    when: r.created_at,
  }));
}

export const submitReport = (event_id, token) => request("/api/v1/reports", {
  method: "POST",
  token,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ event_id }),
});

export const reviewReport = (id, status, token) => request(`/api/v1/reports/${id}`, {
  method: "PATCH",
  token,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ status }),
});

export async function getJourney(event, token) {
  const eventId = event.event_id;
  if (!extendedApi) {
    if (!event.global_id && !event.vehicle_id) return (await groupWithRoutes([event], token))[0];
    const events = await readEventPages(readEvents, {
      batch_id: event.batch_id, global_id: event.global_id, sort: "asc",
    }, token);
    return (await groupWithRoutes(events, token)).find((tr) => tr.events.some((ev) => ev.event_id === eventId));
  }
  const { data } = await request(`/api/v1/events/${eventId}/journey`, { token });
  return (await groupWithRoutes(data, token))[0];
}

export async function searchJourneys({ cameras, ...filters }, signal) {
  if (!extendedApi) {
    const { batch_id, global_id, start_time, end_time } = filters;
    const events = await readEventPages(readEvents, { batch_id, global_id, start_time, end_time }, undefined, signal);
    return filterJourneys(await groupWithRoutes(events), { ...filters, cameras }, readRuns, signal);
  }
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    if (value !== "") params.set(name, value);
  }
  cameras.forEach((id) => params.append("cameras", id));
  const { data, total } = await request(`/api/v1/journeys?${params}`, { signal });
  const tracks = await groupWithRoutes(data);
  tracks.sort((a, b) =>
    (filters.sort === "cams" ? b.camera_count - a.camera_count : 0)
    || Date.parse(b.start_time) - Date.parse(a.start_time));
  return { tracks, total };
}

export async function getJourneyOverview(filters, token) {
  if (!extendedApi) {
    const events = await readEventPages(readEvents, { ...filters, sort: "desc" }, token);
    const groups = await groupWithRoutes(events, token);
    const multi = groups.filter((tr) => tr.camera_count >= 2);
    return {
      counts: { journeys: groups.length, sightings: events.length, multi: multi.length,
        plated: groups.filter((tr) => tr.plate_text).length },
      tracks: multi.sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time)).slice(0, 6),
    };
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  const { data, ...counts } = await request("/api/v1/journeys/overview?" + params, { token });
  const tracks = (await groupWithRoutes(data, token)).sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time));
  return { tracks, counts };
}

// Route maps per batch, kept for the session. A batch keeps the topology
// version it was created with, and saving a route map makes a new version.
const batchTopologyCache = new Map();
const siteTopologyCache = new Map();
let batchListCache = null;

function cached(map, key, load) {
  if (!map.has(key)) {
    map.set(key, load().catch((err) => {
      map.delete(key);
      throw err;
    }));
  }
  return map.get(key);
}

// Overlay JSON is large and does not change once a batch is processed: one request per batch per session.
const batchOverlayCache = new Map();
export const getBatchVideoOverlaysCached = (batchId) =>
  cached(batchOverlayCache, batchId, () => getBatchVideoOverlays(batchId));

async function batchMeta(batchId, token) {
  if (!batchListCache) {
    batchListCache = listAllBatches(token).catch((err) => {
      batchListCache = null;
      throw err;
    });
  }
  const { data } = await batchListCache;
  return data.find((item) => item.batch_id === batchId)
    || request(`/api/v1/batches/${encodeURIComponent(batchId)}`, { token });
}

export function getBatchTopology(batchId, token) {
  if (!batchId) return Promise.resolve(null);
  return cached(batchTopologyCache, batchId, async () => {
    const batch = await batchMeta(batchId, token);
    if (!batch?.site_id || !batch.topology_version_id) return null;
    const { data } = await cached(siteTopologyCache, batch.site_id, () =>
      request(`/api/v1/sites/${encodeURIComponent(batch.site_id)}/topologies`, { token }));
    return data.find((item) => item.id === batch.topology_version_id) || null;
  });
}

// Without a route map the cameras stay in time order.
async function groupWithRoutes(events, token) {
  const batchIds = [...new Set(events.map((ev) => ev.batch_id).filter(Boolean))];
  const topologies = new Map(await Promise.all(batchIds.map(async (id) => [
    id, await getBatchTopology(id, token).catch(() => null),
  ])));
  return groupEvents(events, (batchId) => topologies.get(batchId) || null);
}

export function uploadVideo(path, formData, onProgress = () => {}, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const abort = () => {
      if (xhr.readyState !== XMLHttpRequest.DONE) xhr.abort();
    };
    if (signal?.aborted) {
      fail(new DOMException("Đã hủy tải video.", "AbortError"));
      return;
    }
    xhr.open("POST", `${API_BASE}${path}`);
    const accessToken = localStorage.getItem(TOKEN_KEY);
    if (accessToken) xhr.setRequestHeader("Authorization", `Bearer ${accessToken}`);
    signal?.addEventListener("abort", abort, { once: true });
    xhr.upload.onprogress = (ev) => {
      const pct = ev.lengthComputable && ev.total > 0 ? Math.min(100, Math.round((ev.loaded / ev.total) * 100)) : 0;
      onProgress(pct, ev.loaded / (1024 * 1024), ev.total / (1024 * 1024));
    };
    xhr.onerror = () => fail(new Error("Không thể kết nối máy chủ khi tải video."));
    xhr.onabort = () => fail(new DOMException("Đã hủy tải video.", "AbortError"));
    xhr.onload = () => {
      handleAuthResponse(xhr.status, path);
      if (xhr.status < 200 || xhr.status >= 300) {
        let body = null;
        try { body = JSON.parse(xhr.responseText); } catch {}
        const err = new Error(formatApiError(xhr.status, body, path));
        err.status = xhr.status;
        if (body?.detail?.code) err.code = body.detail.code;
        fail(err);
        return;
      }
      try {
        const res = xhr.status === 204 ? null : JSON.parse(xhr.responseText);
        if (!settled) {
          settled = true;
          cleanup();
          resolve(res);
        }
      } catch {
        fail(new Error("Máy chủ trả về phản hồi không hợp lệ sau khi tải video."));
      }
    };
    try { xhr.send(formData); } catch (e) { fail(e); }
  });
}

export { API_BASE };

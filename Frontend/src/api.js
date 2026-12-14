const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(
  /\/$/,
  "",
);
export const TOKEN_KEY = "mtmct_access_token";
export const USER_KEY = "mtmct_user";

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
      : body?.message;

  if (status === 400) {
    return `Dữ liệu không hợp lệ${detailText ? `: ${detailText}` : "."}`;
  }
  if (status === 404 && isVideoUpload) {
    return `Không tìm thấy batch_id hoặc camera_id${detailText ? `: ${detailText}` : "."}`;
  }
  if (status === 409 && isVideoUpload) {
    const cameraConflict = detailText?.toLowerCase().includes("camera");
    return cameraConflict
      ? `Camera này đã được upload trong Batch hiện tại. Vui lòng chọn camera khác. Chi tiết: ${detailText}`
      : `Batch đang xung đột hoặc không thể nhận thêm video${detailText ? `: ${detailText}` : "."}`;
  }
  if (status === 413 && isVideoUpload) {
    return "Tệp video vượt quá giới hạn tối đa 2.5 GB của máy chủ.";
  }
  if (status === 429 && isVideoUpload) {
    return `Hàng đợi xử lý đang đầy. Vui lòng chờ AI Worker xử lý bớt rồi thử lại.${detailText ? ` ${detailText}` : ""}`;
  }
  if (status === 409 && isKaggleTrigger) {
    return `Không thể kích hoạt Kaggle khi Worker đang online hoặc đang trong cooldown.${detailText ? ` ${detailText}` : ""}`;
  }
  if (status === 429 && isKaggleTrigger) {
    return `Yêu cầu kích hoạt Kaggle bị giới hạn. Vui lòng chờ rồi thử lại.${detailText ? ` ${detailText}` : ""}`;
  }
  if (status === 503 && isKaggleTrigger) {
    return `Kaggle hiện chưa sẵn sàng hoặc thiếu cấu hình trên máy chủ.${detailText ? ` ${detailText}` : ""}`;
  }
  if (status === 422 && isBatchMatch) {
    return `Không thể chạy ghép: dữ liệu đầu vào hoặc vector đặc trưng chưa sẵn sàng.${detailText ? ` ${detailText}` : ""}`;
  }
  if (status === 404 && isVideoStreamUrl) {
    return `Video gốc đã quá hạn lưu trữ 7 ngày hoặc không còn trên máy chủ.${detailText ? ` ${detailText}` : ""}`;
  }
  return detailText || `Lỗi máy chủ (${status})`;
}

function handleAuthResponse(status, path) {
  const isLoginRequest = path.split("?")[0] === "/api/v1/auth/login";
  if (status === 401 && !isLoginRequest) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    window.dispatchEvent(new Event("auth:expired"));
  } else if (status === 403) {
    window.dispatchEvent(new Event("api:forbidden"));
  }
}

async function responseError(response, path) {
  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const error = new Error(formatApiError(response.status, body, path));
  error.status = response.status;
  return error;
}

export async function apiFetch(path, { token, ...options } = {}) {
  if (!API_BASE) {
    throw new Error("Chưa cấu hình VITE_API_URL cho Frontend.");
  }
  const headers = new Headers(options.headers || {});
  if (options.body instanceof FormData) headers.delete("Content-Type");
  const isLoginRequest = path.split("?")[0] === "/api/v1/auth/login";
  const accessToken = token || (!isLoginRequest && localStorage.getItem(TOKEN_KEY));
  if (accessToken && !isLoginRequest) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  handleAuthResponse(response.status, path);
  return response;
}

export async function request(path, options = {}) {
  const response = await apiFetch(path, options);
  if (!response.ok) {
    throw await responseError(response, path);
  }

  return response.status === 204 ? null : response.json();
}

export function sealBatch(batchId, options = {}) {
  return request(`/api/v1/batches/${encodeURIComponent(batchId)}/seal`, {
    ...options,
    method: "POST",
  });
}

export function listCameraConfigs(cameraId) {
  return request(`/api/v1/cameras/${encodeURIComponent(cameraId)}/configs`);
}

export function createCameraConfig(cameraId, payload) {
  return request(`/api/v1/cameras/${encodeURIComponent(cameraId)}/configs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function activateCameraConfig(cameraId, config) {
  return createCameraConfig(cameraId, {
    view: config.view,
    frame_width: config.frame_width,
    frame_height: config.frame_height,
    roi: config.roi,
  });
}

export function listTopologies(siteId) {
  return request(`/api/v1/sites/${encodeURIComponent(siteId)}/topologies`);
}

export function saveTopology(siteId, payload) {
  return request(`/api/v1/sites/${encodeURIComponent(siteId)}/topologies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function getVideoFirstFrame(videoId) {
  const path = `/api/v1/videos/${encodeURIComponent(videoId)}/first-frame`;
  return getAuthenticatedBlobUrl(path);
}

export async function getAuthenticatedBlobUrl(path) {
  const response = await apiFetch(path);
  if (!response.ok) throw await responseError(response, path);
  return URL.createObjectURL(await response.blob());
}

export async function getBatchDetails(batchId) {
  return request(`/api/v1/batches/${encodeURIComponent(batchId)}`);
}

export async function listMatchRuns(batchId) {
  return request(`/api/v1/batches/${encodeURIComponent(batchId)}/match-runs`);
}

export function getWorkerStatus() {
  return request("/api/v1/worker/status");
}

export function triggerKaggle() {
  return request("/api/v1/worker/trigger-kaggle", { method: "POST" });
}

export function runBatchMatch(batchId, mode) {
  return request(`/api/v1/batches/${encodeURIComponent(batchId)}/match`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
}

async function getAllTrajectoryEvents(filters = {}) {
  const limit = 200;
  const events = [];
  let offset = 0;
  let total = Infinity;

  while (offset < total) {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    ["batch_id", "plate_text", "global_id", "vehicle_type"].forEach((key) => {
      if (filters[key]) params.set(key, filters[key]);
    });
    const result = await request(`/api/v1/events/search?${params.toString()}`);
    const page = result.data || [];
    events.push(...page);
    total = Number(result.total || 0);
    if (!page.length) break;
    offset += page.length;
  }
  return events;
}

function buildVehicleTracks(events, activeRun) {
  const assignmentsByTracklet = new Map(
    (activeRun?.assignments || []).map((assignment) => [assignment.tracklet_id, assignment]),
  );
  const groups = new Map();
  events
    .slice()
    .sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp))
    .forEach((event) => {
      const identity = event.global_id || event.vehicle_id || `event-${event.event_id}`;
      const key = `${event.batch_id || ""}:${identity}`;
      const assignment = assignmentsByTracklet.get(event.vehicle_id);
      const enrichedEvent = {
        ...event,
        match_score: assignment?.min_score ?? null,
        assignment_method: assignment?.method || event.match_method || null,
      };
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          global_id: event.global_id || null,
          vehicle_id: event.vehicle_id || null,
          batch_id: event.batch_id || null,
          plate_text: event.plate_text || assignment?.plate_text || null,
          vehicle_type: event.vehicle_type || assignment?.vehicle_type || null,
          events: [],
        });
      }
      const track = groups.get(key);
      track.events.push(enrichedEvent);
      if (!track.plate_text && (event.plate_text || assignment?.plate_text)) {
        track.plate_text = event.plate_text || assignment.plate_text;
      }
      if (!track.vehicle_type && (event.vehicle_type || assignment?.vehicle_type)) {
        track.vehicle_type = event.vehicle_type || assignment?.vehicle_type;
      }
    });

  return Array.from(groups.values()).map((track) => {
    const cameraIds = Array.from(new Set(track.events.map((event) => event.cam_id).filter(Boolean)));
    const trackletScores = new Map();
    track.events.forEach((event) => {
      if (
        event.vehicle_id
        && event.match_score !== null
        && event.match_score !== undefined
        && Number.isFinite(Number(event.match_score))
      ) {
        trackletScores.set(event.vehicle_id, Number(event.match_score));
      }
    });
    const scores = Array.from(trackletScores.values());
    const startTime = track.events[0]?.timestamp;
    const lastEvent = track.events[track.events.length - 1];
    const endTime = lastEvent?.t_end || lastEvent?.timestamp;
    const durationSeconds = startTime && endTime
      ? Math.max(0, (Date.parse(endTime) - Date.parse(startTime)) / 1000)
      : null;
    return {
      ...track,
      camera_ids: cameraIds,
      camera_count: cameraIds.length,
      start_time: startTime || null,
      end_time: endTime || null,
      duration_seconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
      average_score: scores.length
        ? scores.reduce((sum, score) => sum + score, 0) / scores.length
        : null,
      match_method: track.events.find((event) => event.assignment_method)?.assignment_method || null,
    };
  });
}

export async function listVehicleTracks(filters = {}) {
  const { mode, ...eventFilters } = filters;
  const events = await getAllTrajectoryEvents(eventFilters);
  let activeRun = null;
  if (eventFilters.batch_id) {
    const runResult = await listMatchRuns(eventFilters.batch_id);
    activeRun = (runResult.data || []).find((run) => run.is_active) || null;
  }
  const activeMode = activeRun?.params?.mode || null;
  const modeMatches = !mode || activeMode === mode;
  return {
    tracks: modeMatches ? buildVehicleTracks(events, activeRun) : [],
    activeRun,
    activeMode,
  };
}

export async function getVehicleTrajectory(filters, trackKey) {
  const result = await listVehicleTracks(filters);
  return {
    ...result,
    track: result.tracks.find((track) => track.key === trackKey) || null,
  };
}

export function uploadVideo(path, formData, onProgress = () => {}, { signal, onAbort } = {}) {
  if (!API_BASE) {
    return Promise.reject(new Error("Chưa cấu hình VITE_API_URL cho Frontend."));
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener("abort", abort);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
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
    onAbort?.(abort);
    xhr.upload.onprogress = (event) => {
      const loadedMB = event.loaded / (1024 * 1024);
      const totalMB = event.total / (1024 * 1024);
      const percent = event.lengthComputable && event.total > 0
        ? Math.min(100, Math.round((event.loaded / event.total) * 100))
        : 0;
      onProgress(percent, loadedMB, totalMB);
    };
    xhr.onerror = () => fail(new Error("Không thể kết nối máy chủ khi tải video."));
    xhr.onabort = () => fail(new DOMException("Đã hủy tải video.", "AbortError"));
    xhr.onload = async () => {
      handleAuthResponse(xhr.status, path);
      if (xhr.status < 200 || xhr.status >= 300) {
        let body;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          body = null;
        }
        const error = new Error(formatApiError(xhr.status, body, path));
        error.status = xhr.status;
        fail(error);
        return;
      }

      try {
        const result = xhr.status === 204 ? null : JSON.parse(xhr.responseText);
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      } catch {
        fail(new Error("Máy chủ trả về phản hồi không hợp lệ sau khi tải video."));
      }
    };
    try {
      xhr.send(formData);
    } catch (error) {
      fail(error);
    }
  });
}

export { API_BASE };

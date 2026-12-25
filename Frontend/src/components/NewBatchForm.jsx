import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, CalendarDays, Eye, Plus, RefreshCw, RotateCcw, Trash2, Upload, X } from "lucide-react";
import {
  checkDuplicateVideos,
  createBatch,
  createCamera,
  createCameraConfig,
  listCameraConfigs,
  listTopologies,
  saveTopology,
  sealBatch,
  uploadVideo,
} from "../api.js";
import { MAX_FILE_BYTES } from "./ResumeBatch.jsx";
import RoiEditor from "./RoiEditor.jsx";
import {
  combineDateAndTimeToIsoVn,
  formatDateOnly,
  getVietnamDateAndTime,
  isValidHmsTime,
  parseDateInputVn,
} from "../lib/format.js";
import { FALLBACK_SITE, knownSites } from "../lib/sites.js";
import { DEFAULT_MATCH_SETTINGS, matchSettingsErrors, routeGapWarnings, toMatchOptions } from "../lib/matchSettings.js";
import MatchSettingsFields from "./MatchSettingsFields.jsx";
import { pointsMatch, roiPointCount, scaleConfigPoints } from "../lib/roi.js";
import { captureVideoFrame, readVideoSize } from "../lib/videoFrame.js";
import { formatTimeTyping, normalizeTime, startFromFileName, stepTime } from "../lib/timeInput.js";

const DEFAULT_ROUTE = { min_s: -3, max_s: 20 };

function formatDateTyping(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

export function formatFileSize(bytes) {
  const mb = Number(bytes || 0) / (1024 * 1024);
  if (mb > 0 && mb < 0.1) return "< 0,1 MB";
  if (mb >= 1024) return `${(mb / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} GB`;
  return `${mb.toLocaleString("vi-VN", { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

function pairKey(a, b) {
  return [String(a || ""), String(b || "")].sort().join("\0");
}

// Order-independent fingerprint of a route map, to tell whether it differs from the saved one.
function topologySignature(routes, overlap) {
  const routeKeys = routes.map((route) => `${route.from}>${route.to}:${Number(route.min_s)}:${Number(route.max_s)}`).sort();
  const overlapKeys = overlap.map(([a, b]) => pairKey(a, b)).sort();
  return JSON.stringify([routeKeys, [...new Set(overlapKeys)]]);
}

function routeIsInvalid(route) {
  return !route.from || !route.to || route.from === route.to
    || !Number.isFinite(Number(route.min_s)) || !Number.isFinite(Number(route.max_s))
    || Number(route.min_s) > Number(route.max_s);
}

function DateInput({ date, dateText, disabled, onDateChange, onTextChange, className = "" }) {
  const pickerRef = useRef(null);
  return (
    <div className={`vn-date-input ${className}`}>
      <input
        aria-label="Ngày quay (ngày/tháng/năm)"
        className="in vn-date-text"
        disabled={disabled}
        inputMode="numeric"
        maxLength={10}
        onChange={(event) => onTextChange(formatDateTyping(event.target.value))}
        placeholder="DD/MM/YYYY"
        title="Nhập ngày theo định dạng ngày/tháng/năm"
        type="text"
        value={dateText}
      />
      <button
        aria-label="Chọn ngày"
        className="icon-button date-picker-button"
        disabled={disabled}
        onClick={() => {
          const picker = pickerRef.current;
          if (picker?.showPicker) picker.showPicker();
          else picker?.click();
        }}
        type="button"
      >
        <CalendarDays size={15} />
      </button>
      <input
        aria-hidden="true"
        className="vn-date-native"
        disabled={disabled}
        onChange={(event) => onDateChange(event.target.value)}
        ref={pickerRef}
        tabIndex={-1}
        type="date"
        value={date}
      />
    </div>
  );
}

// One-page form for a new batch: videos and cameras, area, route map, matching settings, then upload.
export default function NewBatchForm({
  batches,
  cameras,
  onAskConfirm,
  onNotify,
  onRefreshGlobal,
  onOpenVideo,
  onBack,
  onCreated,
}) {
  const [batchName, setBatchName] = useState("");
  const sites = useMemo(() => knownSites(batches, cameras), [batches, cameras]);
  const siteTouched = useRef(false);
  const [siteId, setSiteId] = useState(() => sites[0] || FALLBACK_SITE);
  const [siteInput, setSiteInput] = useState(() => sites[0] || FALLBACK_SITE);
  const [routes, setRoutes] = useState([]);
  const [overlap, setOverlap] = useState([]);
  const [routesDirty, setRoutesDirty] = useState(false);
  const routesDirtyRef = useRef(false);
  routesDirtyRef.current = routesDirty;
  // Fingerprint of the active route map of the chosen area; null when the area has none yet.
  const [savedTopology, setSavedTopology] = useState({ site: "", signature: null, loaded: false });
  const [settings, setSettings] = useState(() => ({ ...DEFAULT_MATCH_SETTINGS }));
  const [rows, setRows] = useState([]);
  const [createdBatchId, setCreatedBatchId] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewRowId, setPreviewRowId] = useState(null);
  const [roiTarget, setRoiTarget] = useState(null);
  const [roiSaving, setRoiSaving] = useState(false);
  const [configs, setConfigs] = useState({});
  const abortRef = useRef(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const askRef = useRef(onAskConfirm);
  askRef.current = onAskConfirm;

  useEffect(() => {
    // Follow the most recently used area until the admin picks one.
    if (!siteTouched.current && sites[0]) {
      setSiteId(sites[0]);
      setSiteInput(sites[0]);
    }
  }, [sites]);

  useEffect(() => () => {
    abortRef.current?.abort();
    rowsRef.current.forEach((row) => {
      if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
    });
  }, []);

  useEffect(() => {
    if (!cameras.length) return undefined;
    let active = true;
    Promise.all(cameras.map(async (camera) => {
      try {
        const response = await listCameraConfigs(camera.cam_id);
        const list = response.data || [];
        return [camera.cam_id, list.find((config) => config.is_active) || list[0] || null];
      } catch {
        return [camera.cam_id, null];
      }
    })).then((entries) => {
      if (active) setConfigs((current) => ({ ...Object.fromEntries(entries), ...current }));
    });
    return () => { active = false; };
  }, [cameras]);

  // Choosing an area fills in its route map; edits already made are only replaced after asking.
  useEffect(() => {
    const cleanSite = siteId.trim();
    if (!cleanSite) {
      setSavedTopology({ site: "", signature: null, loaded: true });
      return undefined;
    }
    let active = true;
    setSavedTopology((current) => ({ ...current, loaded: false }));
    listTopologies(cleanSite)
      .then((response) => {
        if (!active) return;
        const list = response.data || [];
        const selected = list.find((item) => item.is_active) || list[0];
        if (!selected) {
          setSavedTopology({ site: cleanSite, signature: null, loaded: true });
          return;
        }
        const nextRoutes = (selected.routes || []).map((route) => ({
          from: route.from || route.source || "",
          to: route.to || route.target || "",
          min_s: route.min_s ?? DEFAULT_ROUTE.min_s,
          max_s: route.max_s ?? DEFAULT_ROUTE.max_s,
        }));
        const nextOverlap = (selected.overlap || []).map((pair) => [...pair].sort());
        const signature = topologySignature(nextRoutes, nextOverlap);
        const apply = () => {
          setRoutes(nextRoutes);
          setOverlap(nextOverlap);
          setRoutesDirty(false);
          setSavedTopology({ site: cleanSite, signature, loaded: true });
        };
        if (routesDirtyRef.current && askRef.current) {
          askRef.current({
            title: `Dùng đường đi của khu vực ${cleanSite}?`,
            body: "Đường đi bạn vừa sửa sẽ được thay bằng đường đi đã lưu của khu vực này.",
            ok: "Dùng đường đi đã lưu",
            onOk: apply,
            onCancel: () => setSavedTopology({ site: cleanSite, signature, loaded: true }),
          });
        } else {
          apply();
        }
      })
      .catch(() => {
        if (active) setSavedTopology({ site: cleanSite, signature: null, loaded: true });
      });
    return () => { active = false; };
  }, [siteId]);

  function commitSite(value) {
    const clean = String(value || "").trim();
    siteTouched.current = true;
    if (clean !== siteId) setSiteId(clean);
  }

  const batchCameraIds = useMemo(
    () => [...new Set(rows.map((row) => row.cameraId.trim()).filter(Boolean))],
    [rows],
  );

  function rowView(row) {
    return row.view ?? configs[row.cameraId.trim()]?.view ?? "unknown";
  }

  function updateRow(rowId, patch) {
    setRows((previous) => previous.map((row) => (row.id === rowId ? { ...row, ...patch } : row)));
  }

  function editRoutes(updater) {
    setRoutes(updater);
    setRoutesDirty(true);
  }

  function addRoute() {
    const [from = "", to = ""] = batchCameraIds;
    editRoutes((current) => [...current, { from, to, ...DEFAULT_ROUTE }]);
  }

  function toggleOverlap(a, b) {
    const key = pairKey(a, b);
    setOverlap((current) => (current.some(([x, y]) => pairKey(x, y) === key)
      ? current.filter(([x, y]) => pairKey(x, y) !== key)
      : [...current, [a, b].sort()]));
    setRoutesDirty(true);
  }

  function addFiles(event) {
    const picked = Array.from(event.target.files || []);
    event.target.value = "";
    if (!picked.length) return;
    const validFiles = picked.filter((file) => file.name.toLowerCase().endsWith(".mp4") && file.size <= MAX_FILE_BYTES);
    const badFormat = picked.filter((file) => !file.name.toLowerCase().endsWith(".mp4")).length;
    const tooLarge = picked.filter((file) => file.size > MAX_FILE_BYTES).length;
    if (badFormat) onNotify(`Bỏ qua ${badFormat} tệp không phải định dạng .mp4.`, true);
    if (tooLarge) onNotify(`Bỏ qua ${tooLarge} tệp vượt quá giới hạn 2,5 GB.`, true);
    if (!validFiles.length) return;

    const { date: today } = getVietnamDateAndTime();
    const usedCameras = new Set(rows.map((row) => row.cameraId).filter(Boolean));
    const availableCameras = cameras.map((camera) => camera.cam_id).filter((id) => !usedCameras.has(id));
    // Date and time come from the file name when it has them (estimated); otherwise today's date and an empty time.
    const additions = validFiles.map((file, index) => {
      const fromName = startFromFileName(file.name);
      return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${index}`,
        file,
        previewUrl: URL.createObjectURL(file),
        cameraId: availableCameras[index] || "",
        view: null,
        frameSize: null,
        startDate: fromName?.date || today,
        startDateText: formatDateOnly(fromName?.date || today),
        startTime: fromName?.time || "",
        source: fromName ? "estimated" : "clock_on_frame",
        progress: 0,
        status: "ready",
        error: "",
        uploadedVideoId: "",
        duplicateCheckStatus: "checking",
        duplicateSameBatch: false,
        duplicateOtherBatches: [],
        duplicateCheckError: "",
      };
    });
    setRows((previous) => [...previous, ...additions]);
    additions.forEach((row) => {
      readVideoSize(row.previewUrl)
        .then((size) => updateRow(row.id, { frameSize: size }))
        .catch(() => {});
    });
    checkDuplicateVideos({
      batch_id: createdBatchId || undefined,
      files: additions.map(({ file }) => ({ filename: file.name, size_bytes: file.size })),
    }).then((result) => {
      const checked = result.files || [];
      setRows((previous) => previous.map((row) => {
        const index = additions.findIndex((addition) => addition.id === row.id);
        if (index < 0) return row;
        const duplicate = checked[index];
        return {
          ...row,
          duplicateCheckStatus: "done",
          duplicateSameBatch: Boolean(duplicate?.same_batch?.length),
          duplicateOtherBatches: duplicate?.other_batches || [],
        };
      }));
    }).catch((error) => {
      setRows((previous) => previous.map((row) => (additions.some((addition) => addition.id === row.id)
        ? { ...row, duplicateCheckStatus: "error", duplicateCheckError: error.message }
        : row)));
    });
  }

  function removeRow(rowId) {
    if (busy || createdBatchId) return;
    setRows((previous) => {
      const row = previous.find((item) => item.id === rowId);
      if (!row || row.status === "done") return previous;
      if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
      return previous.filter((item) => item.id !== rowId);
    });
    if (previewRowId === rowId) setPreviewRowId(null);
    if (roiTarget?.rowId === rowId) setRoiTarget(null);
  }

  function leave(batchId = "") {
    rows.forEach((row) => {
      if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
    });
    setRows([]);
    onBack(batchId);
  }

  function requestBack() {
    if (busy) return;
    if (createdBatchId) {
      leave(createdBatchId);
      return;
    }
    if (!rows.length) {
      leave();
      return;
    }
    onAskConfirm({
      title: "Bỏ đợt đang tạo?",
      body: `${rows.length} video đã chọn và các thông số vừa nhập sẽ không được giữ lại.`,
      ok: "Bỏ và quay lại",
      danger: true,
      onOk: () => leave(),
    });
  }

  async function openRoi(row) {
    const cameraId = row.cameraId.trim();
    if (!cameraId) {
      onNotify("Nhập mã camera trước khi vẽ vùng theo dõi.", true);
      return;
    }
    let config = configs[cameraId] || null;
    if (cameras.some((camera) => camera.cam_id === cameraId)) {
      try {
        const response = await listCameraConfigs(cameraId);
        const list = response.data || [];
        config = list.find((item) => item.is_active) || list[0] || null;
        setConfigs((current) => ({ ...current, [cameraId]: config }));
      } catch {
        // Keep the setup already loaded for this camera.
      }
    }
    setRoiTarget({ rowId: row.id, cameraId, fileName: row.file.name, previewUrl: row.previewUrl, config, view: rowView(row) });
  }

  async function ensureCamera(cameraId) {
    if (cameras.some((camera) => camera.cam_id === cameraId)) return;
    try {
      await createCamera({ cam_id: cameraId, cam_name: cameraId, location: "Tạo khi tạo đợt video" });
    } catch (error) {
      if (error.status !== 409) throw error;
    }
  }

  async function refreshConfig(cameraId) {
    const response = await listCameraConfigs(cameraId);
    const list = response.data || [];
    const active = list.find((item) => item.is_active) || list[0] || null;
    setConfigs((current) => ({ ...current, [cameraId]: active }));
    return active;
  }

  async function saveRoi(values) {
    const target = roiTarget;
    if (!target) return;
    const { cameraId, config, rowId } = target;
    const savedPoints = scaleConfigPoints(config, { width: values.frame_width, height: values.frame_height });
    if (config && (config.view || "unknown") === values.view && pointsMatch(savedPoints, values.roi || [])) {
      setRoiTarget(null);
      updateRow(rowId, { view: null });
      return;
    }
    setRoiSaving(true);
    try {
      await ensureCamera(cameraId);
      await createCameraConfig(cameraId, values);
      await refreshConfig(cameraId);
      setRows((previous) => previous.map((row) => (row.cameraId.trim() === cameraId ? { ...row, view: null } : row)));
      setRoiTarget(null);
      onNotify(`Đã lưu vùng theo dõi và hướng nhìn cho ${cameraId}.`);
    } catch (error) {
      onNotify(error.message, true);
    } finally {
      setRoiSaving(false);
    }
  }

  // A view picked in the table becomes a new camera setup version that keeps the current region.
  async function saveChangedViews() {
    for (const cameraId of batchCameraIds) {
      const row = rows.find((item) => item.cameraId.trim() === cameraId && item.view != null);
      if (!row) continue;
      const config = configs[cameraId] || null;
      if ((config?.view || "unknown") === row.view) continue;
      const width = Number(config?.frame_width) || row.frameSize?.width;
      const height = Number(config?.frame_height) || row.frameSize?.height;
      if (!width || !height) throw new Error(`Chưa đọc được kích thước khung hình để lưu hướng nhìn cho ${cameraId}.`);
      await ensureCamera(cameraId);
      await createCameraConfig(cameraId, {
        view: row.view,
        frame_width: width,
        frame_height: height,
        roi: Array.isArray(config?.roi) && config.roi.length ? config.roi : null,
      });
      await refreshConfig(cameraId);
      setRows((previous) => previous.map((item) => (item.cameraId.trim() === cameraId ? { ...item, view: null } : item)));
    }
  }

  async function saveRouteMapIfChanged() {
    const cleanSite = siteId.trim();
    if (!cleanSite) return;
    const signature = topologySignature(routes, overlap);
    const unchanged = savedTopology.site === cleanSite && savedTopology.signature === signature;
    if (unchanged || (!routes.length && !overlap.length && savedTopology.signature === null)) return;
    await saveTopology(cleanSite, {
      routes: routes.map((route) => ({ from: route.from, to: route.to, min_s: Number(route.min_s), max_s: Number(route.max_s) })),
      overlap,
    });
    setSavedTopology({ site: cleanSite, signature, loaded: true });
    setRoutesDirty(false);
  }

  const validation = useMemo(() => {
    const errors = [];
    const warnings = [];
    if (!rows.length) errors.push("Chưa chọn video nào.");
    if (rows.some((row) => row.duplicateCheckStatus === "checking")) errors.push("Đang kiểm tra video trùng, vui lòng đợi.");
    if (rows.some((row) => row.duplicateCheckStatus === "error")) errors.push("Không kiểm tra được video trùng. Hãy chọn lại tệp.");
    const fileCounts = new Map();
    rows.forEach((row) => {
      const key = `${row.file.name}\0${row.file.size}`;
      fileCounts.set(key, (fileCounts.get(key) || 0) + 1);
    });
    if (rows.some((row) => fileCounts.get(`${row.file.name}\0${row.file.size}`) > 1 || row.duplicateSameBatch)) {
      errors.push("Có video trùng tên và dung lượng trong đợt. Hãy bỏ hoặc đổi tệp trùng.");
    }
    if (rows.some((row) => !row.cameraId.trim())) errors.push("Mỗi video phải có mã camera.");
    const assigned = rows.map((row) => row.cameraId.trim()).filter(Boolean);
    if (new Set(assigned).size !== assigned.length) errors.push("Mỗi camera chỉ được gán một video trong đợt.");
    const missingTimes = rows.filter((row) => !row.startTime.trim());
    if (missingTimes.length) errors.push(`${missingTimes.length} video chưa nhập giờ của khung hình đầu.`);
    const invalidTimes = rows.filter((row) => row.startTime.trim() && !combineDateAndTimeToIsoVn(row.startDate, row.startTime));
    if (invalidTimes.length) errors.push(`${invalidTimes.length} video có ngày DD/MM/YYYY hoặc giờ HH:MM:SS không hợp lệ.`);
    if (!siteId.trim()) errors.push("Cần chọn hoặc nhập khu vực.");
    if (routes.some(routeIsInvalid)) errors.push("Mỗi đường đi cần hai camera khác nhau và Sớm nhất không lớn hơn Muộn nhất.");
    errors.push(...matchSettingsErrors(settings));
    if (rows.some((row) => row.source === "estimated")) warnings.push("Có video dùng giờ ước lượng. Hãy đối chiếu đồng hồ trên video trước khi tải lên.");
    if (rows.some((row) => row.duplicateOtherBatches?.length)) warnings.push("Có video đã tải ở đợt khác; sẽ hỏi lại trước khi nạp.");
    const missingView = batchCameraIds.filter((id) => rowView(rows.find((row) => row.cameraId.trim() === id)) === "unknown");
    if (missingView.length) warnings.push(`Chưa chọn hướng nhìn cho: ${missingView.join(", ")}.`);
    const missingRoi = batchCameraIds.filter((id) => !roiPointCount(configs[id]));
    if (missingRoi.length) warnings.push(`Chưa vẽ vùng theo dõi cho: ${missingRoi.join(", ")} (sẽ dùng cả khung hình).`);
    if (batchCameraIds.length > 1 && !routes.length) warnings.push("Chưa có đường đi giữa các camera.");
    warnings.push(...routeGapWarnings(routes, settings.max_gap_s, batchCameraIds));
    return { errors, warnings, isValid: errors.length === 0 };
  }, [rows, configs, siteId, routes, settings, batchCameraIds]);

  function confirmDuplicateUpload(body) {
    if (!onAskConfirm) return Promise.resolve(false);
    return new Promise((resolve) => onAskConfirm({
      title: "Xác nhận nạp video trùng",
      body,
      ok: "Vẫn tải lên",
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    }));
  }

  async function submit(confirmedCrossBatch = false) {
    if (!validation.isValid) {
      onNotify(validation.errors[0] || "Vui lòng kiểm tra lại thông tin đợt video.", true);
      return;
    }
    if (!confirmedCrossBatch && rows.some((row) => row.duplicateOtherBatches?.length && row.status !== "done")) {
      const confirmed = await confirmDuplicateUpload(
        "Có video trùng với đợt trước đó. Bạn vẫn muốn nạp lại để chạy thử cấu hình mới không?",
      );
      if (confirmed) await submit(true);
      return;
    }
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let created = false;
    try {
      await saveChangedViews();
      let batchId = createdBatchId;
      if (!batchId) {
        await saveRouteMapIfChanged();
        const response = await createBatch({
          name: batchName.trim() || `Đợt ${new Date().toLocaleDateString("vi-VN")}`,
          total_jobs: rows.length,
          site_id: siteId.trim() || undefined,
          match_options: toMatchOptions(settings),
        });
        batchId = response.batch_id;
        setCreatedBatchId(batchId);
      }

      let failedCount = 0;
      let cancelled = false;
      for (const row of rows) {
        if (row.status === "done") continue;
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }
        const form = new FormData();
        form.append("video_file", row.file);
        form.append("batch_id", batchId);
        form.append("camera_id", row.cameraId.trim());
        form.append("start_time", combineDateAndTimeToIsoVn(row.startDate, row.startTime));
        form.append("start_time_source", row.source);
        form.append("allow_duplicate", confirmedCrossBatch ? "true" : "false");
        try {
          updateRow(row.id, { status: "uploading", progress: 0, error: "" });
          const send = () => uploadVideo(
            "/api/v1/jobs/upload",
            form,
            (pct) => updateRow(row.id, { progress: pct, status: "uploading", error: "" }),
            { signal: controller.signal },
          );
          let result;
          try {
            result = await send();
          } catch (error) {
            if (error.status !== 409 || error.code !== "DUPLICATE_VIDEO_OTHER_BATCH" || confirmedCrossBatch) throw error;
            const confirmed = await confirmDuplicateUpload(
              error.message || "Video trùng nội dung với một đợt trước. Bạn vẫn muốn nạp lại không?",
            );
            if (!confirmed) {
              cancelled = true;
              updateRow(row.id, { progress: 0, status: "ready", error: "Đã hủy vì video trùng nội dung." });
              break;
            }
            form.set("allow_duplicate", "true");
            result = await send();
          }
          updateRow(row.id, { progress: 100, status: "done", error: "", uploadedVideoId: result?.video_id || result?.job?.video_id || "" });
        } catch (error) {
          if (controller.signal.aborted || error.name === "AbortError") {
            cancelled = true;
            updateRow(row.id, { progress: 0, status: "ready", error: "Đã hủy tải lên." });
            break;
          }
          failedCount += 1;
          updateRow(row.id, { status: "failed", error: error.message });
          if (error.status === 409 && String(error.message).includes("trùng nội dung")) break;
        }
      }

      if (cancelled) {
        onNotify("Đã hủy tải lên. Bấm \"Tải lên và xử lý\" để tải tiếp các video còn lại.");
      } else if (failedCount === 0) {
        await sealBatch(batchId);
        onNotify(`Đã tạo và chốt đợt với ${rows.length} video.`);
        rows.forEach((row) => {
          if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
        });
        setRows([]);
        created = true;
        onCreated(batchId);
      } else {
        onNotify(`${failedCount} video tải lỗi. Bấm "Thử lại" ở dòng đó để tải lại.`, true);
      }
    } catch (error) {
      onNotify(error.message, true);
    } finally {
      abortRef.current = null;
      setBusy(false);
      if (!created) onRefreshGlobal?.();
    }
  }

  const totalBytes = rows.reduce((sum, row) => sum + (row.file?.size || 0), 0);
  const previewRow = rows.find((row) => row.id === previewRowId) || null;
  const removableCount = rows.filter((row) => row.status !== "done").length;
  const rowLocked = (row) => busy || row.status === "done";
  const routeCameraOptions = (value) => (value && !batchCameraIds.includes(value) ? [...batchCameraIds, value] : batchCameraIds);

  return (
    <div className="nb-form">
      <div className="nb-header">
        <button className="text-button nb-back" disabled={busy} onClick={requestBack} type="button">
          <ArrowLeft size={15} /> Danh sách đợt
        </button>
        <h1>Tạo đợt mới</h1>
      </div>

      <section className="card nb-card">
        <h2>Video và camera</h2>
        <div className="nb-name-row">
          <label className="nb-name">
            <span className="lbl">Tên đợt</span>
            <input className="in" disabled={busy} onChange={(event) => setBatchName(event.target.value)} placeholder="VD: Chiều 18/12 – nút giao A" value={batchName} />
          </label>
          <label className={`btn pri nb-pick ${busy || createdBatchId ? "disabled" : ""}`}>
            <Upload size={15} /> Chọn video…
            <input accept=".mp4,video/mp4" disabled={busy || Boolean(createdBatchId)} hidden multiple onChange={addFiles} type="file" />
          </label>
          <span className="nb-hint">MP4 · tối đa 2,5 GB mỗi video</span>
          {removableCount > 1 && !createdBatchId && (
            <button
              className="text-button nb-clear"
              disabled={busy}
              onClick={() => {
                rows.forEach((row) => { if (row.status !== "done" && row.previewUrl) URL.revokeObjectURL(row.previewUrl); });
                setRows((previous) => previous.filter((row) => row.status === "done"));
                setPreviewRowId(null);
                setRoiTarget(null);
              }}
              type="button"
            >
              Bỏ tất cả
            </button>
          )}
        </div>

        {rows.length > 0 ? (
          <div className="nb-table-wrap">
            <table className="nb-video-table">
              <thead>
                <tr>
                  <th>Video</th>
                  <th>Mã camera</th>
                  <th>Giờ thật của khung hình đầu</th>
                  <th>Nguồn giờ</th>
                  <th>Hướng nhìn</th>
                  <th>Vùng theo dõi</th>
                  <th><span className="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const cameraId = row.cameraId.trim();
                  const localDuplicate = rows.filter((item) => item.file.name === row.file.name && item.file.size === row.file.size).length > 1;
                  const sameBatchDuplicate = localDuplicate || row.duplicateSameBatch;
                  const oldBatch = row.duplicateOtherBatches?.[0];
                  const points = roiPointCount(configs[cameraId]);
                  return (
                    <tr className={sameBatchDuplicate ? "duplicate-file-row" : ""} key={row.id}>
                      <td data-label="Video">
                        <strong className="nb-file-name" title={row.file.name}>{row.file.name}</strong>
                        <span className="nb-file-size">{formatFileSize(row.file.size)}</span>
                        {sameBatchDuplicate && <span className="duplicate-file-error">Trùng tên và dung lượng trong đợt.</span>}
                        {oldBatch && <span className="duplicate-file-warning">Đã có ở {oldBatch.batch_name || oldBatch.batch_id} · {oldBatch.camera_id}</span>}
                        {row.duplicateCheckError && <span className="duplicate-file-error">Không kiểm tra được trùng: {row.duplicateCheckError}</span>}
                        {row.status === "ready" && row.error && <span className="duplicate-file-warning">{row.error}</span>}
                      </td>
                      <td data-label="Mã camera">
                        <input
                          aria-label={`Mã camera cho ${row.file.name}`}
                          className="in"
                          disabled={rowLocked(row)}
                          list={`nb-camera-options-${row.id}`}
                          onChange={(event) => updateRow(row.id, { cameraId: event.target.value, view: null })}
                          placeholder="VD: CAM1"
                          value={row.cameraId}
                        />
                        <datalist id={`nb-camera-options-${row.id}`}>
                          {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name}</option>)}
                        </datalist>
                      </td>
                      <td data-label="Giờ thật của khung hình đầu">
                        <div className="datetime-sec-group">
                          <DateInput
                            className="datetime-date-in"
                            date={row.startDate}
                            dateText={row.startDateText ?? formatDateOnly(row.startDate)}
                            disabled={rowLocked(row)}
                            onDateChange={(date) => updateRow(row.id, { startDate: date, startDateText: formatDateOnly(date) })}
                            onTextChange={(dateText) => updateRow(row.id, { startDate: parseDateInputVn(dateText), startDateText: dateText })}
                          />
                          <input
                            aria-label={`Giờ khung hình đầu của ${row.file.name}`}
                            className={`in datetime-hms-in ${!row.startTime || isValidHmsTime(row.startTime) ? "" : "in-error"}`}
                            disabled={rowLocked(row)}
                            inputMode="numeric"
                            maxLength={8}
                            onBlur={(event) => updateRow(row.id, { startTime: normalizeTime(event.target.value) })}
                            onChange={(event) => updateRow(row.id, { startTime: formatTimeTyping(event.target.value) })}
                            onKeyDown={(event) => {
                              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                              event.preventDefault();
                              const delta = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 60 : 1);
                              updateRow(row.id, { startTime: stepTime(event.currentTarget.value, delta) });
                            }}
                            placeholder="--:--:--"
                            title="Gõ liền 6 số, ví dụ 130935 thành 13:09:35. Phím ↑/↓ chỉnh từng giây, giữ Shift để chỉnh từng phút."
                            type="text"
                            value={row.startTime}
                          />
                        </div>
                      </td>
                      <td data-label="Nguồn giờ">
                        <select aria-label={`Nguồn giờ của ${row.file.name}`} className="in" disabled={rowLocked(row)} onChange={(event) => updateRow(row.id, { source: event.target.value })} value={row.source}>
                          <option value="clock_on_frame">Đồng hồ trên hình</option>
                          <option value="estimated">Ước lượng</option>
                        </select>
                      </td>
                      <td data-label="Hướng nhìn">
                        <select aria-label={`Hướng nhìn của ${row.file.name}`} className="in" disabled={rowLocked(row) || !cameraId} onChange={(event) => updateRow(row.id, { view: event.target.value })} value={rowView(row)}>
                          <option value="front">Đầu xe</option>
                          <option value="rear">Đuôi xe</option>
                          <option value="unknown">Chưa rõ</option>
                        </select>
                      </td>
                      <td data-label="Vùng theo dõi">
                        <button className={`btn btn-sm nb-roi-button ${points ? "" : "warn"}`} disabled={rowLocked(row)} onClick={() => openRoi(row)} type="button">
                          {points ? `Vùng: ${points} điểm` : "Vẽ vùng"}
                        </button>
                      </td>
                      <td className="nb-row-end" data-label="">
                        {row.status === "uploading" ? (
                          <div className="nb-progress" role="progressbar" aria-valuenow={row.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Đang tải ${row.file.name}`}>
                            <div className="upload-bar-track"><i style={{ width: `${row.progress}%` }} /></div>
                            <span>{row.progress}%</span>
                          </div>
                        ) : row.status === "failed" ? (
                          <div className="nb-failed">
                            <span title={row.error}>{row.error || "Tải lỗi"}</span>
                            <button className="btn btn-sm" disabled={busy} onClick={() => submit()} type="button"><RefreshCw size={12} /> Thử lại</button>
                          </div>
                        ) : row.status === "done" ? (
                          <div className="nb-done">
                            <span>Đã tải</span>
                            {row.uploadedVideoId && (
                              <button aria-label={`Xem video đã tải ${row.file.name}`} className="icon-button batch-action-button" onClick={() => onOpenVideo(row.uploadedVideoId)} title="Xem video đã tải" type="button"><Eye size={15} /></button>
                            )}
                          </div>
                        ) : (
                          <div className="nb-actions">
                            <button aria-label={`Xem thử ${row.file.name}`} className="icon-button batch-action-button" disabled={busy} onClick={() => setPreviewRowId(row.id)} title="Xem thử" type="button"><Eye size={15} /></button>
                            <button aria-label={`Xóa video ${row.file.name}`} className="icon-button icon-button-danger batch-action-button" disabled={busy || Boolean(createdBatchId)} onClick={() => removeRow(row.id)} title="Bỏ video này" type="button"><Trash2 size={15} /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="nb-empty">Bấm "Chọn video…" để thêm video của từng camera. Mỗi camera một video.</p>
        )}
      </section>

      <section className="card nb-card">
        <div className="nb-site-row">
          <h2 id="nb-site-title">Khu vực</h2>
          <input
            aria-labelledby="nb-site-title"
            className="in nb-site-input"
            disabled={busy || Boolean(createdBatchId)}
            list="nb-site-options"
            onBlur={() => commitSite(siteInput)}
            onChange={(event) => {
              setSiteInput(event.target.value);
              if (sites.includes(event.target.value.trim())) commitSite(event.target.value);
            }}
            onKeyDown={(event) => { if (event.key === "Enter") commitSite(siteInput); }}
            placeholder="Chọn khu vực hoặc gõ tên mới"
            value={siteInput}
          />
          <datalist id="nb-site-options">
            {sites.map((site) => <option key={site} value={site} />)}
          </datalist>
        </div>
        <p className="nb-note">Khu vực nhớ sẵn đường đi. Hướng nhìn và vùng theo dõi được nhớ theo từng camera.</p>
      </section>

      <section className="card nb-card">
        <h2>Sơ đồ đường</h2>
        {routes.length > 0 && (
          <div className="nb-table-wrap">
            <table className="nb-route-table">
              <thead>
                <tr>
                  <th>Từ camera</th>
                  <th aria-hidden="true">→</th>
                  <th>Tới camera</th>
                  <th>Sớm nhất (s)</th>
                  <th>Muộn nhất (s)</th>
                  <th>Xóa</th>
                </tr>
              </thead>
              <tbody>
                {routes.map((route, index) => {
                  const outside = [route.from, route.to].filter((id) => id && !batchCameraIds.includes(id));
                  const update = (patch) => editRoutes((current) => current.map((item, position) => (position === index ? { ...item, ...patch } : item)));
                  // The note about cameras outside the batch gets its own row so the inputs stay in line.
                  return (
                    <Fragment key={`route-${index}`}>
                    <tr className={outside.length ? "nb-route-outside nb-route-has-note" : ""}>
                      <td>
                        <select aria-label="Từ camera" className="in" disabled={busy || Boolean(createdBatchId)} onChange={(event) => update({ from: event.target.value })} value={route.from}>
                          {routeCameraOptions(route.from).map((id) => <option key={id} value={id}>{id}</option>)}
                        </select>
                      </td>
                      <td aria-hidden="true" className="nb-arrow">→</td>
                      <td>
                        <select aria-label="Tới camera" className="in" disabled={busy || Boolean(createdBatchId)} onChange={(event) => update({ to: event.target.value })} value={route.to}>
                          {routeCameraOptions(route.to).map((id) => <option key={id} value={id}>{id}</option>)}
                        </select>
                      </td>
                      <td><input aria-label="Sớm nhất (giây)" className="in nb-num" disabled={busy || Boolean(createdBatchId)} onChange={(event) => update({ min_s: event.target.value })} step="any" type="number" value={route.min_s} /></td>
                      <td><input aria-label="Muộn nhất (giây)" className="in nb-num" disabled={busy || Boolean(createdBatchId)} onChange={(event) => update({ max_s: event.target.value })} step="any" type="number" value={route.max_s} /></td>
                      <td>
                        <button aria-label={`Xóa đường ${route.from} đến ${route.to}`} className="icon-button icon-button-danger" disabled={busy || Boolean(createdBatchId)} onClick={() => editRoutes((current) => current.filter((_, position) => position !== index))} type="button"><X size={15} /></button>
                      </td>
                    </tr>
                    {outside.length > 0 && (
                      <tr className="nb-route-note-row">
                        <td colSpan={6}><span className="nb-outside-note">{outside.join(", ")} không có trong đợt này</span></td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="nb-route-actions">
          <button className="btn btn-sm" disabled={busy || Boolean(createdBatchId) || batchCameraIds.length < 2} onClick={addRoute} type="button"><Plus size={13} /> Thêm đường</button>
          {!routes.length && <span className="nb-note">{batchCameraIds.length < 2 ? "Cần ít nhất 2 camera trong đợt để thêm đường." : "Chưa có đường đi. Mặc định −3 đến 20 giây."}</span>}
        </div>
        {batchCameraIds.length > 1 && (
          <div className="nb-overlap">
            <strong>Cặp camera nhìn chung một đoạn đường</strong>
            <div className="nb-overlap-list">
              {batchCameraIds.flatMap((a, index) => batchCameraIds.slice(index + 1).map((b) => {
                const key = pairKey(a, b);
                const checked = overlap.some(([x, y]) => pairKey(x, y) === key);
                return (
                  <label className="cam-check-item" key={key}>
                    <input checked={checked} disabled={busy || Boolean(createdBatchId)} onChange={() => toggleOverlap(a, b)} type="checkbox" />
                    <span>{a} ↔ {b}</span>
                  </label>
                );
              }))}
            </div>
          </div>
        )}
        <p className="nb-note">Xe thấy ở camera đầu thì sau số giây này thấy ở camera sau. Dùng số âm khi hai camera nhìn chung.</p>
      </section>

      <section className="card nb-card">
        <div className="nb-card-heading">
          <h2>Thông số ghép</h2>
          <button className="text-button" disabled={busy || Boolean(createdBatchId)} onClick={() => setSettings({ ...DEFAULT_MATCH_SETTINGS })} type="button"><RotateCcw size={13} /> Về mặc định</button>
        </div>
        <MatchSettingsFields disabled={busy || Boolean(createdBatchId)} onChange={setSettings} settings={settings} />
        {createdBatchId && <p className="nb-note">Đã lưu cùng đợt. Sửa sau ở mục Thông số ghép trong tiến độ đợt.</p>}
      </section>

      <section className="card nb-card nb-submit">
        {validation.errors.length > 0 && (
          <ul className="nb-messages error" aria-label="Lỗi cần sửa">
            {validation.errors.map((message) => <li key={message}><AlertTriangle size={14} /> {message}</li>)}
          </ul>
        )}
        {validation.warnings.length > 0 && (
          <ul className="nb-messages warn" aria-label="Cảnh báo">
            {validation.warnings.map((message) => <li key={message}><AlertTriangle size={14} /> {message}</li>)}
          </ul>
        )}
        <div className="nb-submit-row">
          {busy ? (
            <button className="btn btn-danger" onClick={() => abortRef.current?.abort()} type="button"><X size={14} /> Hủy tải lên</button>
          ) : (
            <button className="btn pri" disabled={!validation.isValid} onClick={() => submit()} type="button"><Upload size={14} /> Tải lên và xử lý</button>
          )}
          <span className="nb-summary">{rows.length} video · {formatFileSize(totalBytes)}</span>
        </div>
      </section>

      {previewRow && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewRowId(null); }}>
          <section aria-label="Xem thử video" aria-modal="true" className="modal modal-wide" role="dialog">
            <div className="modal-heading">
              <div>
                <h2>Xem thử video</h2>
                <span className="muted-hint">{previewRow.file.name} · Đọc đồng hồ ở khung hình đầu rồi nhập giờ trong bảng.</span>
              </div>
              <button aria-label="Đóng xem thử" className="icon-button" onClick={() => setPreviewRowId(null)} type="button"><X size={18} /></button>
            </div>
            <video className="video-player" controls key={previewRow.previewUrl} playsInline src={previewRow.previewUrl}>
              Trình duyệt không hỗ trợ phát video này.
            </video>
            <div className="modal-actions" style={{ marginTop: 14 }}>
              <button className="btn pri" onClick={() => setPreviewRowId(null)} type="button">Đóng</button>
            </div>
          </section>
        </div>
      )}
      {roiTarget && (
        <RoiEditor
          initialConfig={{ ...(roiTarget.config || {}), view: roiTarget.view }}
          key={roiTarget.rowId}
          loadFrame={(registerCancel) => captureVideoFrame(roiTarget.previewUrl, registerCancel)}
          onCancel={() => { if (!roiSaving) setRoiTarget(null); }}
          onSave={saveRoi}
          saving={roiSaving}
          subtitle={`${roiTarget.fileName} · khung hình đầu của video`}
          title={`Vùng theo dõi: ${roiTarget.cameraId}`}
        />
      )}
    </div>
  );
}

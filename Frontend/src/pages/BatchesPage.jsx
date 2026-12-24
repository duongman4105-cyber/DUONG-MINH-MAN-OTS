import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, Check, CheckCircle2, Eye, FileVideo2, LockKeyhole, Plus, RefreshCw, Sparkles, Trash2, Upload, Video, X } from "lucide-react";
import {
  createBatch,
  createCamera,
  createCameraConfig,
  checkDuplicateVideos,
  deleteBatch,
  getBatchDetails,
  getJobDetails,
  listCameraConfigs,
  listMatchRuns,
  listTopologies,
  runBatchMatch,
  saveTopology,
  sealBatch,
  uploadVideo,
} from "../api.js";
import { EmptyState, StatusBadge } from "../components/SharedUI.jsx";
import {
  combineDateAndTimeToIsoVn,
  formatDate,
  formatDateOnly,
  formatDateTimeSeconds,
  getVietnamDateAndTime,
  isValidHmsTime,
  parseDateInputVn,
} from "../lib/format.js";
import { labelStatus, labelView } from "../lib/labels.js";
import { FALLBACK_SITE, knownSites } from "../lib/sites.js";

import ResumeBatch, { MAX_FILE_BYTES } from "../components/ResumeBatch.jsx";
import MatchRunHistory from "../components/MatchRunHistory.jsx";

function normalizeTimeInput(value) {
  return String(value || "").replace(/[^0-9:]/g, "").slice(0, 8);
}

function formatDateTyping(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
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

function isBatchSealed(batch) {
  return batch?.is_sealed === true || batch?.is_sealed === 1 || batch?.is_sealed === "1";
}

export default function BatchesPage({
  initialBatchId,
  batches,
  cameras,
  matchSettings,
  onSaveMatchSettings,
  onRefreshGlobal,
  onOpenVideo,
  onOpenReview,
  onAskConfirm,
  onNotify,
}) {
  const [wizardOpen, setWizardOpen] = useState(false);
  const [batchName, setBatchName] = useState("");
  const sites = useMemo(() => knownSites(batches, cameras), [batches, cameras]);
  const siteTouched = useRef(false);
  const [siteId, setSiteId] = useState(() => sites[0] || FALLBACK_SITE);
  useEffect(() => {
    // Follow the most recently used site until the admin types one.
    if (!siteTouched.current && sites[0]) setSiteId(sites[0]);
  }, [sites]);
  const [topologyRoutes, setTopologyRoutes] = useState([]);
  const [overlapPairs, setOverlapPairs] = useState([]);
  const [topologySaving, setTopologySaving] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState(matchSettings);
  const [rows, setRows] = useState([]);
  const [createdBatchId, setCreatedBatchId] = useState("");
  const [busy, setBusy] = useState(false);
  const [sealing, setSealing] = useState(false);
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [history, setHistory] = useState(null);
  const [resuming, setResuming] = useState(false);
  const [matching, setMatching] = useState(false);
  const detailRequest = useRef(0);
  const detailPanel = useRef(null);
  const [inspectedJob, setInspectedJob] = useState(null);
  const [previewRowId, setPreviewRowId] = useState(null);
  const [roiRowId, setRoiRowId] = useState(null);
  const [roiVideoDims, setRoiVideoDims] = useState(null);
  const [roiDraftPoints, setRoiDraftPoints] = useState([]);
  const [roiViewDraft, setRoiViewDraft] = useState("unknown");
  const [cameraConfigsMap, setCameraConfigsMap] = useState({});
  const [siteHasTopology, setSiteHasTopology] = useState(null);
  const abortRef = useRef(null);
  const roiVideoRef = useRef(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const locked = busy || sealing || resuming || matching;

  useEffect(() => {
    setSettingsDraft(matchSettings);
  }, [matchSettings]);

  useEffect(() => () => {
    abortRef.current?.abort();
    rowsRef.current.forEach((row) => {
      if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
    });
  }, []);

  useEffect(() => {
    if (!wizardOpen || !cameras.length) return undefined;
    let active = true;
    Promise.all(cameras.map(async (camera) => {
      try {
        const response = await listCameraConfigs(camera.cam_id);
        const configs = response.data || [];
        return [camera.cam_id, configs.find((config) => config.is_active) || configs[0] || null];
      } catch {
        return [camera.cam_id, null];
      }
    })).then((entries) => {
      if (active) setCameraConfigsMap(Object.fromEntries(entries));
    });
    return () => { active = false; };
  }, [wizardOpen, cameras]);

  useEffect(() => {
    if (!wizardOpen) return undefined;
    const cleanSiteId = siteId.trim();
    if (!cleanSiteId) {
      setSiteHasTopology(false);
      return undefined;
    }
    let active = true;
    listTopologies(cleanSiteId)
      .then((response) => {
        if (!active) return;
        const topologies = response.data || [];
        setSiteHasTopology(topologies.length > 0);
        const selected = topologies.find((item) => item.is_active) || topologies[0];
        if (selected) {
          setTopologyRoutes((selected.routes || []).map((route) => ({
            from: route.from || route.source || "",
            to: route.to || route.target || "",
            min_s: route.min_s ?? -3,
            max_s: route.max_s ?? 20,
          })));
          setOverlapPairs(selected.overlap || []);
        } else {
          setTopologyRoutes([]);
          setOverlapPairs([]);
        }
      })
      .catch(() => {
        if (active) {
          setSiteHasTopology(false);
          setTopologyRoutes([]);
          setOverlapPairs([]);
        }
      });
    return () => { active = false; };
  }, [wizardOpen, siteId]);

  async function persistTopology() {
    const invalid = topologyRoutes.find((route) => (
      !route.from || !route.to || route.from === route.to
      || !Number.isFinite(Number(route.min_s))
      || !Number.isFinite(Number(route.max_s))
      || Number(route.min_s) > Number(route.max_s)
    ));
    if (invalid) {
      throw new Error("Mỗi tuyến cần hai camera khác nhau và Sớm nhất không được lớn hơn Muộn nhất.");
    }
    setTopologySaving(true);
    try {
      const result = await saveTopology(siteId.trim(), {
        routes: topologyRoutes.map((route) => ({
          from: route.from,
          to: route.to,
          min_s: Number(route.min_s),
          max_s: Number(route.max_s),
        })),
        overlap: overlapPairs,
      });
      setSiteHasTopology(true);
      return result;
    } finally {
      setTopologySaving(false);
    }
  }

  function addTopologyRoute() {
    const from = cameras[0]?.cam_id || "";
    const to = cameras.find((camera) => camera.cam_id !== from)?.cam_id || "";
    setTopologyRoutes((previous) => [...previous, { from, to, min_s: -3, max_s: 20 }]);
  }

  function toggleOverlapPair(cameraA, cameraB) {
    const pair = [cameraA, cameraB].sort();
    const pairId = pair.join("\0");
    const exists = overlapPairs.some(([a, b]) => [a, b].sort().join("\0") === pairId);
    setOverlapPairs((previous) => exists
      ? previous.filter(([a, b]) => [a, b].sort().join("\0") !== pairId)
      : [...previous, pair]);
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

    const { date, time } = getVietnamDateAndTime();
    const usedCameras = new Set(rows.map((row) => row.cameraId).filter(Boolean));
    const availableCameras = cameras.map((camera) => camera.cam_id).filter((id) => !usedCameras.has(id));
    const additions = validFiles.map((file, index) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${index}`,
      file,
      previewUrl: URL.createObjectURL(file),
      cameraId: availableCameras[index] || "",
      startDate: date,
      startDateText: formatDateOnly(date),
      startTime: time,
      source: "clock_on_frame",
      progress: 0,
      status: "ready",
      error: "",
      uploadedVideoId: "",
      duplicateCheckStatus: "checking",
      duplicateSameBatch: false,
      duplicateOtherBatches: [],
      duplicateCheckError: "",
    }));
    setRows((previous) => {
      const allRows = [...previous, ...additions];
      const duplicateCounts = new Map();
      allRows.forEach((row) => {
        const key = `${row.file.name}\0${row.file.size}`;
        duplicateCounts.set(key, (duplicateCounts.get(key) || 0) + 1);
      });
      return allRows.map((row) => ({
        ...row,
        localDuplicate: duplicateCounts.get(`${row.file.name}\0${row.file.size}`) > 1,
      }));
    });
    checkDuplicateVideos({
      batch_id: createdBatchId || undefined,
      files: additions.map(({ file }) => ({
        filename: file.name,
        size_bytes: file.size,
      })),
    }).then((result) => {
      const checked = result.files || [];
      setRows((previous) => previous.map((row) => {
        const additionIndex = additions.findIndex((addition) => addition.id === row.id);
        if (additionIndex < 0) return row;
        const duplicate = checked[additionIndex];
        return {
          ...row,
          duplicateCheckStatus: "done",
          duplicateSameBatch: Boolean(duplicate?.same_batch?.length),
          duplicateOtherBatches: duplicate?.other_batches || [],
        };
      }));
    }).catch((error) => {
      setRows((previous) => previous.map((row) => additions.some((addition) => addition.id === row.id)
        ? { ...row, duplicateCheckStatus: "error", duplicateCheckError: error.message }
        : row));
    });
  }

  function updateRow(rowId, patch) {
    setRows((previous) => previous.map((row) => row.id === rowId ? { ...row, ...patch } : row));
  }

  function removeRow(rowId) {
    if (busy || createdBatchId) return;
    setRows((previous) => {
      const row = previous.find((item) => item.id === rowId);
      if (!row || row.status === "done") return previous;
      if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
      return previous.filter((item) => item.id !== rowId);
    });
    if (previewRowId === rowId) closePreview();
  }

  function clearPendingRows() {
    if (busy || createdBatchId) return;
    setRows((previous) => {
      previous.forEach((row) => {
        if (row.status !== "done" && row.previewUrl) URL.revokeObjectURL(row.previewUrl);
      });
      return previous.filter((row) => row.status === "done");
    });
    closePreview();
  }

  function closeWizard() {
    if (busy) return;
    if (createdBatchId) {
      onNotify("Đã giữ các video tải thành công. Bạn có thể tiếp tục ở phần tiến độ đợt.");
      openBatchDetail(createdBatchId, true);
      onRefreshGlobal();
    }
    rows.forEach((row) => {
      if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
    });
    setRows([]);
    setPreviewRowId(null);
    setCreatedBatchId("");
    setWizardOpen(false);
  }

  function openLocalRoi(row) {
    setRoiRowId(row.id);
    setRoiDraftPoints(row.localRoi || []);
    setRoiViewDraft(row.localView || cameraConfigsMap[row.cameraId]?.view || "unknown");
    setRoiVideoDims(null);
    setPreviewRowId(row.id);
  }

  function closePreview() {
    setPreviewRowId(null);
    setRoiRowId(null);
    setRoiVideoDims(null);
  }

  function handleLocalRoiClick(event) {
    const video = roiVideoRef.current;
    if (!video || !roiVideoDims || !roiRowId) return;
    const rect = video.getBoundingClientRect();
    const x = Math.round(Math.max(0, Math.min(roiVideoDims.width, ((event.clientX - rect.left) / rect.width) * roiVideoDims.width)));
    const y = Math.round(Math.max(0, Math.min(roiVideoDims.height, ((event.clientY - rect.top) / rect.height) * roiVideoDims.height)));
    setRoiDraftPoints((points) => [...points, [x, y]]);
  }

  async function saveLocalRoiToCamera() {
    const row = rows.find((item) => item.id === roiRowId);
    if (!row || !roiVideoDims || !row.cameraId.trim()) return;
    if (roiDraftPoints.length > 0 && roiDraftPoints.length < 3) {
      onNotify("Vùng theo dõi cần ít nhất 3 đỉnh, hoặc xóa hết điểm để dùng toàn khung.", true);
      return;
    }
    try {
      if (!cameras.some((camera) => camera.cam_id === row.cameraId.trim())) {
        await createCamera({
          cam_id: row.cameraId.trim(),
          cam_name: row.cameraId.trim(),
          location: "Tạo từ vùng theo dõi trong đợt video",
        });
      }
      await createCameraConfig(row.cameraId.trim(), {
        view: roiViewDraft,
        frame_width: roiVideoDims.width,
        frame_height: roiVideoDims.height,
        roi: roiDraftPoints.length ? roiDraftPoints : null,
      });
      const response = await listCameraConfigs(row.cameraId.trim());
      const configs = response.data || [];
      setCameraConfigsMap((current) => ({
        ...current,
        [row.cameraId.trim()]: configs.find((config) => config.is_active) || configs[0] || null,
      }));
      updateRow(row.id, { localRoi: roiDraftPoints, localView: roiViewDraft });
      setRoiRowId(null);
      setPreviewRowId(null);
      onNotify(`Đã lưu vùng theo dõi và hướng nhìn cho ${row.cameraId}.`);
      await onRefreshGlobal();
    } catch (error) {
      onNotify(error.message, true);
    }
  }

  const validation = useMemo(() => {
    const errors = [];
    const warnings = [];
    if (!rows.length) errors.push("Chưa có video nào được chọn.");
    if (rows.some((row) => row.duplicateCheckStatus === "checking")) {
      errors.push("Đang kiểm tra video trùng, vui lòng đợi.");
    }
    if (rows.some((row) => row.duplicateCheckStatus === "error")) {
      errors.push("Không thể kiểm tra trùng video. Hãy thử chọn lại tệp.");
    }
    const fileCounts = new Map();
    rows.forEach((row) => {
      const key = `${row.file.name}\0${row.file.size}`;
      fileCounts.set(key, (fileCounts.get(key) || 0) + 1);
    });
    if (rows.some((row) => (
      fileCounts.get(`${row.file.name}\0${row.file.size}`) > 1 || row.duplicateSameBatch
    ))) {
      errors.push("Có video trùng tên và dung lượng trong đợt hiện tại. Hãy bỏ hoặc đổi tệp trùng.");
    }
    if (rows.some((row) => !row.cameraId.trim())) errors.push("Mỗi video phải được gán một camera.");
    const assignedCameras = rows.map((row) => row.cameraId.trim()).filter(Boolean);
    if (new Set(assignedCameras).size !== assignedCameras.length) {
      errors.push("Mỗi camera chỉ được gán một video trong cùng một đợt.");
    }
    const invalidTimes = rows.filter((row) => !combineDateAndTimeToIsoVn(row.startDate, row.startTime));
    if (invalidTimes.length) errors.push(`${invalidTimes.length} video có ngày DD/MM/YYYY hoặc giờ HH:MM:SS không hợp lệ.`);
    if (rows.some((row) => row.source === "estimated")) {
      warnings.push("Có video dùng giờ ước lượng. Hãy đối chiếu đồng hồ trên video trước khi tải lên.");
    }
    if (rows.some((row) => row.duplicateOtherBatches?.length)) {
      warnings.push("Có video đã được tải ở đợt khác; sẽ yêu cầu xác nhận trước khi nạp lại.");
    }
    if (!siteId.trim()) errors.push("Cần nhập mã khu vực cho sơ đồ đường.");
    if (topologyRoutes.some((route) => !route.from || !route.to || route.from === route.to
      || !Number.isFinite(Number(route.min_s)) || !Number.isFinite(Number(route.max_s))
      || Number(route.min_s) > Number(route.max_s))) {
      errors.push("Sơ đồ đường có tuyến không hợp lệ.");
    }
    if (Number(settingsDraft.max_gap_s) < 1 || Number(settingsDraft.max_gap_s) > 600) {
      errors.push("Khoảng lệch tối đa phải từ 1 đến 600 giây.");
    }
    if (
      Number(settingsDraft.same_view_thr_candidate) >= Number(settingsDraft.same_view_thr_auto)
      || Number(settingsDraft.cross_view_thr_candidate) >= Number(settingsDraft.cross_view_thr_auto)
    ) errors.push("Ngưỡng ứng viên phải nhỏ hơn ngưỡng tự ghép.");
    const missingView = assignedCameras.filter((id) => {
      const view = cameraConfigsMap[id]?.view;
      return !view || view === "unknown";
    });
    if (missingView.length) warnings.push(`Chưa khai báo hướng nhìn cho: ${[...new Set(missingView)].join(", ")}.`);
    const missingRoi = assignedCameras.filter((id) => {
      const roi = cameraConfigsMap[id]?.roi;
      return !Array.isArray(roi) || roi.length < 3;
    });
    if (missingRoi.length) warnings.push(`Chưa vẽ vùng theo dõi cho: ${[...new Set(missingRoi)].join(", ")}.`);
    if (siteHasTopology === false && rows.length > 1) warnings.push(`Khu vực "${siteId.trim()}" chưa có đường đi giữa các camera.`);
    return { errors, warnings, isValid: errors.length === 0 };
  }, [rows, cameraConfigsMap, siteHasTopology, siteId, topologyRoutes, settingsDraft]);

  function saveBatchMatchSettings() {
    if (Number(settingsDraft.same_view_thr_candidate) >= Number(settingsDraft.same_view_thr_auto)
      || Number(settingsDraft.cross_view_thr_candidate) >= Number(settingsDraft.cross_view_thr_auto)) {
      onNotify("Ngưỡng ứng viên phải nhỏ hơn ngưỡng tự ghép.", true);
      return;
    }
    if (Number(settingsDraft.max_gap_s) < 1 || Number(settingsDraft.max_gap_s) > 600) {
      onNotify("Khoảng lệch tối đa phải từ 1 đến 600 giây.", true);
      return;
    }
    onSaveMatchSettings?.(settingsDraft);
    onNotify("Đã lưu thông số ghép. Các giá trị này được dùng khi chạy ghép đa camera.");
  }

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

  async function submitBatchAndUpload(confirmedCrossBatch = false) {
    if (!validation.isValid) {
      onNotify(validation.errors[0] || "Vui lòng kiểm tra lại thông tin đợt video.", true);
      return;
    }
    if (!confirmedCrossBatch && rows.some((row) => row.duplicateOtherBatches?.length)) {
      const confirmed = await confirmDuplicateUpload(
        "Có video trùng với đợt trước đó. Bạn vẫn muốn nạp lại để chạy thử cấu hình mới không?",
      );
      if (confirmed) await submitBatchAndUpload(true);
      return;
    }
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      let bId = createdBatchId;
      if (!bId) {
        if (siteId.trim()) await persistTopology();
        const res = await createBatch({
          name: batchName.trim() || `Đợt ${new Date().toLocaleDateString("vi-VN")}`,
          total_jobs: rows.length,
          site_id: siteId.trim() || undefined,
        });
        bId = res.batch_id;
        setCreatedBatchId(bId);
      }

      let failedCount = 0;
      let cancelled = false;
      for (const row of rows) {
        if (row.status === "done") continue;
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }
        const fd = new FormData();
        fd.append("video_file", row.file);
        fd.append("batch_id", bId);
        fd.append("camera_id", row.cameraId.trim());
        fd.append("start_time", combineDateAndTimeToIsoVn(row.startDate, row.startTime));
        fd.append("start_time_source", row.source);
        fd.append("allow_duplicate", confirmedCrossBatch ? "true" : "false");
        try {
          const sendUpload = () => uploadVideo(
            "/api/v1/jobs/upload",
            fd,
            (pct) => setRows((prev) => prev.map((item) => item.id === row.id
              ? { ...item, progress: pct, status: "uploading", error: "" }
              : item)),
            { signal: controller.signal },
          );
          let result;
          try {
            result = await sendUpload();
          } catch (err) {
            if (err.status !== 409 || err.code !== "DUPLICATE_VIDEO_OTHER_BATCH" || confirmedCrossBatch) {
              throw err;
            }
            const confirmed = await confirmDuplicateUpload(
              err.message || "Video trùng nội dung với một đợt trước. Bạn vẫn muốn nạp lại để chạy thử cấu hình mới không?",
            );
            if (!confirmed) {
              cancelled = true;
              setRows((prev) => prev.map((item) => item.id === row.id
                ? { ...item, progress: 0, status: "ready", error: "Đã hủy do video trùng nội dung." }
                : item));
              break;
            }
            fd.set("allow_duplicate", "true");
            result = await sendUpload();
          }
          const uploadedVideoId = result?.video_id || result?.job?.video_id || "";
          setRows((prev) => prev.map((item) => item.id === row.id
            ? { ...item, progress: 100, status: "done", error: "", uploadedVideoId }
            : item));
        } catch (err) {
          if (controller.signal.aborted || err.name === "AbortError") {
            cancelled = true;
            setRows((prev) => prev.map((item) => item.id === row.id
              ? { ...item, progress: 0, status: "ready", error: "Đã hủy tải lên." }
              : item));
            break;
          }
          failedCount += 1;
          setRows((prev) => prev.map((item) => item.id === row.id
            ? { ...item, status: "failed", error: err.message }
            : item));
          if (err.status === 409 && err.message.includes("trùng nội dung")) break;
        }
      }

      if (cancelled) {
        onNotify("Đã hủy quá trình tải video lên.");
      } else if (failedCount === 0) {
        await sealBatch(bId);
        onNotify(`Đã tạo và chốt đợt ${bId} với ${rows.length} video!`);
        rows.forEach((row) => {
          if (row.previewUrl) URL.revokeObjectURL(row.previewUrl);
        });
        setPreviewRowId(null);
        setWizardOpen(false);
        setRows([]);
        setCreatedBatchId("");
        await openBatchDetail(bId);
      } else {
        onNotify(`${failedCount} video tải lỗi. Gửi lại hoặc đóng biểu mẫu để chọn tệp khác tại phần tiến độ.`, true);
      }
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      await onRefreshGlobal();
      abortRef.current = null;
      setBusy(false);
    }
  }

  async function openBatchDetail(id, scroll = false) {
    const request = ++detailRequest.current;
    try {
      const detail = await getBatchDetails(id);
      if (request !== detailRequest.current) return;
      setSelectedBatch(detail);
      setInspectedJob(null);
      setHistory(null);
      if (scroll) window.requestAnimationFrame(() => detailPanel.current?.scrollIntoView({ block: "start" }));
      const response = await listMatchRuns(id);
      if (request === detailRequest.current) setHistory(response);
    } catch (err) {
      if (request !== detailRequest.current) return;
      setHistory({ error: err.message });
      onNotify(err.message, true);
    }
  }

  useEffect(() => {
    if (initialBatchId) openBatchDetail(initialBatchId, true);
    return () => { detailRequest.current += 1; };
  }, [initialBatchId]);

  async function handleInspectJob(jobId) {
    try {
      const info = await getJobDetails(jobId);
      setInspectedJob(info);
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  async function handleSealSelectedBatch() {
    if (!selectedBatch || sealing) return;
    setSealing(true);
    try {
      await sealBatch(selectedBatch.batch_id);
      onNotify(`Đã chốt đợt ${selectedBatch.batch_id}.`);
      await Promise.all([openBatchDetail(selectedBatch.batch_id), onRefreshGlobal()]);
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSealing(false);
    }
  }

  function handleDeleteBatch(b) {
    onAskConfirm({
      title: `Xóa đợt "${b.name || b.batch_id}"?`,
      body: "Thao tác này sẽ xóa đợt video và toàn bộ job/sự kiện liên quan.",
      ok: "Xóa đợt",
      danger: true,
      onOk: async () => {
        try {
          await deleteBatch(b.batch_id);
          if (selectedBatch?.batch_id === b.batch_id) {
            setSelectedBatch(null);
            detailRequest.current += 1;
            setHistory(null);
          }
          onNotify("Đã xóa đợt video.");
          await onRefreshGlobal();
        } catch (err) {
          onNotify(err.message, true);
        }
      },
    });
  }

  const previewRow = rows.find((row) => row.id === previewRowId) || null;
  const removableCount = rows.filter((row) => row.status !== "done").length;

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">VẬN HÀNH XỬ LÝ VIDEO</span>
          <h1>Đợt video</h1>
        </div>
        <button className="btn pri" disabled={locked} onClick={() => (wizardOpen ? closeWizard() : setWizardOpen(true))} type="button">
          <Plus size={15} /> {wizardOpen ? "Đóng form tạo đợt" : "Tạo đợt mới"}
        </button>
      </div>

      {wizardOpen && (
        <section className="card" style={{ padding: 20, display: "grid", gap: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Tạo đợt video mới</h2>
          </div>

          <section className="batch-create-section">
            <div className="batch-section-heading">
              <h3>Video và camera</h3>
              <label className="btn pri batch-file-picker">
                <Upload size={15} /> Chọn video...
                <input accept=".mp4,video/mp4" disabled={busy || Boolean(createdBatchId)} hidden multiple onChange={addFiles} type="file" />
              </label>
            </div>
            <div style={{ display: "grid", gap: 14 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                <label>
                  <span className="lbl">Tên đợt</span>
                  <input className="in" onChange={(e) => setBatchName(e.target.value)} placeholder="VD: Chiều 18/12 – nút giao A" value={batchName} />
                </label>
                <span className="batch-upload-help">MP4 · Tối đa 2,5 GB/video</span>
              </div>

              {rows.length > 0 && (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <span className="muted-hint">
                      {rows.length} video · Giờ <b>HH:MM:SS (+07:00)</b>
                    </span>
                    {removableCount > 1 && (
                      <button className="btn btn-sm" disabled={busy || Boolean(createdBatchId)} onClick={clearPendingRows} type="button">
                        <Trash2 size={13} /> Xóa tất cả chưa tải ({removableCount})
                      </button>
                    )}
                  </div>
                  <div className="table-scroll batch-upload-scroll">
                    <table className="data-table batch-upload-table">
                    <thead>
                      <tr>
                        <th>Video</th>
                        <th>Mã camera</th>
                        <th>Giờ khung hình đầu</th>
                        <th>Nguồn giờ</th>
                        <th>Trạng thái</th>
                        <th>Hướng nhìn &amp; vùng theo dõi</th>
                        <th>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => {
                        const localDuplicate = rows.filter((item) => (
                          item.file.name === r.file.name && item.file.size === r.file.size
                        )).length > 1;
                        const sameBatchDuplicate = localDuplicate || r.duplicateSameBatch;
                        const oldBatch = r.duplicateOtherBatches?.[0];
                        return (
                        <tr className={sameBatchDuplicate ? "duplicate-file-row" : ""} key={r.id}>
                          <td data-label="Video">
                            <strong className="batch-file-name" title={r.file.name}>{r.file.name}</strong>
                            <span className="table-subtext">{(r.file.size / (1024 * 1024)).toFixed(1)} MB</span>
                            {sameBatchDuplicate && <span className="duplicate-file-error">Trùng tên và dung lượng trong đợt — hãy bỏ hoặc đổi tệp này.</span>}
                            {oldBatch && <span className="duplicate-file-warning">Đã có ở {oldBatch.batch_name || oldBatch.batch_id} · {oldBatch.camera_id}</span>}
                            {r.duplicateCheckError && <span className="duplicate-file-error">Không kiểm tra được trùng: {r.duplicateCheckError}</span>}
                          </td>
                          <td data-label="Mã camera">
                            <input
                              aria-label={`Mã camera cho ${r.file.name}`}
                              className="in"
                              disabled={busy || r.status === "done"}
                              list={`camera-options-${r.id}`}
                              onChange={(e) => updateRow(r.id, { cameraId: e.target.value })}
                              placeholder="Nhập mã, VD: Cam-1"
                              value={r.cameraId}
                            />
                            <datalist id={`camera-options-${r.id}`}>
                              {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name}</option>)}
                            </datalist>
                            {r.cameraId.trim() && (
                              <div className="cam-cfg-hint">
                              <span className={`cam-cfg-chip ${cameraConfigsMap[r.cameraId.trim()]?.view && cameraConfigsMap[r.cameraId.trim()].view !== "unknown" ? "ok" : "warn"}`}>
                                {labelView(cameraConfigsMap[r.cameraId.trim()]?.view)}
                                </span>
                              <span className={`cam-cfg-chip ${Array.isArray(cameraConfigsMap[r.cameraId.trim()]?.roi) && cameraConfigsMap[r.cameraId.trim()].roi.length >= 3 ? "ok" : "warn"}`}>
                                {Array.isArray(cameraConfigsMap[r.cameraId.trim()]?.roi) && cameraConfigsMap[r.cameraId.trim()].roi.length >= 3
                                  ? `Vùng theo dõi v${cameraConfigsMap[r.cameraId.trim()].version}`
                                    : "Chưa vẽ vùng theo dõi"}
                                </span>
                              </div>
                            )}
                          </td>
                          <td data-label="Giờ khung hình đầu">
                            <div className="datetime-sec-group">
                              <DateInput
                                className="datetime-date-in"
                                date={r.startDate}
                                dateText={r.startDateText ?? formatDateOnly(r.startDate)}
                                disabled={busy || r.status === "done"}
                                onDateChange={(date) => updateRow(r.id, { startDate: date, startDateText: formatDateOnly(date) })}
                                onTextChange={(dateText) => updateRow(r.id, { startDate: parseDateInputVn(dateText), startDateText: dateText })}
                              />
                              <input
                                aria-label="Giờ bắt đầu HH:MM:SS"
                                className={`in datetime-hms-in ${isValidHmsTime(r.startTime) ? "" : "in-error"}`}
                                disabled={busy || r.status === "done"}
                                maxLength={8}
                                onChange={(e) => updateRow(r.id, { startTime: normalizeTimeInput(e.target.value) })}
                                placeholder="13:09:35"
                                title="Định dạng HH:MM:SS, ví dụ 13:09:35"
                                type="text"
                                value={r.startTime}
                              />
                            </div>
                          </td>
                          <td data-label="Nguồn giờ">
                            <select
                              className="in batch-source-select"
                              disabled={busy || r.status === "done"}
                              onChange={(e) => updateRow(r.id, { source: e.target.value })}
                              title={r.source === "clock_on_frame" ? "Giờ đọc từ đồng hồ trên hình" : "Giờ ước lượng"}
                              value={r.source}
                            >
                              <option value="clock_on_frame">Trên hình</option>
                              <option value="estimated">Ước lượng</option>
                            </select>
                          </td>
                          <td data-label="Trạng thái">
                            {r.status === "failed" ? <span style={{ color: "#b42318", fontSize: 12.5 }}>{r.error}</span>
                              : r.status === "done" ? <span className="status-badge status-done">Đã tải 100%</span>
                                : r.status === "uploading" ? <span className="status-badge status-processing">Đang tải {r.progress}%</span>
                                  : <span className="muted-hint">Sẵn sàng</span>}
                          </td>
                          <td data-label="Hướng nhìn & vùng theo dõi">
                            <span className="cam-cfg-chip">{labelView(r.localView || cameraConfigsMap[r.cameraId.trim()]?.view)}</span>
                            <button className="btn btn-sm batch-roi-button" disabled={busy || r.status === "done"} onClick={() => openLocalRoi(r)} type="button">
                              {r.localRoi?.length ? `Vùng theo dõi: ${r.localRoi.length} điểm` : "Vẽ vùng theo dõi"}
                            </button>
                          </td>
                          <td data-label="Thao tác">
                            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                              <button aria-label={`Xem thử ${r.file.name}`} className="icon-button batch-action-button" onClick={() => r.status === "done" && r.uploadedVideoId ? onOpenVideo(r.uploadedVideoId) : setPreviewRowId(r.id)} title={r.status === "done" ? "Xem video đã tải lên" : "Xem thử"} type="button">
                                <Eye size={15} />
                              </button>
                              {r.status !== "done" && (
                                <button aria-label={`Xóa video ${r.file.name}`} className="icon-button icon-button-danger batch-action-button" disabled={busy || Boolean(createdBatchId)} onClick={() => removeRow(r.id)} title="Xóa video đã chọn nhầm" type="button">
                                  <Trash2 size={15} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                    </table>
                  </div>
                </>
              )}

            </div>
          </section>

          <section className="batch-create-section">
            <div className="batch-section-heading">
              <h3>Sơ đồ đường</h3>
              <div className="batch-topology-actions">
                <label className="batch-site-field">
                  <span className="lbl">Mã khu vực</span>
                  <input
                    className="in"
                    list="batch-site-options"
                    onChange={(e) => { siteTouched.current = true; setSiteId(e.target.value); }}
                    placeholder="Chọn hoặc gõ site"
                    value={siteId}
                  />
                  <datalist id="batch-site-options">
                    {sites.map((site) => <option key={site} value={site} />)}
                  </datalist>
                </label>
                <button className="btn btn-sm" disabled={cameras.length < 2} onClick={addTopologyRoute} type="button"><Plus size={13} /> Thêm đường</button>
                <button className="btn pri btn-sm" disabled={topologySaving || !siteId.trim()} onClick={async () => {
                  try {
                    await persistTopology();
                    onNotify(`Đã lưu sơ đồ đường cho ${siteId.trim()}.`);
                  } catch (error) {
                    onNotify(error.message, true);
                  }
                }} type="button">{topologySaving ? "Đang lưu…" : "Lưu sơ đồ đường"}</button>
              </div>
            </div>
            {topologyRoutes.length ? (
              <div className="batch-route-list">
                {topologyRoutes.map((route, index) => (
                  <div className="batch-route-row" key={`route-${index}`}>
                    <select className="in" aria-label="Từ camera" onChange={(e) => setTopologyRoutes((current) => current.map((item, i) => i === index ? { ...item, from: e.target.value } : item))} value={route.from}>
                      {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_id}</option>)}
                    </select>
                    <span aria-hidden="true">→</span>
                    <select className="in" aria-label="Tới camera" onChange={(e) => setTopologyRoutes((current) => current.map((item, i) => i === index ? { ...item, to: e.target.value } : item))} value={route.to}>
                      {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_id}</option>)}
                    </select>
                    <label><span className="muted-hint">Sớm nhất (s)</span><input className="in" onChange={(e) => setTopologyRoutes((current) => current.map((item, i) => i === index ? { ...item, min_s: e.target.value } : item))} step="any" type="number" value={route.min_s} /></label>
                    <label><span className="muted-hint">Muộn nhất (s)</span><input className="in" onChange={(e) => setTopologyRoutes((current) => current.map((item, i) => i === index ? { ...item, max_s: e.target.value } : item))} step="any" type="number" value={route.max_s} /></label>
                    <button aria-label={`Xóa tuyến ${route.from} đến ${route.to}`} className="icon-button icon-button-danger" onClick={() => setTopologyRoutes((current) => current.filter((_, i) => i !== index))} type="button"><X size={15} /></button>
                  </div>
                ))}
              </div>
            ) : <p className="muted-hint" style={{ margin: 0 }}>Chưa có tuyến · Mặc định: -3 đến 20 giây.</p>}
            <div>
              <strong className="batch-subheading">Cặp camera nhìn chung một đoạn đường</strong>
              <p className="muted-hint" style={{ margin: "4px 0 8px" }}>Chọn cặp camera cùng nhìn thấy một đoạn đường.</p>
              <div className="batch-overlap-pairs">
                {cameras.flatMap((camera, index) => cameras.slice(index + 1).map((other) => {
                  const key = [camera.cam_id, other.cam_id].sort().join("\0");
                  const checked = overlapPairs.some(([a, b]) => [a, b].sort().join("\0") === key);
                  return <label className="cam-check-item" key={key}><input checked={checked} onChange={() => toggleOverlapPair(camera.cam_id, other.cam_id)} type="checkbox" /><span>{camera.cam_id} ↔ {other.cam_id}</span></label>;
                }))}
                {!cameras.length && <span className="muted-hint">Thêm camera trước khi cấu hình cặp nhìn chung.</span>}
              </div>
            </div>
          </section>

          <section className="batch-create-section">
            <div className="batch-section-heading"><h3>Thông số</h3></div>
            <div className="batch-settings-grid">
              <label><span className="lbl">Khoảng lệch tối đa (giây)</span><input className="in" max="600" min="1" onChange={(e) => setSettingsDraft((current) => ({ ...current, max_gap_s: Number(e.target.value) }))} type="number" value={settingsDraft.max_gap_s} /></label>
              <label><span className="lbl">Loại xe khi ghép</span><select className="in" onChange={(e) => setSettingsDraft((current) => ({ ...current, type_mode: e.target.value }))} value={settingsDraft.type_mode}><option value="coarse">Chỉ phân biệt 2 bánh và 4 bánh</option><option value="strict">Khớp chính xác loại</option><option value="off">Tắt lọc loại xe</option></select></label>
              <label><span className="lbl">Cùng hướng · Tự ghép</span><input className="in" max="1" min="0" onChange={(e) => setSettingsDraft((current) => ({ ...current, same_view_thr_auto: Number(e.target.value) }))} step="0.01" type="number" value={settingsDraft.same_view_thr_auto} /></label>
              <label><span className="lbl">Cùng hướng · Ứng viên</span><input className="in" max="1" min="0" onChange={(e) => setSettingsDraft((current) => ({ ...current, same_view_thr_candidate: Number(e.target.value) }))} step="0.01" type="number" value={settingsDraft.same_view_thr_candidate} /></label>
              <label><span className="lbl">Khác hướng · Tự ghép</span><input className="in" max="1" min="0" onChange={(e) => setSettingsDraft((current) => ({ ...current, cross_view_thr_auto: Number(e.target.value) }))} step="0.01" type="number" value={settingsDraft.cross_view_thr_auto} /></label>
              <label><span className="lbl">Khác hướng · Ứng viên</span><input className="in" max="1" min="0" onChange={(e) => setSettingsDraft((current) => ({ ...current, cross_view_thr_candidate: Number(e.target.value) }))} step="0.01" type="number" value={settingsDraft.cross_view_thr_candidate} /></label>
            </div>
            <details className="batch-advanced-settings">
              <summary>Nâng cao</summary>
              <div className="batch-settings-grid">
                <label><span className="lbl">Chế độ ghép</span><select className="in" onChange={(e) => setSettingsDraft((current) => ({ ...current, mode: e.target.value }))} value={settingsDraft.mode}><option value="hybrid">Kết hợp 2 mô hình (khuyên dùng)</option><option value="single">Chỉ dùng 1 mô hình</option></select></label>
                <label className="cam-check-item"><input checked={Boolean(settingsDraft.mutual_enabled)} onChange={(e) => setSettingsDraft((current) => ({ ...current, mutual_enabled: e.target.checked }))} type="checkbox" /><span>Chỉ ghép khi hai xe chọn nhau</span></label>
                <label className="cam-check-item"><input checked={Boolean(settingsDraft.plate_enabled)} onChange={(e) => setSettingsDraft((current) => ({ ...current, plate_enabled: e.target.checked }))} type="checkbox" /><span>Ưu tiên ghép bằng biển số</span></label>
              </div>
            </details>
            <div className="batch-readonly-settings"><strong><LockKeyhole size={14} /> Thông số máy xử lý (chỉ đọc)</strong><span>Model nhận diện · Model Re-ID · imgsz 960 · conf 0.1 · Chỉ chạy N giây đầu · Đọc biển số ≥ 40 px · Màu xe · Re-ID · Vẽ video kết quả · OCR chạy trên GPU. Các giá trị này do máy xử lý giữ cố định.</span></div>
            <button className="btn btn-sm" onClick={saveBatchMatchSettings} type="button">Lưu thông số ghép</button>
          </section>

          <section className="batch-create-section">
            <div className="batch-section-heading"><h3>Kiểm tra &amp; gửi xử lý</h3><span className="muted-hint">{rows.length} video đã chọn</span></div>
            <div style={{ display: "grid", gap: 12 }}>
              {validation.errors.length > 0 && <div className="inline-error"><AlertTriangle size={15} /> {validation.errors.join(" · ")}</div>}
              {validation.warnings.length > 0 && <div className="inline-warn"><AlertTriangle size={15} /> {validation.warnings.join(" · ")}</div>}
              {!validation.errors.length && !validation.warnings.length && (
                <div className="inline-ok"><CheckCircle2 size={15} /> Video, thời gian và phân công camera hợp lệ.</div>
              )}
              <div className="table-scroll">
                <table className="data-table batch-review-table">
                  <thead><tr><th>Video</th><th>Camera</th><th>Hướng nhìn &amp; vùng theo dõi</th><th>Giờ bắt đầu (+07:00)</th><th>Nguồn giờ</th><th>Thao tác</th></tr></thead>
                  <tbody>{rows.map((row) => {
                    const config = cameraConfigsMap[row.cameraId];
                    return (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.file.name}</strong>
                          {row.duplicateOtherBatches?.[0] && (
                            <span className="duplicate-file-warning">
                              Đã có ở {row.duplicateOtherBatches[0].batch_name || row.duplicateOtherBatches[0].batch_id}
                            </span>
                          )}
                        </td>
                        <td>{row.cameraId.trim() || "Chưa gán"}</td>
                        <td>{labelView(config?.view)}<span className="table-subtext">{Array.isArray(config?.roi) && config.roi.length >= 3 ? `Vùng theo dõi v${config.version}` : "Toàn khung"}</span></td>
                        <td>{row.startDateText ?? formatDateOnly(row.startDate)} {row.startTime}</td>
                        <td>{row.source === "clock_on_frame" ? "Đồng hồ trên hình" : "Tự ước lượng"}</td>
                        <td><button className="btn btn-sm" onClick={() => setPreviewRowId(row.id)} type="button"><Eye size={13} /> Xem thử</button></td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            </div>
          </section>

          <section className="batch-create-section">
            <div className="batch-section-heading"><h3>Tải lên</h3><span className="muted-hint">Tự chốt khi tải đủ.</span></div>
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gap: 8 }}>
                {rows.map((row) => (
                  <div className="upload-step-row" key={row.id}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong>{row.cameraId.trim()} · {row.file.name}</strong>
                      {row.duplicateOtherBatches?.[0] && (
                        <span className="duplicate-file-warning">
                          Đã có ở {row.duplicateOtherBatches[0].batch_name || row.duplicateOtherBatches[0].batch_id}
                        </span>
                      )}
                      <div className="muted-hint">{row.startDateText ?? formatDateOnly(row.startDate)} {row.startTime} (+07:00) · {(row.file.size / (1024 * 1024)).toFixed(1)} MB</div>
                      <div className="upload-bar-track"><i style={{ width: `${row.progress}%` }} /></div>
                      {row.error && <div style={{ color: "#b42318", fontSize: 12.5 }}>{row.error}</div>}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <strong>{row.progress}%</strong>
                      <button className="btn btn-sm" onClick={() => row.status === "done" && row.uploadedVideoId ? onOpenVideo(row.uploadedVideoId) : setPreviewRowId(row.id)} type="button">
                        <Eye size={13} /> {row.status === "done" && row.uploadedVideoId ? "Xem trên server" : "Xem thử"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                {busy
                  ? <button className="btn btn-danger" onClick={() => abortRef.current?.abort()} type="button"><X size={14} /> Hủy tải lên</button>
                  : <button className="btn pri" disabled={!validation.isValid} onClick={submitBatchAndUpload} type="button"><Upload size={14} /> Xác nhận tải lên &amp; chốt đợt</button>}
              </div>
            </div>
          </section>
        </section>
      )}

      {batches.length ? (
        <section className="card table-scroll">
          <table className="data-table stack-table batch-table">
            <thead>
              <tr>
                <th className="nowrap">Tên đợt / Mã đợt</th>
                <th className="nowrap">Video</th>
                <th className="nowrap">Trạng thái</th>
                <th className="nowrap">Ngày tạo</th>
                <th className="nowrap">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.batch_id}>
                  <td className="stack-title">
                    <button className="table-link" disabled={locked} onClick={() => openBatchDetail(b.batch_id, true)} type="button">
                      {b.name || b.batch_id}
                    </button>
                    <span className="table-subtext">{b.batch_id}</span>
                  </td>
                  <td data-label="Video">{b.done_jobs || 0}/{b.uploaded_jobs || 0} (kế hoạch {b.total_jobs || 0})</td>
                  <td data-label="Trạng thái"><StatusBadge status={b.match_status} /></td>
                  <td data-label="Ngày tạo">{formatDate(b.created_at)}</td>
                  <td className="stack-actions">
                    <div className="batch-row-actions">
                      <button className="btn btn-sm" disabled={locked} onClick={() => openBatchDetail(b.batch_id, true)} type="button">
                        {!isBatchSealed(b) && b.uploaded_jobs < b.total_jobs ? "Tải tiếp video" : "Xem tiến độ"}
                      </button>
                      <button
                        aria-label="Xóa đợt"
                        className="icon-button icon-button-danger"
                        disabled={locked || b.batch_id === createdBatchId}
                        onClick={() => handleDeleteBatch(b)}
                        type="button"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <EmptyState description="Bấm 'Tạo đợt mới' để tải video camera lên hệ thống." icon={FileVideo2} title="Chưa có đợt video" />
      )}

      {selectedBatch && (
        <section className="card batch-detail" ref={detailPanel}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div>
              <span className="panel-kicker">TIẾN ĐỘ ĐỢT · {selectedBatch.batch_id}</span>
              <h2 style={{ margin: 0 }}>{selectedBatch.name || selectedBatch.batch_id}</h2>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!isBatchSealed(selectedBatch) && (
                <button
                  className="btn btn-sm"
                  disabled={locked || createdBatchId === selectedBatch.batch_id || (selectedBatch.jobs?.length || 0) < (selectedBatch.total_jobs || 0)}
                  onClick={handleSealSelectedBatch}
                  type="button"
                >
                  <Check size={13} /> {sealing ? "Đang chốt…" : "Chốt đợt"}
                </button>
              )}
              <button
                className="btn pri btn-sm"
                disabled={locked || !isBatchSealed(selectedBatch) || selectedBatch.jobs.some((j) => j.status !== "done")}
                onClick={async () => {
                  setMatching(true);
                  try {
                    await runBatchMatch(selectedBatch.batch_id, matchSettings || { mode: "hybrid" });
                    onNotify("Đã chạy ghép đa camera cho đợt.");
                    await Promise.all([openBatchDetail(selectedBatch.batch_id), onRefreshGlobal()]);
                  } catch (err) {
                    onNotify(err.message, true);
                  } finally {
                    setMatching(false);
                  }
                }}
                type="button"
              >
                <Sparkles size={13} /> Chạy ghép đa camera
              </button>
              <button className="btn btn-sm" disabled={locked} onClick={() => onOpenReview(selectedBatch.batch_id)} type="button">
                Mở Duyệt ghép
              </button>
            </div>
          </div>

          {!isBatchSealed(selectedBatch) && selectedBatch.jobs.length < selectedBatch.total_jobs && (
            wizardOpen
              ? <span className="muted-hint">Đóng biểu mẫu tạo đợt ở trên để tải tiếp video tại đây.</span>
              : <ResumeBatch key={"upload-" + selectedBatch.batch_id} batch={selectedBatch} cameras={cameras}
                  onNotify={onNotify} onBusy={setResuming}
                  onRefresh={() => Promise.all([openBatchDetail(selectedBatch.batch_id), onRefreshGlobal()])} />
          )}

          {(selectedBatch.jobs?.some((job) => job.start_time_source === "estimated") || !selectedBatch.topology_version_id) && (
            <div className="inline-warn">
              <AlertTriangle size={15} />
              <span>
                {selectedBatch.jobs?.some((job) => job.start_time_source === "estimated") ? "Có video dùng giờ ước lượng. " : ""}
                {!selectedBatch.topology_version_id ? "Đợt chưa gắn phiên bản đường đi giữa các camera." : ""}
              </span>
            </div>
          )}

          {selectedBatch.jobs?.length ? (
            <div className="table-scroll">
              <table className="data-table stack-table">
                <thead>
                  <tr>
                    <th className="nowrap">Video</th>
                    <th className="nowrap">Camera</th>
                    <th>Giờ bắt đầu (+07:00)</th>
                    <th className="nowrap">Trạng thái</th>
                    <th className="nowrap">Tiến độ</th>
                    <th className="nowrap">Lỗi</th>
                    <th className="nowrap">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedBatch.jobs.map((j) => (
                    <tr key={j.job_id}>
                      <td className="stack-title">
                        <button className="table-link" onClick={() => onOpenVideo(j.video_id)} title={j.video_id} type="button">
                          <Video size={13} /> {j.original_filename || j.video_id}
                        </button>
                        {j.original_filename && <span className="table-subtext">{j.video_id}</span>}
                      </td>
                      <td data-label="Camera">{j.camera_id}</td>
                      <td data-label="Giờ bắt đầu">
                        <div>
                          {formatDateTimeSeconds(j.start_time)}
                          {j.start_time_source === "estimated" && <span className="table-subtext">Giờ ước tính</span>}
                        </div>
                      </td>
                      <td data-label="Trạng thái"><StatusBadge status={j.status} /></td>
                      <td data-label="Tiến độ">{j.progress ?? 0}%</td>
                      <td data-label="Lỗi">{j.error_message || "—"}</td>
                      <td className="stack-actions">
                        <button className="btn btn-sm" onClick={() => handleInspectJob(j.job_id)} type="button">
                          <RefreshCw size={12} /> Kiểm tra video
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ margin: 0, color: "#5b6672" }}>Đợt này chưa có video nào.</p>
          )}

          {inspectedJob && inspectedJob.batch_id === selectedBatch.batch_id && (
            <div className="inline-ok">
              <CheckCircle2 size={15} />
              <span>
                Video <b>{inspectedJob.job_id}</b> ({inspectedJob.camera_id}): trạng thái <b>{labelStatus(inspectedJob.status)}</b> · {inspectedJob.progress ?? 0}%
              </span>
            </div>
          )}

          {history?.error ? (
            <div className="inline-error">{history.error}
              <button className="btn btn-sm" onClick={() => openBatchDetail(selectedBatch.batch_id)}>Thử lại</button>
            </div>
          ) : history ? (
            <MatchRunHistory key={"history-" + selectedBatch.batch_id} runs={history.data || []} details={history.tracklets || {}} />
          ) : <span className="muted-hint">Đang tải lịch sử ghép…</span>}
        </section>
      )}

      {previewRow && (
        <div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setPreviewRowId(null);
        }}>
          <section aria-modal="true" className="modal modal-wide" role="dialog">
            <div className="modal-heading">
              <div>
                <h2>Xem trước video: {previewRow.file.name}</h2>
                <span className="muted-hint">
                  {(previewRow.file.size / (1024 * 1024)).toFixed(1)} MB · Đọc đồng hồ ở frame đầu rồi nhập giờ chính xác.
                </span>
              </div>
              <button aria-label="Đóng xem trước" className="icon-button" onClick={() => setPreviewRowId(null)} type="button">
                <X size={18} />
              </button>
            </div>
            <div className={`batch-local-video-stage ${roiRowId === previewRow.id ? "drawing" : ""}`} onClick={roiRowId === previewRow.id ? handleLocalRoiClick : undefined} onContextMenu={roiRowId === previewRow.id ? (event) => {
              event.preventDefault();
              setRoiDraftPoints((points) => points.slice(0, -1));
            } : undefined}>
              <video
                className="video-player"
                controls
                key={previewRow.previewUrl}
                onLoadedMetadata={(event) => {
                  if (roiRowId !== previewRow.id) return;
                  const video = event.currentTarget;
                  setRoiVideoDims({ width: video.videoWidth, height: video.videoHeight });
                  video.currentTime = 0;
                  video.pause();
                }}
                playsInline
                ref={roiRowId === previewRow.id ? roiVideoRef : undefined}
                src={previewRow.previewUrl}
              >
                Trình duyệt không hỗ trợ phát video này.
              </video>
              {roiRowId === previewRow.id && roiVideoDims && roiDraftPoints.length > 0 && (
                <svg className="batch-local-roi-svg" viewBox={`0 0 ${roiVideoDims.width} ${roiVideoDims.height}`} preserveAspectRatio="none">
                  {roiDraftPoints.length >= 3
                    ? <polygon points={roiDraftPoints.map((point) => point.join(",")).join(" ")} />
                    : <polyline points={roiDraftPoints.map((point) => point.join(",")).join(" ")} />}
                  {roiDraftPoints.map(([x, y], index) => <g key={`${x}-${y}-${index}`}><circle cx={x} cy={y} r={Math.max(5, roiVideoDims.width * 0.005)} /><text x={x + 12} y={y - 10}>{index + 1}</text></g>)}
                </svg>
              )}
            </div>
            {roiRowId === previewRow.id && (
              <div className="inline-warn">
                Vẽ vùng theo dõi trên khung hình đầu: bấm chuột trái để thêm đỉnh, chuột phải để bỏ đỉnh cuối ({roiDraftPoints.length} điểm).
              </div>
            )}
            <div className="preview-edit-bar">
              <label>
                <span className="lbl">Gán Camera</span>
                <input
                  aria-label="Mã camera"
                  className="in"
                  disabled={busy || previewRow.status === "done"}
                  list={`camera-preview-options-${previewRow.id}`}
                  onChange={(event) => updateRow(previewRow.id, { cameraId: event.target.value })}
                  placeholder="Nhập mã, VD: Cam-1"
                  value={previewRow.cameraId}
                />
                <datalist id={`camera-preview-options-${previewRow.id}`}>
                  {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name}</option>)}
                </datalist>
              </label>
              <label>
                <span className="lbl">Ngày quay (ngày/tháng/năm)</span>
                <DateInput
                  date={previewRow.startDate}
                  dateText={previewRow.startDateText ?? formatDateOnly(previewRow.startDate)}
                  disabled={busy || previewRow.status === "done"}
                  onDateChange={(date) => updateRow(previewRow.id, { startDate: date, startDateText: formatDateOnly(date) })}
                  onTextChange={(dateText) => updateRow(previewRow.id, { startDate: parseDateInputVn(dateText), startDateText: dateText })}
                />
              </label>
              <label>
                <span className="lbl">Giờ:Phút:Giây (khung hình đầu)</span>
                <input
                  className={`in datetime-hms-in ${isValidHmsTime(previewRow.startTime) ? "" : "in-error"}`}
                  disabled={busy || previewRow.status === "done"}
                  maxLength={8}
                  onChange={(event) => updateRow(previewRow.id, { startTime: normalizeTimeInput(event.target.value) })}
                  placeholder="13:09:35"
                  type="text"
                  value={previewRow.startTime}
                />
              </label>
              {roiRowId === previewRow.id && (
                <>
                  <label>
                    <span className="lbl">Hướng nhìn</span>
                    <select className="in" onChange={(event) => setRoiViewDraft(event.target.value)} value={roiViewDraft}>
                      <option value="front">Đầu xe</option><option value="rear">Đuôi xe</option><option value="unknown">Chưa rõ</option>
                    </select>
                  </label>
                  <div className="batch-roi-edit-actions">
                    <button className="btn btn-sm" disabled={!roiDraftPoints.length} onClick={() => setRoiDraftPoints((points) => points.slice(0, -1))} type="button">Bỏ điểm cuối</button>
                    <button className="btn btn-sm" onClick={() => setRoiDraftPoints([])} type="button">Xóa vùng theo dõi</button>
                    <button className="btn pri btn-sm" disabled={!roiVideoDims || (roiDraftPoints.length > 0 && roiDraftPoints.length < 3)} onClick={saveLocalRoiToCamera} type="button">Lưu vùng theo dõi vào camera</button>
                  </div>
                </>
              )}
            </div>
            <div className="modal-actions" style={{ marginTop: 14 }}>
              {previewRow.status !== "done" && !createdBatchId && (
                <button className="btn btn-danger" disabled={busy} onClick={() => removeRow(previewRow.id)} type="button">
                  <Trash2 size={14} /> Xóa video này (chọn nhầm)
                </button>
              )}
              <button className="btn pri" onClick={closePreview} type="button">Đóng xem trước</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

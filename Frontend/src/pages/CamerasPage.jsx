import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Camera, Check, Eye, LoaderCircle, Plus, Radio, RefreshCw, Trash2, Upload } from "lucide-react";
import {
  createCamera,
  createCameraConfig,
  deleteCamera,
  getBatchDetails,
  getVideoFirstFrame,
  getVideoStreamUrl,
  listCameraConfigs,
  listTopologies,
  resolveApiUrl,
  saveTopology,
} from "../api.js";
import { EmptyState, StatusBadge } from "../components/SharedUI.jsx";
import { FALLBACK_SITE, knownSites } from "../lib/sites.js";
import { formatDate } from "../lib/format.js";
import { labelView } from "../lib/labels.js";

function scaleConfigPoints(config, dimensions) {
  if (!config || !Array.isArray(config.roi) || !config.roi.length) return [];
  const sourceWidth = Number(config.frame_width);
  const sourceHeight = Number(config.frame_height);
  if (!dimensions || !(sourceWidth > 0) || !(sourceHeight > 0)) {
    return config.roi.map(([x, y]) => [Math.round(Number(x) || 0), Math.round(Number(y) || 0)]);
  }
  return config.roi.map(([x, y]) => [
    Math.round(Math.max(0, Math.min(dimensions.width, (Number(x) / sourceWidth) * dimensions.width))),
    Math.round(Math.max(0, Math.min(dimensions.height, (Number(y) / sourceHeight) * dimensions.height))),
  ]);
}

function pointsMatch(left, right) {
  return left.length === right.length
    && left.every((point, index) => Math.abs(point[0] - right[index][0]) <= 1 && Math.abs(point[1] - right[index][1]) <= 1);
}

function pairKey(from, to) {
  return [String(from || ""), String(to || "")].sort().join("\u0000");
}

function captureVideoFrame(videoUrl, registerCancel) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let settled = false;
    const timeout = window.setTimeout(() => finish(new Error("Hết thời gian chờ tải video mẫu.")), 20000);

    function finish(error, blob) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("error", onVideoError);
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (error) reject(error);
      else resolve(blob);
    }

    function onLoadedData() {
      try {
        if (!video.videoWidth || !video.videoHeight) {
          throw new Error("Luồng video không cung cấp kích thước khung hình.");
        }
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Trình duyệt không thể tạo canvas để đọc khung hình.");
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (!blob) {
            finish(new Error("Trình duyệt không thể tạo ảnh từ khung hình video."));
            return;
          }
          finish(null, blob);
        }, "image/jpeg", 0.92);
      } catch (error) {
        finish(new Error(`Không thể đọc khung hình từ luồng video: ${error.message}`));
      }
    }

    function onVideoError() {
      finish(new Error("Không phát được luồng video mẫu trong trình duyệt."));
    }

    registerCancel(() => finish(new DOMException("Đã hủy tải khung hình.", "AbortError")));
    video.addEventListener("loadeddata", onLoadedData, { once: true });
    video.addEventListener("error", onVideoError, { once: true });
    video.src = videoUrl;
    video.load();
  });
}

export default function CamerasPage({ cameras, batches, onRefreshGlobal, onAskConfirm, onNotify }) {
  const [camForm, setCamForm] = useState({ cam_id: "", cam_name: "", location: "" });
  const [showAdd, setShowAdd] = useState(false);

  // ROI & view state
  const [selectedCam, setSelectedCam] = useState(() => cameras[0]?.cam_id || "");
  const [sampleBatchId, setSampleBatchId] = useState(() => batches[0]?.batch_id || "");
  const [sampleJobs, setSampleJobs] = useState([]);
  const [sampleJobsLoading, setSampleJobsLoading] = useState(false);
  const [sampleBatchError, setSampleBatchError] = useState("");
  const [sampleVideoId, setSampleVideoId] = useState("");
  const [frameUrl, setFrameUrl] = useState("");
  const [frameLoading, setFrameLoading] = useState(false);
  const [frameError, setFrameError] = useState("");
  const [frameDims, setFrameDims] = useState(null);
  const [roiPoints, setRoiPoints] = useState([]);
  const [view, setView] = useState("unknown");
  const [configs, setConfigs] = useState([]);
  const [viewingConfigId, setViewingConfigId] = useState(null);
  const [isDirty, setIsDirty] = useState(false);
  const [configsLoading, setConfigsLoading] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [activatingId, setActivatingId] = useState(null);
  const [refreshingBatches, setRefreshingBatches] = useState(false);
  const imgRef = useRef(null);

  // Topology state
  const sites = useMemo(() => knownSites(batches, cameras), [batches, cameras]);
  // The route map shown is the one of the batch being viewed.
  const viewedSite = batches.find((batch) => batch.batch_id === sampleBatchId)?.site_id || sites[0] || FALLBACK_SITE;
  const [siteId, setSiteId] = useState(viewedSite);
  const [routes, setRoutes] = useState([]);
  const [topologyError, setTopologyError] = useState("");
  const [savingTopo, setSavingTopo] = useState(false);

  const visibleCameras = useMemo(() => {
    if (!sampleBatchId) return cameras;
    if (sampleJobsLoading || sampleBatchError) return [];
    const cameraIds = new Set(sampleJobs.map((job) => job.camera_id).filter(Boolean));
    return cameras.filter((camera) => cameraIds.has(camera.cam_id));
  }, [cameras, sampleBatchError, sampleBatchId, sampleJobs, sampleJobsLoading]);

  useEffect(() => {
    if (!selectedCam && cameras[0]?.cam_id) setSelectedCam(cameras[0].cam_id);
  }, [cameras, selectedCam]);

  useEffect(() => {
    setSiteId(viewedSite);
  }, [viewedSite]);

  useEffect(() => {
    if (batches.length && !batches.some((batch) => batch.batch_id === sampleBatchId)) {
      setSampleBatchId(batches[0].batch_id);
    } else if (!batches.length && sampleBatchId) {
      setSampleBatchId("");
    }
  }, [batches, sampleBatchId]);

  const applyConfigToCanvas = useCallback((config, dimensions = null) => {
    if (!config) {
      setViewingConfigId(null);
      setRoiPoints([]);
      setView("unknown");
      setIsDirty(false);
      return;
    }
    setViewingConfigId(config.id);
    setView(config.view || "unknown");
    setRoiPoints(scaleConfigPoints(config, dimensions));
    setIsDirty(false);
  }, []);

  const loadConfigsForCam = useCallback(async (cameraId) => {
    if (!cameraId) {
      setConfigs([]);
      return [];
    }
    setConfigsLoading(true);
    try {
      const response = await listCameraConfigs(cameraId);
      const list = response.data || [];
      setConfigs(list);
      return list;
    } catch (error) {
      setConfigs([]);
      onNotify(error.message, true);
      return [];
    } finally {
      setConfigsLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (!selectedCam) return undefined;
    let active = true;
    setRoiPoints([]);
    setIsDirty(false);
    setViewingConfigId(null);
    loadConfigsForCam(selectedCam).then((list) => {
      if (!active) return;
      const config = list.find((item) => item.is_active) || list[0] || null;
      applyConfigToCanvas(config);
    });
    return () => { active = false; };
  }, [selectedCam, loadConfigsForCam, applyConfigToCanvas]);

  useEffect(() => {
    if (!frameDims || isDirty) return;
    const config = configs.find((item) => item.id === viewingConfigId)
      || configs.find((item) => item.is_active)
      || configs[0]
      || null;
    if (config) {
      setViewingConfigId(config.id);
      setView(config.view || "unknown");
      setRoiPoints(scaleConfigPoints(config, frameDims));
    }
  }, [frameDims, configs, viewingConfigId, isDirty]);

  useEffect(() => {
    if (!sampleBatchId) {
      setSampleJobs([]);
      setSampleJobsLoading(false);
      setSampleBatchError("");
      return undefined;
    }
    let active = true;
    setSampleJobs([]);
    setSampleVideoId("");
    setSampleJobsLoading(true);
    setSampleBatchError("");
    getBatchDetails(sampleBatchId)
      .then((res) => {
        if (!active) return;
        const jobs = res.jobs || [];
        setSampleJobs(jobs);
      })
      .catch((error) => {
        if (active) {
          setSampleJobs([]);
          setSampleVideoId("");
          setSampleBatchError(error.message || "Không tải được video của đợt này.");
        }
      })
      .finally(() => {
        if (active) setSampleJobsLoading(false);
      });
    return () => { active = false; };
  }, [sampleBatchId]);

  useEffect(() => {
    if (sampleJobsLoading || !sampleBatchId) {
      setSampleVideoId("");
      return;
    }
    const matchingJob = sampleJobs.find((job) => job.camera_id === selectedCam) || sampleJobs[0];
    setSampleVideoId(matchingJob?.video_id || "");
  }, [sampleBatchId, sampleJobs, sampleJobsLoading, selectedCam]);

  useEffect(() => {
    if (visibleCameras.length && !visibleCameras.some((camera) => camera.cam_id === selectedCam)) {
      setSelectedCam(visibleCameras[0].cam_id);
    }
  }, [selectedCam, visibleCameras]);

  useEffect(() => {
    if (!sampleVideoId) {
      setFrameUrl("");
      setFrameDims(null);
      setFrameError("");
      setFrameLoading(false);
      return undefined;
    }
    let active = true;
    let url = "";
    let cancelCapture = null;
    setFrameLoading(true);
    setFrameError("");
    setFrameUrl("");
    setFrameDims(null);
    getVideoFirstFrame(sampleVideoId)
      .then((u) => {
        if (!active) { URL.revokeObjectURL(u); return; }
        url = u;
        setFrameUrl(u);
      })
      .catch(async (error) => {
        if (!active) return;
        if (error.status === 404) {
          setFrameError("Video mẫu không còn trên máy chủ. Hãy chọn video khác.");
          return;
        }
        try {
          const stream = await getVideoStreamUrl(sampleVideoId);
          if (!active) return;
          const streamUrl = resolveApiUrl(stream.stream_url);
          if (!streamUrl) throw new Error("Máy chủ không trả về đường dẫn video mẫu.");
          const blob = await captureVideoFrame(streamUrl, (cancel) => {
            cancelCapture = cancel;
          });
          if (!active) return;
          url = URL.createObjectURL(blob);
          setFrameUrl(url);
        } catch (fallbackError) {
          if (active && fallbackError.name !== "AbortError") {
            const reason = error.status === 503
              ? "Máy chủ không trích được ảnh bằng ffmpeg."
              : error.message || "API khung hình đầu không phản hồi.";
            setFrameError(`${reason} Không thể lấy ảnh dự phòng từ luồng video: ${fallbackError.message}`);
          }
        }
      })
      .finally(() => {
        if (active) setFrameLoading(false);
      });
    return () => {
      active = false;
      cancelCapture?.();
      if (url) URL.revokeObjectURL(url);
    };
  }, [sampleVideoId]);

  async function handleRefreshBatches() {
    setRefreshingBatches(true);
    try {
      await onRefreshGlobal();
    } catch (error) {
      setSampleBatchError(error.message || "Không thể tải lại danh sách đợt video.");
    } finally {
      setRefreshingBatches(false);
    }
  }

  const loadTopo = useCallback(async () => {
    if (!siteId.trim()) return;
    setTopologyError("");
    try {
      const res = await listTopologies(siteId.trim());
      const active = (res.data || []).find((t) => t.is_active) || res.data?.[0];
      if (active) {
        const overlapSet = new Set((active.overlap || []).map(([a, b]) => pairKey(a, b)));
        setRoutes(
          (active.routes || []).map((r) => ({
            from: r.from || r.source || "",
            to: r.to || r.target || "",
            min_s: r.min_s ?? 0,
            max_s: r.max_s ?? 30,
            overlap: overlapSet.has(pairKey(r.from || r.source, r.to || r.target)),
          })),
        );
      } else {
        setRoutes([]);
      }
    } catch (error) {
      setRoutes([]);
      setTopologyError(error.message || "Không tải được Topology.");
    }
  }, [siteId]);

  useEffect(() => { loadTopo(); }, [loadTopo]);

  async function handleAddCam(e) {
    e.preventDefault();
    try {
      const cam_id = camForm.cam_id.trim();
      const cam_name = camForm.cam_name.trim();
      if (!cam_id || !cam_name) return onNotify("Nhập mã camera và tên hiển thị.", true);
      await createCamera({ cam_id, cam_name, location: camForm.location.trim() || "Chưa cập nhật" });
      onNotify(`Đã thêm camera ${camForm.cam_id}.`);
      setCamForm({ cam_id: "", cam_name: "", location: "" });
      setShowAdd(false);
      await onRefreshGlobal();
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  function handleDeleteCam(cam) {
    onAskConfirm({
      title: `Xóa camera ${cam.cam_id}?`,
      body: "Camera và dữ liệu liên quan có thể bị ảnh hưởng.",
      ok: "Xóa camera",
      danger: true,
      onOk: async () => {
        try {
          await deleteCamera(cam.cam_id);
          onNotify(`Đã xóa camera ${cam.cam_id}.`);
          await onRefreshGlobal();
        } catch (err) {
          onNotify(err.message, true);
        }
      },
    });
  }

  function handleRoiClick(e) {
    if (e.button !== 0 || !imgRef.current || !frameDims) return;
    const rect = imgRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(frameDims.width, ((e.clientX - rect.left) / rect.width) * frameDims.width));
    const y = Math.max(0, Math.min(frameDims.height, ((e.clientY - rect.top) / rect.height) * frameDims.height));
    setRoiPoints((p) => [...p, [Math.round(x), Math.round(y)]]);
    setIsDirty(true);
  }

  function handleRoiContextMenu(e) {
    e.preventDefault();
    setRoiPoints((points) => points.slice(0, -1));
    setIsDirty(true);
  }

  async function handleSaveConfig() {
    if (!selectedCam || !frameDims) {
      onNotify("Cần tải khung hình đầu của video để lấy kích thước khung hình trước khi lưu.", true);
      return;
    }
    if (roiPoints.length > 0 && roiPoints.length < 3) {
      onNotify("Vùng theo dõi (ROI) cần ít nhất 3 điểm (hoặc xóa hết để dùng toàn khung).", true);
      return;
    }
    const activeConfig = configs.find((config) => config.is_active);
    if (
      activeConfig
      && (activeConfig.view || "unknown") === view
      && pointsMatch(scaleConfigPoints(activeConfig, frameDims), roiPoints)
    ) {
      onNotify("Cấu hình giống phiên bản đang kích hoạt — chưa có thay đổi mới để lưu.", true);
      return;
    }
    setSavingConfig(true);
    try {
      const created = await createCameraConfig(selectedCam, {
        view,
        frame_width: frameDims.width,
        frame_height: frameDims.height,
        roi: roiPoints.length ? roiPoints : null,
      });
      const refreshed = await loadConfigsForCam(selectedCam);
      const nextActive = refreshed.find((config) => config.id === created?.config?.id)
        || refreshed.find((config) => config.is_active)
        || refreshed[0]
        || null;
      if (nextActive) applyConfigToCanvas(nextActive, frameDims);
      onNotify(`Đã lưu phiên bản ROI v${nextActive?.version || ""} (${labelView(view)}) cho ${selectedCam}.`);
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleActivateVersion(config) {
    if (!selectedCam || !config || activatingId !== null) return;
    setActivatingId(config.id);
    try {
      const created = await createCameraConfig(selectedCam, {
        view: config.view || "unknown",
        frame_width: Number(config.frame_width) || frameDims?.width || 1280,
        frame_height: Number(config.frame_height) || frameDims?.height || 720,
        roi: Array.isArray(config.roi) && config.roi.length ? config.roi : null,
      });
      const refreshed = await loadConfigsForCam(selectedCam);
      const nextActive = refreshed.find((item) => item.id === created?.config?.id)
        || refreshed.find((item) => item.is_active)
        || refreshed[0]
        || null;
      if (nextActive) applyConfigToCanvas(nextActive, frameDims);
      onNotify(`Đã kích hoạt cấu hình từ v${config.version} bằng phiên bản mới v${nextActive?.version || ""}.`);
    } catch (error) {
      onNotify(error.message, true);
    } finally {
      setActivatingId(null);
    }
  }

  function handleAddRoute() {
    const from = cameras[0]?.cam_id || "";
    const to = cameras.find((camera) => camera.cam_id !== from)?.cam_id || "";
    setRoutes((previous) => [...previous, { from, to, min_s: -3, max_s: 20, overlap: false }]);
  }

  async function handleSaveTopology() {
    if (!siteId.trim()) {
      onNotify("Vui lòng nhập Site ID trước khi lưu sơ đồ đường đi.", true);
      return;
    }
    const invalidRoute = routes.find((route) => {
      const min = Number(route.min_s);
      const max = Number(route.max_s);
      return !route.from || !route.to || route.from === route.to
        || !Number.isFinite(min) || !Number.isFinite(max) || min > max;
    });
    if (invalidRoute) {
      onNotify("Mỗi tuyến cần hai camera khác nhau và Sớm nhất không được lớn hơn Muộn nhất.", true);
      return;
    }
    const overlap = [];
    const seenPairs = new Set();
    routes.filter((route) => route.overlap).forEach((route) => {
      const key = pairKey(route.from, route.to);
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        overlap.push([route.from, route.to]);
      }
    });
    setSavingTopo(true);
    try {
      const payload = {
        routes: routes.map((r) => ({ from: r.from, to: r.to, min_s: Number(r.min_s), max_s: Number(r.max_s) })),
        overlap,
      };
      await saveTopology(siteId.trim(), payload);
      onNotify(`Đã lưu sơ đồ đường đi (Topology) cho ${siteId.trim()}.`);
      await loadTopo();
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSavingTopo(false);
    }
  }

  const selectedJob = sampleJobs.find((job) => job.video_id === sampleVideoId) || null;
  const videoMismatchesCam = Boolean(selectedJob && selectedCam && selectedJob.camera_id !== selectedCam);
  const viewingConfig = configs.find((config) => config.id === viewingConfigId) || null;
  const activeConfig = configs.find((config) => config.is_active) || null;
  const hasRoiChanges = !activeConfig
    || (activeConfig.view || "unknown") !== view
    || !pointsMatch(scaleConfigPoints(activeConfig, frameDims), roiPoints);

  return (
    <div className="page-stack camera-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">CẤU HÌNH HẠ TẦNG</span>
          <h1>Camera và đường đi</h1>
        </div>
        <button className="btn pri" onClick={() => setShowAdd((v) => !v)} type="button">
          <Plus size={15} /> {showAdd ? "Đóng form" : "Thêm camera"}
        </button>
      </div>

      <section className="card camera-batch-panel">
        <div>
          <span className="eyebrow">PHẠM VI CẤU HÌNH</span>
          <h2>Lọc camera theo đợt video</h2>
          <p>Khi đổi đợt video, mỗi camera vẫn giữ nguyên vùng theo dõi (ROI).</p>
        </div>
        <div className="camera-batch-source">
          <label style={{ flex: "1 1 320px" }}>
            <span className="lbl">Đợt đang xem</span>
            <select className="in" disabled={!batches.length} onChange={(e) => setSampleBatchId(e.target.value)} value={sampleBatchId}>
              <option value="">Tất cả camera</option>
              {batches.map((batch) => {
                const batchId = batch.batch_id;
                const shortId = String(batchId || "").slice(0, 8);
                return <option key={batchId} value={batchId}>{batch.name || "Đợt video"} · {shortId}</option>;
              })}
            </select>
          </label>
          <button className="btn btn-sm" disabled={refreshingBatches} onClick={handleRefreshBatches} type="button">
            <RefreshCw className={refreshingBatches ? "spin" : ""} size={13} /> {refreshingBatches ? "Đang tải…" : "Tải lại danh sách đợt video"}
          </button>
          <span className="cam-cfg-chip ok">
            {sampleJobsLoading ? "Đang tải camera…" : sampleBatchId ? `${visibleCameras.length} camera trong đợt` : `${visibleCameras.length} camera`}
          </span>
        </div>
        {sampleBatchError && <div className="inline-error"><AlertCircle size={15} /><span>{sampleBatchError}</span></div>}
      </section>

      {showAdd && (
        <form className="card" onSubmit={handleAddCam} style={{ padding: 18, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, alignItems: "end" }}>
          <label><span className="lbl">Mã camera *</span><input className="in" onChange={(e) => setCamForm({ ...camForm, cam_id: e.target.value })} placeholder="VD: CAM1" required value={camForm.cam_id} /></label>
          <label><span className="lbl">Tên hiển thị *</span><input className="in" onChange={(e) => setCamForm({ ...camForm, cam_name: e.target.value })} placeholder="VD: Cổng vào A" required value={camForm.cam_name} /></label>
          <label><span className="lbl">Ghi chú vị trí</span><input className="in" onChange={(e) => setCamForm({ ...camForm, location: e.target.value })} placeholder="Tuỳ chọn" value={camForm.location} /></label>
          <button className="btn pri" type="submit">Lưu camera</button>
        </form>
      )}

      <section className="card" style={{ padding: 18, display: "grid", gap: 14 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>
          Danh sách Camera ({visibleCameras.length}{sampleBatchId && !sampleJobsLoading ? " trong đợt" : ""})
        </h2>
        {sampleJobsLoading ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 72, color: "#5b6672" }}>
            <LoaderCircle className="spin" size={18} /> Đang tải danh sách camera trong đợt…
          </div>
        ) : sampleBatchError ? (
          <EmptyState
            description="Hãy tải lại danh sách hoặc chọn 'Tất cả camera' để tiếp tục cấu hình."
            icon={AlertCircle}
            title="Không tải được danh sách camera của đợt này"
            action={<button className="btn btn-sm" onClick={() => setSampleBatchId("")} type="button">Hiện tất cả camera</button>}
          />
        ) : sampleBatchId && !visibleCameras.length ? (
          <EmptyState
            description="Đợt này chưa có video từ camera đã đăng ký. Hãy chọn đợt khác hoặc xem tất cả camera."
            icon={Camera}
            title="Không có camera trong đợt"
            action={<button className="btn btn-sm" onClick={() => setSampleBatchId("")} type="button">Hiện tất cả camera</button>}
          />
        ) : visibleCameras.length ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: 12 }}>
            {visibleCameras.map((c) => (
              <article className="card" key={c.cam_id} style={{ padding: 14, display: "grid", gap: 8, borderColor: selectedCam === c.cam_id ? "#2874e8" : undefined }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>{c.cam_id} · {c.cam_name}</strong>
                  <StatusBadge status={c.status} />
                </div>
                <span style={{ fontSize: 13, color: "#5b6672" }}><Radio size={13} /> {c.location || "Chưa cập nhật"}</span>
                <div className="camera-card-actions">
                  <button className={`btn btn-sm ${selectedCam === c.cam_id ? "pri" : ""}`} onClick={() => setSelectedCam(c.cam_id)} type="button">Cấu hình ROI</button>
                  <button
                    aria-label={`Xóa camera ${c.cam_id}`}
                    className="btn btn-sm btn-danger-outline camera-delete"
                    onClick={() => handleDeleteCam(c)}
                    title={`Xóa camera ${c.cam_id}`}
                    type="button"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState description="Bấm 'Thêm camera' để khai báo camera đầu tiên." icon={Camera} title="Chưa có camera" />
        )}
      </section>

      <section className="card" style={{ padding: 18, display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Hướng nhìn &amp; Vùng theo dõi (ROI)</h2>
          <span className="muted-hint">
            {isDirty ? "Đang chỉnh sửa nháp (chưa lưu)" : viewingConfig
              ? `Đang xem phiên bản v${viewingConfig.version}${viewingConfig.is_active ? " · Đang kích hoạt" : ""}`
              : "Chưa có phiên bản ROI"}
          </span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
          <label>
            <span className="lbl">Camera</span>
            <select
              className="in"
              disabled={!visibleCameras.length}
              onChange={(e) => setSelectedCam(e.target.value)}
              value={visibleCameras.some((camera) => camera.cam_id === selectedCam) ? selectedCam : ""}
            >
              {visibleCameras.map((c) => <option key={c.cam_id} value={c.cam_id}>{c.cam_id} · {c.cam_name}</option>)}
            </select>
          </label>
          <label>
            <span className="lbl">Hướng nhìn (view)</span>
            <select className="in" onChange={(e) => { setView(e.target.value); setIsDirty(true); }} value={view}>
              <option value="front">Nhìn đầu xe (front)</option>
              <option value="rear">Nhìn đuôi xe (rear)</option>
              <option value="unknown">Chưa rõ hướng nhìn</option>
            </select>
          </label>
          <label>
            <span className="lbl">Video mẫu</span>
            <select className="in" disabled={sampleJobsLoading || !sampleJobs.length} onChange={(e) => setSampleVideoId(e.target.value)} value={sampleVideoId}>
              <option value="">Chọn video…</option>
              {sampleJobs.map((j) => <option key={j.job_id} value={j.video_id}>{j.camera_id} · {j.video_id}</option>)}
            </select>
          </label>
        </div>

        {videoMismatchesCam && (
          <div className="inline-warn">
            <AlertCircle size={15} />
            <span>Đợt này không có video của <b>{selectedCam}</b> (đang chọn video của <b>{selectedJob.camera_id}</b>). Chọn video từ đúng camera để vẽ ROI.</span>
          </div>
        )}
        {frameError && <div className="inline-error"><AlertCircle size={15} /><span>{frameError}</span></div>}

        {frameLoading ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 160, color: "#5b6672" }}>
            <LoaderCircle className="spin" size={18} /> Đang trích khung hình đầu tiên…
          </div>
        ) : frameUrl ? (
          <div style={{ display: "grid", gap: 10 }}>
            <div className="roi-stage" onClick={handleRoiClick} onContextMenu={handleRoiContextMenu}>
              <img
                alt="Khung hình mẫu"
                onLoad={(e) => setFrameDims({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
                ref={imgRef}
                src={frameUrl}
              />
              {frameDims && roiPoints.length > 0 && (
                <svg className="roi-svg" preserveAspectRatio="none" viewBox={`0 0 ${frameDims.width} ${frameDims.height}`}>
                  {roiPoints.length >= 3 ? (
                    <polygon points={roiPoints.map((p) => p.join(",")).join(" ")} style={{ fill: "rgba(40,116,232,0.28)", stroke: "#2874e8", strokeWidth: 4, vectorEffect: "non-scaling-stroke" }} />
                  ) : (
                    <polyline points={roiPoints.map((p) => p.join(",")).join(" ")} style={{ fill: "none", stroke: "#2874e8", strokeWidth: 4, vectorEffect: "non-scaling-stroke" }} />
                  )}
                  {roiPoints.map(([x, y], i) => (
                  <g key={`${x}-${y}-${i}`}>
                    <circle cx={x} cy={y} fill="#ffca55" r={Math.max(5, frameDims.width * 0.005)} stroke="#111d35" strokeWidth={2.5} style={{ vectorEffect: "non-scaling-stroke" }} />
                    <text fill="#fff" fontSize={Math.max(18, frameDims.width * 0.018)} fontWeight="700" stroke="#111d35" strokeWidth={4} style={{ paintOrder: "stroke" }} x={x + frameDims.width * 0.008} y={y - frameDims.width * 0.008}>
                      {i + 1}
                    </text>
                  </g>
                  ))}
                </svg>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button className="btn btn-sm" disabled={!roiPoints.length} onClick={() => { setRoiPoints((p) => p.slice(0, -1)); setIsDirty(true); }} type="button">Bỏ điểm cuối</button>
              <button className="btn btn-sm" disabled={!roiPoints.length} onClick={() => { setRoiPoints([]); setIsDirty(true); }} type="button">Xóa hết (toàn khung)</button>
              <button className="btn pri btn-sm" disabled={savingConfig || !frameDims || !hasRoiChanges || (roiPoints.length > 0 && roiPoints.length < 3)} onClick={handleSaveConfig} type="button">
                <Check size={13} /> {savingConfig ? "Đang lưu…" : `Lưu phiên bản ROI mới cho ${selectedCam}`}
              </button>
              <span style={{ fontSize: 13, color: "#5b6672" }}>Chuột trái thêm điểm · chuột phải bỏ điểm cuối · {roiPoints.length} đỉnh ({labelView(view)}).</span>
            </div>
          </div>
        ) : (
          <EmptyState
            description={sampleJobs.length
              ? "Chọn video mẫu để vẽ vùng theo dõi trên khung hình đầu tiên."
              : "Chọn một đợt đã có video để thiết lập vùng theo dõi."}
            icon={Upload}
            title="Chưa có khung hình mẫu"
          />
        )}

        <div style={{ borderTop: "1px solid #e4eaf2", paddingTop: 14, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 15 }}>Lịch sử phiên bản ROI của {selectedCam || "—"} ({configs.length})</strong>
            {configsLoading && <span className="muted-hint">Đang tải…</span>}
          </div>
          {configs.length ? configs.map((config) => {
            const isViewing = !isDirty && viewingConfigId === config.id;
            return (
              <article className={`roi-version-row ${isViewing ? "viewing" : ""}`} key={config.id}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>v{config.version}</strong>
                    {config.is_active && <StatusBadge status="active" />}
                    {isViewing && <span className="roi-viewing-chip">Đang xem trên ảnh</span>}
                    <span className="muted-hint">{labelView(config.view)} · {config.frame_width}×{config.frame_height}px</span>
                  </div>
                  <div className="muted-hint" style={{ marginTop: 3 }}>
                    {Array.isArray(config.roi) && config.roi.length ? `${config.roi.length} đỉnh` : "Toàn khung hình"} · Lưu lúc {formatDate(config.created_at)}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button className="btn btn-sm" onClick={() => applyConfigToCanvas(config, frameDims)} type="button">
                    <Eye size={13} /> Xem trên ảnh
                  </button>
                  {!config.is_active && (
                    <button className="btn btn-sm" disabled={activatingId !== null} onClick={() => handleActivateVersion(config)} type="button">
                      <RefreshCw className={activatingId === config.id ? "spin" : ""} size={13} /> Kích hoạt (tạo bản mới)
                    </button>
                  )}
                </div>
              </article>
            );
          }) : <p className="muted-hint" style={{ margin: 0 }}>Chưa có phiên bản cấu hình nào cho camera này.</p>}
        </div>
      </section>

      <section className="card" style={{ padding: 18, display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Đường đi giữa các camera (Topology)</h2>
          <span className="muted-hint">Nếu hai camera cùng ghi hình một đoạn đường, bạn có thể nhập số âm ở ô “Sớm nhất”.</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input aria-label="Site" className="in" list="camera-site-options" onChange={(e) => setSiteId(e.target.value)} placeholder="Chọn hoặc gõ site" style={{ width: 150 }} value={siteId} />
            <datalist id="camera-site-options">
              {sites.map((site) => <option key={site} value={site} />)}
            </datalist>
            <button className="btn btn-sm" disabled={cameras.length < 2} onClick={handleAddRoute} type="button">
              <Plus size={13} /> Thêm đường đi
            </button>
            <button className="btn pri btn-sm" disabled={savingTopo} onClick={handleSaveTopology} type="button">{savingTopo ? "Đang lưu…" : "Lưu đường đi"}</button>
          </div>
        </div>
        {routes.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>Từ camera</th><th>Đến camera</th><th>Sớm nhất (s)</th><th>Muộn nhất (s)</th><th>Nhìn chung đoạn đường</th><th>Thao tác</th></tr>
              </thead>
              <tbody>
                {routes.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <select className="in" onChange={(e) => setRoutes((p) => p.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} value={r.from}>
                        {cameras.map((c) => <option key={c.cam_id} value={c.cam_id}>{c.cam_id}</option>)}
                      </select>
                    </td>
                    <td>
                      <select className="in" onChange={(e) => setRoutes((p) => p.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} value={r.to}>
                        {cameras.map((c) => <option key={c.cam_id} value={c.cam_id}>{c.cam_id}</option>)}
                      </select>
                    </td>
                    <td><input className="in" onChange={(e) => setRoutes((p) => p.map((x, j) => (j === i ? { ...x, min_s: e.target.value } : x)))} step="any" style={{ width: 90 }} type="number" value={r.min_s} /></td>
                    <td><input className="in" onChange={(e) => setRoutes((p) => p.map((x, j) => (j === i ? { ...x, max_s: e.target.value } : x)))} step="any" style={{ width: 90 }} type="number" value={r.max_s} /></td>
                    <td><input checked={Boolean(r.overlap)} onChange={(e) => setRoutes((p) => p.map((x, j) => (j === i ? { ...x, overlap: e.target.checked } : x)))} type="checkbox" /></td>
                    <td><button className="btn btn-sm btn-danger-outline" onClick={() => setRoutes((p) => p.filter((_, j) => j !== i))} type="button">Xóa</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p style={{ margin: 0, color: "#5b6672" }}>Chưa khai đường đi nào cho site {siteId}.</p>
        )}
        {topologyError && <div className="inline-error"><AlertCircle size={15} /><span>{topologyError}</span></div>}
      </section>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, LoaderCircle, Plus, Radio, Trash2, Upload } from "lucide-react";
import {
  createCamera,
  createCameraConfig,
  deleteCamera,
  getBatchDetails,
  getVideoFirstFrame,
  getVideoStreamUrl,
  listCameraConfigs,
  resolveApiUrl,
} from "../api.js";
import { EmptyState, Modal, StatusBadge } from "../components/SharedUI.jsx";
import RoiEditor from "../components/RoiEditor.jsx";
import { labelView } from "../lib/labels.js";
import { formatClipLabel } from "../lib/format.js";
import { pointsMatch, roiPointCount, scaleConfigPoints } from "../lib/roi.js";
import { captureVideoFrame } from "../lib/videoFrame.js";

// Batches searched, newest first, for a video of the camera to draw on.
const FRAME_SEARCH_BATCHES = 20;
// Batch details read at the same time when working out which batches use each camera.
const USAGE_CONCURRENCY = 4;

function activeConfigOf(list) {
  return list.find((item) => item.is_active) || list[0] || null;
}

// First frame of an uploaded video: the server's still, else one taken from the stream.
async function serverFrame(videoId, registerCancel) {
  let stillError;
  try {
    const url = await getVideoFirstFrame(videoId);
    try {
      return await (await fetch(url)).blob();
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    stillError = error;
  }
  if (stillError?.status === 404) throw new Error("Video này không còn trên máy chủ. Bấm \"Dùng video trên máy\".");
  const stream = await getVideoStreamUrl(videoId);
  const streamUrl = resolveApiUrl(stream.stream_url);
  if (!streamUrl) throw new Error("Máy chủ không trả về đường dẫn video.");
  return captureVideoFrame(streamUrl, registerCancel);
}

export default function CamerasPage({ cameras, batches, cameraLimit = null, onRefreshGlobal, onAskConfirm, onNotify }) {
  const [camForm, setCamForm] = useState({ cam_id: "", cam_name: "", location: "" });
  const [showAdd, setShowAdd] = useState(false);
  const [configs, setConfigs] = useState({});
  const [configsLoaded, setConfigsLoaded] = useState(false);
  const [finding, setFinding] = useState("");
  const [target, setTarget] = useState(null);
  const [saving, setSaving] = useState(false);
  const fileInput = useRef(null);
  const videoCache = useRef(new Map());
  const detailCache = useRef(new Map());
  // Which batches have a video from each camera: { byCamera: Map, incomplete }; null while loading.
  const [usage, setUsage] = useState(null);

  const cameraKey = cameras.map((camera) => camera.cam_id).join("\0");
  const sortedBatches = useMemo(
    () => [...batches].sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0)),
    [batches],
  );

  const refreshConfig = useCallback(async (cameraId) => {
    const response = await listCameraConfigs(cameraId);
    const config = activeConfigOf(response.data || []);
    setConfigs((current) => ({ ...current, [cameraId]: config }));
    return config;
  }, []);

  const batchKey = batches.map((batch) => batch.batch_id).join("\0");
  useEffect(() => {
    let active = true;
    setUsage(null);
    const queue = batches.map((batch, order) => ({ batch, order }));
    const byCamera = new Map();
    let incomplete = false;
    const readNext = async () => {
      while (active && queue.length) {
        const { batch, order } = queue.shift();
        try {
          const detail = await getBatchDetails(batch.batch_id);
          detailCache.current.set(batch.batch_id, detail);
          new Set((detail.jobs || []).map((job) => job.camera_id).filter(Boolean)).forEach((cameraId) => {
            if (!byCamera.has(cameraId)) byCamera.set(cameraId, []);
            byCamera.get(cameraId).push({ batchId: batch.batch_id, label: formatClipLabel(batch, true), order });
          });
        } catch {
          incomplete = true;
        }
      }
    };
    Promise.all(Array.from({ length: Math.min(USAGE_CONCURRENCY, queue.length) }, readNext))
      .then(() => {
        if (!active) return;
        byCamera.forEach((list) => list.sort((a, b) => a.order - b.order));
        setUsage({ byCamera, incomplete });
      });
    return () => { active = false; };
  }, [batchKey]);

  useEffect(() => {
    let active = true;
    setConfigsLoaded(false);
    Promise.all(cameras.map((camera) => listCameraConfigs(camera.cam_id)
      .then((response) => [camera.cam_id, activeConfigOf(response.data || [])])
      .catch(() => [camera.cam_id, undefined])))
      .then((entries) => {
        if (!active) return;
        setConfigs(Object.fromEntries(entries));
        setConfigsLoaded(true);
      });
    return () => { active = false; };
  }, [cameraKey]);

  async function findCameraVideo(cameraId) {
    if (videoCache.current.has(cameraId)) return videoCache.current.get(cameraId);
    for (const batch of sortedBatches.slice(0, FRAME_SEARCH_BATCHES)) {
      let detail = detailCache.current.get(batch.batch_id);
      try {
        detail ??= await getBatchDetails(batch.batch_id);
      } catch {
        continue;
      }
      const job = [...(detail.jobs || [])].reverse().find((item) => item.camera_id === cameraId && item.video_id);
      if (job) {
        const found = { videoId: job.video_id, label: `${job.original_filename || "Video"} · ${batch.name || "đợt video"}` };
        videoCache.current.set(cameraId, found);
        return found;
      }
    }
    videoCache.current.set(cameraId, null);
    return null;
  }

  async function openRegion(camera) {
    setFinding(camera.cam_id);
    try {
      const config = configs[camera.cam_id] === undefined ? await refreshConfig(camera.cam_id) : configs[camera.cam_id];
      const video = await findCameraVideo(camera.cam_id);
      setTarget({ camera, config, source: video ? { kind: "server", ...video } : null });
    } catch (error) {
      onNotify(error.message, true);
    } finally {
      setFinding("");
    }
  }

  function pickLocalFile(file) {
    if (!file || !target) return;
    if (target.source?.kind === "file") URL.revokeObjectURL(target.source.url);
    setTarget({ ...target, source: { kind: "file", url: URL.createObjectURL(file), label: file.name } });
  }

  function closeRegion() {
    if (saving) return;
    if (target?.source?.kind === "file") URL.revokeObjectURL(target.source.url);
    setTarget(null);
  }

  async function saveRegion(values) {
    const { camera, config } = target;
    const savedPoints = scaleConfigPoints(config, { width: values.frame_width, height: values.frame_height });
    if (config && (config.view || "unknown") === values.view && pointsMatch(savedPoints, values.roi || [])) {
      closeRegion();
      return;
    }
    setSaving(true);
    try {
      await createCameraConfig(camera.cam_id, values);
      await refreshConfig(camera.cam_id);
      onNotify(`Đã lưu hướng nhìn và vùng theo dõi cho ${camera.cam_id}.`);
      if (target.source?.kind === "file") URL.revokeObjectURL(target.source.url);
      setTarget(null);
    } catch (error) {
      onNotify(error.message, true);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddCam(e) {
    e.preventDefault();
    try {
      const cam_id = camForm.cam_id.trim();
      const cam_name = camForm.cam_name.trim();
      if (!cam_id || !cam_name) return onNotify("Nhập mã camera và tên hiển thị.", true);
      await createCamera({ cam_id, cam_name, location: camForm.location.trim() || "Chưa cập nhật" });
      onNotify(`Đã thêm camera ${cam_id}.`);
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
      body: "Camera đã có video trong đợt nào thì không xóa được.",
      ok: "Xóa camera",
      danger: true,
      onOk: async () => {
        try {
          await deleteCamera(cam.cam_id);
          videoCache.current.delete(cam.cam_id);
          onNotify(`Đã xóa camera ${cam.cam_id}.`);
          await onRefreshGlobal();
        } catch (err) {
          onNotify(err.message, true);
        }
      },
    });
  }

  function regionLabel(cameraId) {
    const config = configs[cameraId];
    if (!configsLoaded && config === undefined) return "Đang tải…";
    if (config === undefined) return "—";
    if (!config) return "Chưa thiết lập";
    const count = roiPointCount(config);
    return `${labelView(config.view)} · ${count ? `Vùng: ${count} điểm` : "Cả khung hình"}`;
  }

  // Batches with a video from the camera: a count that opens the full list.
  function usageBlock(cameraId) {
    if (!usage) return <span className="camera-card-usage">Đang kiểm tra các đợt…</span>;
    const used = usage.byCamera.get(cameraId) || [];
    if (!used.length) {
      return <span className="camera-card-usage">{usage.incomplete ? "Chưa thấy trong đợt nào đọc được" : "Chưa dùng trong đợt nào"}</span>;
    }
    return (
      <details className="camera-card-usage">
        <summary>Dùng trong {used.length} đợt</summary>
        <ul>{used.map((item) => <li key={item.batchId}>{item.label}</li>)}</ul>
      </details>
    );
  }

  const atLimit = cameraLimit != null && cameras.length >= cameraLimit;
  const source = target?.source || null;
  const pickButton = (
    <button className="text-button" disabled={saving} onClick={() => fileInput.current?.click()} type="button">
      <Upload size={13} /> Dùng video trên máy
    </button>
  );

  return (
    <div className="page-stack camera-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">CẤU HÌNH HẠ TẦNG</span>
          <h1>Camera</h1>
          <p className="page-heading-note">Các đợt dùng cùng mã camera sẽ dùng chung hướng nhìn và vùng theo dõi. Camera khác góc quay thì đặt mã khác.</p>
        </div>
        <button
          className="btn pri"
          disabled={atLimit && !showAdd}
          onClick={() => setShowAdd((v) => !v)}
          title={atLimit ? `Đã đủ ${cameraLimit} camera` : undefined}
          type="button"
        >
          <Plus size={15} /> {showAdd ? "Đóng form" : "Thêm camera"}
        </button>
      </div>

      {showAdd && !atLimit && (
        <form className="card camera-add-form" onSubmit={handleAddCam}>
          <label><span className="lbl">Mã camera *</span><input className="in" onChange={(e) => setCamForm({ ...camForm, cam_id: e.target.value })} placeholder="VD: CAM1" required value={camForm.cam_id} /></label>
          <label><span className="lbl">Tên hiển thị *</span><input className="in" onChange={(e) => setCamForm({ ...camForm, cam_name: e.target.value })} placeholder="VD: Cổng vào A" required value={camForm.cam_name} /></label>
          <label><span className="lbl">Vị trí</span><input className="in" onChange={(e) => setCamForm({ ...camForm, location: e.target.value })} placeholder="Tuỳ chọn" value={camForm.location} /></label>
          <button className="btn pri" type="submit">Lưu camera</button>
        </form>
      )}

      <section className="card camera-list">
        <h2>Danh sách camera ({cameras.length}{cameraLimit != null ? `/${cameraLimit}` : ""})</h2>
        {atLimit && (
          <p className="inline-warn camera-limit-note" role="status">
            Đã đủ {cameraLimit} camera, không thêm được camera mới. Xóa camera không còn dùng (phải xóa các đợt dùng camera đó trước).
          </p>
        )}
        {cameras.length ? (
          <div className="camera-card-grid">
            {cameras.map((c) => {
              const usedBy = usage?.byCamera.get(c.cam_id) || [];
              const inUse = usedBy.length > 0;
              return (
              <article className="card camera-card" key={c.cam_id}>
                <div className="camera-card-head">
                  <strong>{c.cam_id} · {c.cam_name}</strong>
                  <StatusBadge status={c.status} />
                </div>
                <span className="camera-card-location"><Radio size={13} /> {c.location || "Chưa cập nhật"}</span>
                <span className="camera-card-region">{regionLabel(c.cam_id)}</span>
                {usageBlock(c.cam_id)}
                <div className="camera-card-actions">
                  <button className="btn btn-sm" disabled={Boolean(finding)} onClick={() => openRegion(c)} title={`Hướng nhìn và vùng theo dõi của ${c.cam_id}`} type="button">
                    {finding === c.cam_id ? <><LoaderCircle className="spin" size={13} /> Đang tìm video…</> : "Sửa vùng theo dõi"}
                  </button>
                  <button
                    aria-label={`Xóa camera ${c.cam_id}`}
                    className="btn btn-sm btn-danger-outline camera-delete"
                    disabled={inUse}
                    onClick={() => handleDeleteCam(c)}
                    title={inUse ? `Xóa ${usedBy.length} đợt dùng ${c.cam_id} trước khi xóa camera` : `Xóa camera ${c.cam_id}`}
                    type="button"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </article>
              );
            })}
          </div>
        ) : (
          <EmptyState description="Bấm 'Thêm camera' để khai báo camera đầu tiên." icon={Camera} title="Chưa có camera" />
        )}
      </section>

      <input
        accept="video/*,.mp4"
        className="sr-only"
        onChange={(event) => { pickLocalFile(event.target.files?.[0]); event.target.value = ""; }}
        ref={fileInput}
        tabIndex={-1}
        type="file"
      />

      {target && !source && (
        <Modal onClose={closeRegion} title={`Vùng theo dõi: ${target.camera.cam_id}`}>
          <p className="camera-pick-note">
            Chưa có video nào của {target.camera.cam_id} trên máy chủ. Chọn một video của camera này trên máy để vẽ trên khung hình đầu.
          </p>
          <div className="modal-actions">
            <button className="btn" onClick={closeRegion} type="button">Hủy</button>
            <button className="btn pri" onClick={() => fileInput.current?.click()} type="button"><Upload size={14} /> Chọn video trên máy</button>
          </div>
        </Modal>
      )}

      {target && source && (
        <RoiEditor
          extraAction={pickButton}
          initialConfig={target.config}
          key={`${target.camera.cam_id}-${source.kind}-${source.videoId || source.url}`}
          loadFrame={(registerCancel) => (source.kind === "file"
            ? captureVideoFrame(source.url, registerCancel)
            : serverFrame(source.videoId, registerCancel))}
          onCancel={closeRegion}
          onSave={saveRegion}
          saving={saving}
          subtitle={`${source.label} · khung hình đầu của video`}
          title={`Vùng theo dõi: ${target.camera.cam_id}`}
        />
      )}
    </div>
  );
}

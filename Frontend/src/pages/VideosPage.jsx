import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Car, Download, Maximize2, Pause, Play, Video as VideoIcon,
} from "lucide-react";
import {
  getBatchDetails, getBatchVideoOverlays, getVideoStreamUrl, resolveApiUrl,
} from "../api.js";
import { AuthImage, EmptyState, ErrorState, VideoModal } from "../components/SharedUI.jsx";
import { formatDate } from "../lib/format.js";
import { labelColor, labelVehicleType, labelView } from "../lib/labels.js";

const CAMERA_LIMIT = 4;
const RANGE_OPTIONS = [
  ["today", "Hôm nay", 1],
  ["7d", "7 ngày qua", 7],
  ["30d", "30 ngày qua", 30],
  ["all", "Tất cả", 0],
];
const BOX_COLORS = ["#ec4899", "#22d3ee", "#4ade80", "#fb923c", "#a78bfa", "#f43f5e", "#2dd4bf"];

function localTrackKey(track) {
  if (!track) return "";
  return track?.global_id || `tracklet:${track?.tracklet_id ?? "unknown"}`;
}

function shortGlobalId(globalId) {
  const value = String(globalId || "");
  return value.match(/(G\d+)$/i)?.[1] || value;
}

function handleMediaError(job, event) {
  const mediaErrorCode = event.currentTarget.error?.code;
  const message = mediaErrorCode === 3 || mediaErrorCode === 4
    ? "Trình duyệt không giải mã được định dạng video này."
    : "Không tải được video. Kiểm tra video còn trong thời hạn lưu trữ.";
  setErrors((previous) => ({ ...previous, [job.video_id]: message }));
}

function timestampMs(value) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : null;
}

function videoDurationSeconds(job) {
  const duration = Number(job.video?.duration_s);
  if (Number.isFinite(duration) && duration > 0) return duration;
  const frames = Number(job.video?.n_frames);
  const fps = Number(job.video?.fps);
  if (frames > 0 && fps > 0) return frames / fps;
  return 0;
}

function clock(value, tenths = false) {
  if (!Number.isFinite(value)) return "—";
  const date = new Date(value);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return tenths ? `${time}.${Math.floor(date.getMilliseconds() / 100)}` : time;
}

function edgeLabel(value) {
  return {
    top: "trên",
    bottom: "dưới",
    left: "trái",
    right: "phải",
    inside: "trong khung",
  }[value] || value || "—";
}

function trackColor(track) {
  if (!track) return BOX_COLORS[0];
  const key = localTrackKey(track);
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0;
  }
  return BOX_COLORS[Math.abs(hash) % BOX_COLORS.length];
}

function resolveTrackBox(index, frame) {
  if (!index?.track || !Array.isArray(index.boxes) || !index.boxes.length) return null;
  const exact = index.byFrame?.get(frame);
  if (exact) return { track: index.track, box: exact.box };

  let low = 0;
  let high = index.boxes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (index.boxes[middle].frame < frame) low = middle + 1;
    else high = middle;
  }

  const previous = index.boxes[low - 1];
  const next = index.boxes[low];
  if (previous && next && previous.frame < frame && frame < next.frame
    && next.frame - previous.frame <= 5) {
    const ratio = (frame - previous.frame) / (next.frame - previous.frame);
    return {
      track: index.track,
      box: previous.box.map((value, coordinate) =>
        value + (next.box[coordinate] - value) * ratio),
    };
  }

  const nearest = [previous, next]
    .filter(Boolean)
    .sort((left, right) => Math.abs(left.frame - frame) - Math.abs(right.frame - frame))[0];
  return nearest && Math.abs(nearest.frame - frame) <= 2
    ? { track: index.track, box: nearest.box }
    : null;
}

function parseKeyframeBox(value, fallbackFrame) {
  if (!Array.isArray(value) || value.length < 4) return null;
  const carriesFrame = value.length >= 5 && Number.isFinite(Number(value[0]));
  const frame = carriesFrame ? Number(value[0]) : Number(fallbackFrame);
  const box = (carriesFrame ? value.slice(1, 5) : value.slice(0, 4)).map(Number);
  if (!Number.isFinite(frame) || !box.every(Number.isFinite)) return null;
  return { frame: Math.round(frame), box };
}

function VideoTile({
  job,
  src,
  error,
  isAdmin,
  playing,
  selectedTrack,
  showAllBoxes,
  masterTimeMs,
  videoReadyVersion,
  onSelectTrack,
  onJumpToTime,
  videoRefs,
  onVideoReady,
  onMediaError,
  onExpand,
  onRetry,
}) {
  const canvasRef = useRef(null);
  const videoElementRef = useRef(null);
  const activeHitboxes = useRef([]);
  const drawOverlayRef = useRef(() => {});
  const registerVideo = useCallback((element) => {
    videoElementRef.current = element;
    if (element) videoRefs.current[job.job_id] = element;
    else delete videoRefs.current[job.job_id];
  }, [job.job_id, videoRefs]);
  const tracklets = Array.isArray(job.tracklets)
    ? job.tracklets.filter((track) => track && typeof track === "object")
    : [];
  const videoStartMs = timestampMs(job.video?.start_time || job.start_time);
  const fps = Number(job.video?.fps) > 0 ? Number(job.video.fps) : 25;
  const width = Number(job.video?.width) || 0;
  const height = Number(job.video?.height) || 0;
  const durationSeconds = videoDurationSeconds(job) || videoElementRef.current?.duration || 0;
  const boxIndexes = useMemo(() => tracklets.map((track) => {
    const frameBoxes = Array.isArray(track.boxes) && track.boxes.length
      ? track.boxes
        .filter((box) => Array.isArray(box) && box.length >= 5)
        .map((box) => ({
          frame: Math.round(Number(box[0])),
          box: box.slice(1, 5).map(Number),
        }))
        .filter((item) => Number.isFinite(item.frame) && item.box.every(Number.isFinite))
      : [track.first_box, track.last_box, track.best_box]
        .map((box) => parseKeyframeBox(box, track.best_frame))
        .filter(Boolean);
    const boxes = frameBoxes.sort((left, right) => left.frame - right.frame);
    return {
      track,
      boxes,
      byFrame: new Map(boxes.map((item) => [item.frame, item])),
    };
  }).filter((index) => index.boxes.length), [tracklets]);
  const currentTrackSeconds = videoElementRef.current?.currentTime || 0;
  const hasFrame = videoStartMs != null && masterTimeMs >= videoStartMs
    && masterTimeMs <= videoStartMs + durationSeconds * 1000;
  const presence = tracklets.filter((track) => {
    const start = timestampMs(track.t_start);
    const end = timestampMs(track.t_end) ?? start;
    return start != null && end != null && masterTimeMs >= start && masterTimeMs <= end;
  });
  const hasBoxes = job.has_boxes ?? tracklets.some((track) => track.boxes?.length);
  const fallbackPresence = hasBoxes ? [] : presence;
  const camClock = videoStartMs == null ? null : videoStartMs + currentTrackSeconds * 1000;

  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoElementRef.current;
    if (!canvas || !video) return undefined;
    let animation = 0;
    const redraw = () => drawOverlayRef.current();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(redraw);
    observer?.observe(canvas);
    video.addEventListener("loadedmetadata", redraw);
    video.addEventListener("seeked", redraw);
    video.addEventListener("timeupdate", redraw);
    video.addEventListener("resize", redraw);
    window.addEventListener("resize", redraw);
    redraw();
    if (playing) {
      const tick = () => {
        redraw();
        animation = window.requestAnimationFrame(tick);
      };
      animation = window.requestAnimationFrame(tick);
    }
    return () => {
      window.cancelAnimationFrame(animation);
      observer?.disconnect();
      video.removeEventListener("loadedmetadata", redraw);
      video.removeEventListener("seeked", redraw);
      video.removeEventListener("timeupdate", redraw);
      video.removeEventListener("resize", redraw);
      window.removeEventListener("resize", redraw);
    };
  }, [job.job_id, playing, src]);

  const drawOverlay = () => {
    const canvas = canvasRef.current;
    const video = videoElementRef.current;
    if (!canvas || !video) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const canvasWidth = Math.max(1, Math.round(rect.width * dpr));
    const canvasHeight = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    activeHitboxes.current = [];

    const naturalW = video.videoWidth || width;
    const naturalH = video.videoHeight || height;
    if (!naturalW || !naturalH || !hasFrame || !boxIndexes.length) return;

    const containScale = Math.min(rect.width / naturalW, rect.height / naturalH);
    const renderW = naturalW * containScale;
    const renderH = naturalH * containScale;
    const renderX = (rect.width - renderW) / 2;
    const renderY = (rect.height - renderH) / 2;
    const sx = renderW / naturalW;
    const sy = renderH / naturalH;
    const currentFrame = Math.round(video.currentTime * fps);
    const selectedKey = selectedTrack ? localTrackKey(selectedTrack) : null;
    const items = boxIndexes
      .map((index) => resolveTrackBox(index, currentFrame))
      .filter((item) => item?.track && Array.isArray(item.box) && item.box.length >= 4)
      .sort((left, right) => {
        const leftSelected = selectedKey && localTrackKey(left?.track) === selectedKey;
        const rightSelected = selectedKey && localTrackKey(right?.track) === selectedKey;
        return Number(leftSelected) - Number(rightSelected);
      });

    items.forEach((item) => {
      if (!item?.track || !Array.isArray(item.box) || item.box.length < 4) return;
      const { track, box } = item;
      const [x1, y1, x2, y2] = box;
      const x = renderX + x1 * sx;
      const y = renderY + y1 * sy;
      const boxWidth = (x2 - x1) * sx;
      const boxHeight = (y2 - y1) * sy;
      if (boxWidth <= 0 || boxHeight <= 0) return;
      const selected = Boolean(selectedKey && localTrackKey(track) === selectedKey);
      if (!selected && !showAllBoxes) return;

      const color = selected ? "#facc15" : trackColor(track);
      if (selected) {
        context.fillStyle = "rgba(250, 204, 21, 0.10)";
        context.fillRect(x, y, boxWidth, boxHeight);
        context.save();
        context.strokeStyle = color;
        context.lineWidth = 3.5;
        context.shadowColor = "rgba(0,0,0,0.65)";
        context.shadowBlur = 4;
        context.strokeRect(x, y, boxWidth, boxHeight);
        context.restore();

        const corner = Math.min(12, boxWidth * 0.22, boxHeight * 0.22);
        context.beginPath();
        context.moveTo(x, y + corner);
        context.lineTo(x, y);
        context.lineTo(x + corner, y);
        context.moveTo(x + boxWidth - corner, y);
        context.lineTo(x + boxWidth, y);
        context.lineTo(x + boxWidth, y + corner);
        context.moveTo(x, y + boxHeight - corner);
        context.lineTo(x, y + boxHeight);
        context.lineTo(x + corner, y + boxHeight);
        context.moveTo(x + boxWidth - corner, y + boxHeight);
        context.lineTo(x + boxWidth, y + boxHeight);
        context.lineTo(x + boxWidth, y + boxHeight - corner);
        context.strokeStyle = color;
        context.lineWidth = 3.5;
        context.stroke();
      } else {
        context.strokeStyle = color;
        context.lineWidth = 1.8;
        context.strokeRect(x, y, boxWidth, boxHeight);
      }

      const code = track?.global_id
        ? shortGlobalId(track?.global_id)
        : `#${track?.local_track_id ?? shortGlobalId(track?.tracklet_id)}`;
      const label = selected
        ? `${track.plate_text || code} · ${labelVehicleType(track.vehicle_type)}`
        : code;
      context.font = `700 ${selected ? 11 : 10}px "Be Vietnam Pro", sans-serif`;
      const labelHeight = selected ? 17 : 15;
      const labelWidth = Math.min(rect.width - 8, context.measureText(label).width + 10);
      const labelX = Math.max(renderX + 2, Math.min(x, renderX + renderW - labelWidth - 2));
      const labelY = y < renderY + labelHeight + 4
        ? Math.min(y + 3, renderY + renderH - labelHeight - 2)
        : y - labelHeight - 2;
      context.fillStyle = color;
      context.fillRect(labelX, labelY, labelWidth, labelHeight);
      context.fillStyle = "#101725";
      context.fillText(label, labelX + 5, labelY + labelHeight - 4, labelWidth - 8);
      activeHitboxes.current.push({
        track,
        id: track?.global_id || track?.tracklet_id || "",
        x,
        y,
        width: boxWidth,
        height: boxHeight,
      });
    });
  };
  drawOverlayRef.current = drawOverlay;

  useEffect(() => {
    drawOverlayRef.current();
  }, [boxIndexes, hasFrame, masterTimeMs, selectedTrack, showAllBoxes, videoReadyVersion]);

  function selectCanvasTrack(event) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = activeHitboxes.current
      .filter((item) => item?.track
        && x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height)
      .sort((left, right) => left.width * left.height - right.width * right.height)[0];
    if (hit?.track) onSelectTrack(hit.track);
    else onExpand();
  }

  function updateCanvasCursor(event) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = activeHitboxes.current
      .filter((item) => item?.track
        && x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height)
      .sort((left, right) => left.width * left.height - right.width * right.height)[0];
    event.currentTarget.style.cursor = hit ? "pointer" : "default";
    event.currentTarget.title = hit?.id || "";
  }

  return (
    <article className="video-tile">
      <div className="video-stage" onDoubleClick={onExpand}>
        {error ? (
          <div className="video-stage-error"><ErrorState message={error} onRetry={onRetry} /></div>
        ) : src ? (
          <>
            <video
              aria-label={`Video ${job.camera_id}`}
              className="video-player"
              muted
              onError={onMediaError}
              onLoadedMetadata={onVideoReady}
              onSeeked={onVideoReady}
              playsInline
              preload="metadata"
              ref={registerVideo}
              src={src}
            />
            <canvas
              aria-label={`Khung xe camera ${job.camera_id}`}
              className={`video-overlay-canvas ${boxIndexes.length ? "clickable" : ""}`}
              onClick={selectCanvasTrack}
              onMouseLeave={(event) => { event.currentTarget.style.cursor = ""; }}
              onMouseMove={updateCanvasCursor}
              ref={canvasRef}
            />
          </>
        ) : (
          <div className="video-loading">Đang nạp luồng phát video…</div>
        )}
        <div className="video-stage-top">
          <span>{job.camera_id}{job.view && job.view !== "unknown" ? ` · ${labelView(job.view)}` : ""}</span>
          <span>frame {String(Math.round(currentTrackSeconds * fps)).padStart(4, "0")}</span>
        </div>
        <span className="video-stage-clock">{clock(camClock)}</span>
        {!hasFrame && src && <div className="video-no-frame">Chưa có hình tại thời điểm này</div>}
        {isAdmin && src && (
          <a className="video-download" download={`${job.video_id}.mp4`} href={src} title="Tải video">
            <Download size={14} /> Tải
          </a>
        )}
        {src && (
          <button aria-label="Mở video lớn" className="video-expand-button" onClick={onExpand} title="Mở video lớn" type="button">
            <Maximize2 size={15} />
          </button>
        )}
      </div>
      <div className="video-tile-caption">
        <div className="video-tile-caption-heading">
          <div className="video-tile-name" title={job.video_id}>
            <strong>{job.original_filename || job.video_id}</strong>
            {job.original_filename && <span className="video-tile-system-id">{job.video_id}</span>}
            <span className="video-tile-camera">{job.camera_id}</span>
          </div>
          <span>{formatDate(job.start_time)}</span>
        </div>
        {!hasBoxes && (
          <div className="video-legacy-footer">
            <span className="video-legacy-badge">Đợt cũ chưa có khung từng frame (cần engine 0.3.6)</span>
            {fallbackPresence.length > 0 && (
              <div aria-label="Xe hiện diện trong video" className="video-presence-chips">
                {fallbackPresence.map((track) => {
                  if (!track) return null;
                  const id = track?.global_id || track?.tracklet_id;
                  const sampleBox = parseKeyframeBox(track?.best_box, track?.best_frame)
                    || parseKeyframeBox(track?.first_box, track?.best_frame)
                    || parseKeyframeBox(track?.last_box, track?.best_frame);
                  return (
                    <button
                      className={`video-presence-chip ${selectedTrack && localTrackKey(selectedTrack) === localTrackKey(track) ? "selected" : ""}`}
                      key={track.tracklet_id}
                      onClick={() => {
                        onSelectTrack(track);
                        if (sampleBox && videoStartMs != null) {
                          onJumpToTime(videoStartMs + (sampleBox.frame / fps) * 1000);
                        }
                      }}
                      style={{ "--track-color": trackColor(track) }}
                      title={sampleBox ? `${id} · tới frame ${sampleBox.frame}` : id}
                      type="button"
                    >
                      {shortGlobalId(id)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

export default function VideosPage({
  batches,
  initialBatchId,
  initialGlobalId = "",
  isAdmin,
  onNotify,
  onOpenJourney,
}) {
  const [selectedBatchId, setSelectedBatchId] = useState(
    () => initialBatchId || sessionStorage.getItem("mtmct_active_batch") || batches[0]?.batch_id || "",
  );
  const [rangeKey, setRangeKey] = useState("all");
  const [jobs, setJobs] = useState([]);
  const [journeys, setJourneys] = useState([]);
  const [pickedCams, setPickedCams] = useState([]);
  const [streams, setStreams] = useState({});
  const [errors, setErrors] = useState({});
  const [loadError, setLoadError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [showAllBoxes, setShowAllBoxes] = useState(true);
  const [followSelected, setFollowSelected] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [selectedGlobalId, setSelectedGlobalId] = useState(initialGlobalId || "");
  const [masterTimeMs, setMasterTimeMs] = useState(0);
  const [videoReadyVersion, setVideoReadyVersion] = useState(0);
  const [batchName, setBatchName] = useState("");
  const [expandedJob, setExpandedJob] = useState(null);
  const videoRefs = useRef({});
  const pendingPlay = useRef(new Set());
  const failedPlay = useRef(new Set());

  function startVideo(job, video) {
    if (pendingPlay.current.has(job.job_id) || failedPlay.current.has(job.job_id)) return;
    pendingPlay.current.add(job.job_id);
    try {
      const playResult = video.play();
      if (playResult?.then) {
        playResult
          .then(() => pendingPlay.current.delete(job.job_id))
          .catch((error) => {
            pendingPlay.current.delete(job.job_id);
            failedPlay.current.add(job.job_id);
            onNotify?.(`Không thể phát video camera ${job.camera_id}: ${error.message}`);
          });
      } else {
        pendingPlay.current.delete(job.job_id);
      }
    } catch (error) {
      pendingPlay.current.delete(job.job_id);
      failedPlay.current.add(job.job_id);
      onNotify?.(`Không thể phát video camera ${job.camera_id}: ${error.message}`);
    }
  }

  useEffect(() => {
    if (initialBatchId && initialBatchId !== selectedBatchId) setSelectedBatchId(initialBatchId);
  }, [initialBatchId, selectedBatchId]);

  useEffect(() => {
    if (!selectedBatchId && batches[0]?.batch_id) setSelectedBatchId(batches[0].batch_id);
  }, [batches, selectedBatchId]);

  useEffect(() => {
    if (!selectedBatchId) {
      setJobs([]);
      setJourneys([]);
      setBatchName("");
      return undefined;
    }
    let active = true;
    setLoadError("");
    Promise.all([getBatchDetails(selectedBatchId), getBatchVideoOverlays(selectedBatchId)])
      .then(([batch, overlay]) => {
        if (!active) return;
        const detailsByJob = new Map(
          (Array.isArray(batch.jobs) ? batch.jobs : [])
            .filter((job) => job && typeof job === "object")
            .map((job) => [job.job_id, job]),
        );
        const overlayJobs = Array.isArray(overlay.jobs)
          ? overlay.jobs.filter((job) => job && typeof job === "object")
          : [];
        const mergedJobs = overlayJobs.map((job) => ({ ...detailsByJob.get(job.job_id), ...job }));
        setJobs(mergedJobs);
        setJourneys(Array.isArray(overlay.journeys) ? overlay.journeys.filter(Boolean) : []);
        setBatchName(batch.name || batch.batch_id);
        sessionStorage.setItem("mtmct_active_batch", selectedBatchId);
        setPickedCams((current) => {
          const allowed = new Set(mergedJobs.map((job) => job.camera_id));
          const stillPresent = current.filter((cameraId) => allowed.has(cameraId));
          return stillPresent.length ? stillPresent.slice(0, CAMERA_LIMIT) : mergedJobs.slice(0, CAMERA_LIMIT).map((job) => job.camera_id);
        });
        const starts = mergedJobs.map((job) => timestampMs(job.video?.start_time || job.start_time)).filter(Number.isFinite);
        if (starts.length) setMasterTimeMs(Math.min(...starts));
      })
      .catch((error) => {
        if (active) {
          setJobs([]);
          setJourneys([]);
          setLoadError(error.message);
        }
      });
    return () => { active = false; };
  }, [selectedBatchId]);

  useEffect(() => {
    if (initialGlobalId) setSelectedGlobalId(initialGlobalId);
  }, [initialGlobalId]);

  const batchFiltered = useMemo(() => {
    if (rangeKey === "all") return batches;
    const days = RANGE_OPTIONS.find(([key]) => key === rangeKey)?.[2] || 0;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    return batches.filter((batch) => {
      const created = timestampMs(batch.created_at);
      return created == null || created >= cutoff;
    });
  }, [batches, rangeKey]);

  const allTracks = useMemo(() => jobs.flatMap((job) =>
    (Array.isArray(job.tracklets) ? job.tracklets : [])
      .filter((track) => track && typeof track === "object")
      .map((track) => ({ ...track, job_id: job.job_id, camera_id: job.camera_id, batch_id: selectedBatchId })),
  ), [jobs, selectedBatchId]);
  const selectedTrack = allTracks.find((track) => localTrackKey(track) === selectedGlobalId)
    || allTracks.find((track) => track?.global_id === selectedGlobalId)
    || null;
  const selectedJourney = journeys.find((journey) =>
    (journey?.global_id && journey?.global_id === selectedTrack?.global_id)
    || journey?.vehicle_id === selectedTrack?.vehicle_id
    || journey?.vehicle_id === selectedTrack?.tracklet_id,
  );
  const selectedCameraIds = useMemo(
    () => selectedJourney?.cameras || (selectedTrack ? [selectedTrack.camera_id] : []),
    [selectedJourney, selectedTrack],
  );
  const visibleJobs = useMemo(() => jobs
    .filter((job) => pickedCams.includes(job.camera_id))
    .filter((job) => !followSelected || !selectedCameraIds.length || selectedCameraIds.includes(job.camera_id))
    .slice(0, CAMERA_LIMIT), [followSelected, jobs, pickedCams, selectedCameraIds]);

  const timeline = useMemo(() => {
    const enabled = jobs.filter((job) => visibleJobs.some((visible) => visible.job_id === job.job_id));
    const spans = enabled.map((job) => {
      const start = timestampMs(job.video?.start_time || job.start_time);
      const duration = videoDurationSeconds(job) || videoRefs.current[job.job_id]?.duration || 0;
      return start == null || duration <= 0 ? null : [start, start + duration * 1000];
    }).filter(Boolean);
    return spans.length
      ? { min: Math.min(...spans.map((span) => span[0])), max: Math.max(...spans.map((span) => span[1])) }
      : { min: 0, max: 0 };
  }, [jobs, videoReadyVersion, visibleJobs]);

  useEffect(() => {
    if (timeline.max > timeline.min && (masterTimeMs < timeline.min || masterTimeMs > timeline.max)) {
      setMasterTimeMs(timeline.min);
    }
  }, [masterTimeMs, timeline]);

  useEffect(() => {
    let active = true;
    visibleJobs.forEach((job) => {
      if (!job.video_id || streams[job.video_id] || errors[job.video_id]) return;
      getVideoStreamUrl(job.video_id)
        .then((response) => {
          if (!active) return;
          setStreams((previous) => ({ ...previous, [job.video_id]: resolveApiUrl(response.stream_url) }));
        })
        .catch((error) => {
          if (active) setErrors((previous) => ({ ...previous, [job.video_id]: error.message }));
        });
    });
    return () => { active = false; };
  }, [errors, streams, visibleJobs]);

  useEffect(() => {
    if (scrubbing) return undefined;
    visibleJobs.forEach((job) => {
      const video = videoRefs.current[job.job_id];
      const startMs = timestampMs(job.video?.start_time || job.start_time);
      if (!video || startMs == null || !Number.isFinite(video.duration)) return;
      const offsetSeconds = (masterTimeMs - startMs) / 1000;
      const target = Math.max(0, Math.min(video.duration, offsetSeconds));
      if (Math.abs(video.currentTime - target) > 0.35) {
        video.currentTime = target;
      }
      if (playing && offsetSeconds >= 0 && offsetSeconds <= video.duration) {
        video.playbackRate = speed;
        if (video.paused && !pendingPlay.current.has(job.job_id) && !failedPlay.current.has(job.job_id)) {
          startVideo(job, video);
        }
      } else {
        video.pause();
      }
    });
  }, [jobs, masterTimeMs, onNotify, playing, scrubbing, speed, videoReadyVersion, visibleJobs]);

  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    let frameId = 0;
    let lastTick = performance.now();
    const tick = (now) => {
      const elapsed = Math.max(0, now - lastTick);
      lastTick = now;
      setMasterTimeMs((current) => {
        const next = Math.min(timeline.max, current + elapsed * speed);
        if (next >= timeline.max) setPlaying(false);
        return next;
      });
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [playing, speed, timeline.max]);

  const toggleCamera = useCallback((cameraId) => {
    setPickedCams((current) => {
      if (current.includes(cameraId)) return current.filter((id) => id !== cameraId);
      if (current.length >= CAMERA_LIMIT) {
        onNotify?.("Tối đa xem 4 camera cùng lúc.");
        return current;
      }
      return [...current, cameraId];
    });
  }, [onNotify]);

  const selectTrack = useCallback((track) => {
    setSelectedGlobalId(localTrackKey(track));
    setFollowSelected(true);
  }, []);

  const jumpToTime = useCallback((timeMs) => {
    setPlaying(false);
    Object.values(videoRefs.current).forEach((video) => video?.pause());
    setMasterTimeMs(timeMs);
  }, []);

  function togglePlayback() {
    if (playing) {
      setPlaying(false);
      Object.values(videoRefs.current).forEach((video) => video?.pause());
    } else {
      if (timeline.max <= timeline.min) return;
      if (masterTimeMs >= timeline.max) setMasterTimeMs(timeline.min);
      visibleJobs.forEach((job) => {
        const video = videoRefs.current[job.job_id];
        if (!video) return;
        const startMs = timestampMs(job.video?.start_time || job.start_time);
        if (startMs == null) return;
        const offsetSeconds = (masterTimeMs - startMs) / 1000;
        if (Number.isFinite(video.duration)) {
          if (offsetSeconds < 0 || offsetSeconds > video.duration) {
            video.pause();
            return;
          }
          const target = Math.max(0, Math.min(video.duration, offsetSeconds));
          if (Math.abs(video.currentTime - target) > 0.35) video.currentTime = target;
        }
        video.playbackRate = speed;
        startVideo(job, video);
      });
      setPlaying(true);
    }
  }

  function openExpandedVideo(job) {
    const currentTime = videoRefs.current[job.job_id]?.currentTime || 0;
    setExpandedJob({ ...job, expandedStartAt: currentTime });
    setPlaying(false);
    Object.values(videoRefs.current).forEach((video) => video?.pause());
  }

  function stepFrame(direction) {
    const fps = Number(visibleJobs[0]?.video?.fps) > 0 ? Number(visibleJobs[0].video.fps) : 25;
    const nextMasterTime = Math.max(
      timeline.min,
      Math.min(timeline.max, masterTimeMs + direction * (1000 / fps)),
    );
    setPlaying(false);
    setMasterTimeMs(nextMasterTime);
    visibleJobs.forEach((job) => {
      const video = videoRefs.current[job.job_id];
      const startMs = timestampMs(job.video?.start_time || job.start_time);
      if (!video || startMs == null || !Number.isFinite(video.duration)) return;
      video.pause();
      video.currentTime = Math.max(0, Math.min(video.duration, (nextMasterTime - startMs) / 1000));
    });
  }

  function jumpToCamera(cameraId) {
    const match = allTracks.find((track) =>
      track?.camera_id === cameraId && localTrackKey(track) === selectedGlobalId,
    ) || allTracks.find((track) => track?.camera_id === cameraId && track?.global_id === selectedTrack?.global_id);
    const target = timestampMs(match?.t_start);
    if (target != null) setMasterTimeMs(target);
  }

  function retryStream(job) {
    failedPlay.current.delete(job.job_id);
    setErrors((previous) => {
      const next = { ...previous };
      delete next[job.video_id];
      return next;
    });
    setStreams((previous) => {
      const next = { ...previous };
      delete next[job.video_id];
      return next;
    });
  }

  const firstEventId = selectedJourney?.event_ids?.[0] || selectedTrack?.event_id;
  const cropPath = selectedTrack?.crop_url;
  const duration = Number(selectedTrack?.duration_s);
  const frameCount = Number(selectedTrack?.n_frames);

  return (
    <div className="page-stack videos-page">
      <header className="videos-heading">
        <div>
          <span className="eyebrow">PHÁT ĐỒNG BỘ ĐA CAMERA</span>
          <h1>Xem video</h1>
          <p>
            {batchName || "Chọn đợt xử lý"}
            {jobs.length > 0 && ` · ${jobs.length} camera chạy cùng giờ thực`}
            {" · Bấm vào khung xe để xem thông tin"}
          </p>
        </div>
        <div className="videos-heading-filters">
          <label>
            <span className="lbl">Đợt xử lý (Batch)</span>
            <select
              className="in"
              onChange={(event) => {
                setSelectedBatchId(event.target.value);
                sessionStorage.setItem("mtmct_active_batch", event.target.value);
              }}
              value={selectedBatchId}
            >
              <option value="">— Chọn đợt video —</option>
              {batchFiltered.map((batch) => (
                <option key={batch.batch_id} value={batch.batch_id}>
                  {batch.name || batch.batch_id} ({batch.uploaded_jobs || batch.total_jobs || 0} video)
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="lbl">Thời gian</span>
            <select className="in" onChange={(event) => setRangeKey(event.target.value)} value={rangeKey}>
              {RANGE_OPTIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
      </header>

      {loadError && <ErrorState message={loadError} />}
      {jobs.length ? (
        <>
          <section className="card video-sync-card">
            <div className="video-control-row">
              <div className="camera-pills">
                <strong>Camera đang xem ({visibleJobs.length}/{jobs.length})</strong>
                {jobs.map((job) => {
                  const hasVehicle = (job.tracklets || []).some((track) => {
                    const start = timestampMs(track.t_start);
                    const end = timestampMs(track.t_end) ?? start;
                    return start != null && end != null && masterTimeMs >= start && masterTimeMs <= end;
                  });
                  return (
                    <button
                      aria-pressed={pickedCams.includes(job.camera_id)}
                      className={`pill-btn ${pickedCams.includes(job.camera_id) ? "on" : ""} ${selectedTrack?.camera_id === job.camera_id ? "vehicle-on" : ""}`}
                      key={job.job_id}
                      onClick={() => toggleCamera(job.camera_id)}
                      type="button"
                    >
                      {job.camera_id}{selectedTrack?.camera_id === job.camera_id ? " · xe đang chọn" : hasVehicle ? " · có xe" : ""}
                    </button>
                  );
                })}
              </div>
              <label className="video-toggle">
                <input checked={followSelected} onChange={(event) => setFollowSelected(event.target.checked)} type="checkbox" />
                Theo xe đang chọn
              </label>
            </div>
            <div className="video-playback-row">
              <button className="btn pri btn-sm" onClick={togglePlayback} type="button">
                {playing ? <Pause size={15} /> : <Play size={15} />}
                {playing ? "Dừng" : "Phát"}
              </button>
              <button aria-label="Lùi một frame" className="btn btn-sm" disabled={playing} onClick={() => stepFrame(-1)} type="button">◀ 1</button>
              <button aria-label="Tiến một frame" className="btn btn-sm" disabled={playing} onClick={() => stepFrame(1)} type="button">1 ▶</button>
              <select aria-label="Tốc độ phát" className="in video-speed" onChange={(event) => setSpeed(Number(event.target.value))} value={speed}>
                {[0.5, 1, 1.5, 2].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
              </select>
              <time className="video-master-clock">{clock(masterTimeMs, true)}</time>
              <label className="video-toggle">
                <input checked={showAllBoxes} onChange={(event) => setShowAllBoxes(event.target.checked)} type="checkbox" />
                Hiện mọi khung
              </label>
            </div>
            <div className="video-scrubber">
              <input
                aria-label="Thời gian video đồng bộ"
                disabled={timeline.max <= timeline.min}
                max={timeline.max}
                min={timeline.min}
                onChange={(event) => setMasterTimeMs(Number(event.target.value))}
                onPointerDown={() => {
                  setScrubbing(true);
                  setPlaying(false);
                  Object.values(videoRefs.current).forEach((video) => video?.pause());
                }}
                onPointerUp={() => setScrubbing(false)}
                onPointerCancel={() => setScrubbing(false)}
                onKeyDown={() => {
                  setScrubbing(true);
                  setPlaying(false);
                  Object.values(videoRefs.current).forEach((video) => video?.pause());
                }}
                onKeyUp={() => setScrubbing(false)}
                onBlur={() => setScrubbing(false)}
                type="range"
                value={Math.max(timeline.min, Math.min(timeline.max, masterTimeMs))}
              />
              <div><span>{clock(timeline.min)}</span><span>{clock(timeline.max)}</span></div>
            </div>
          </section>

          <div className="video-workspace">
            <section className="video-grid-column">
              <div className="video-quad-grid">
                {visibleJobs.map((job) => (
                  <VideoTile
                    error={errors[job.video_id]}
                    isAdmin={isAdmin}
                    job={job}
                    key={job.job_id}
                    masterTimeMs={masterTimeMs}
                    onJumpToTime={jumpToTime}
                    onRetry={() => retryStream(job)}
                    onSelectTrack={selectTrack}
                    onMediaError={(event) => handleMediaError(job, event)}
                    onExpand={() => openExpandedVideo(job)}
                    onVideoReady={() => setVideoReadyVersion((version) => version + 1)}
                    playing={playing}
                    selectedTrack={selectedTrack}
                    showAllBoxes={showAllBoxes}
                    src={streams[job.video_id]}
                    videoReadyVersion={videoReadyVersion}
                    videoRefs={videoRefs}
                  />
                ))}
              </div>
              <p className="video-grid-note">Viền vàng là xe đang chọn. Cùng màu ở các camera là cùng một xe.</p>
            </section>

            <aside className="card selected-vehicle-card">
              <div className="selected-vehicle-heading">
                <span className="panel-kicker">CHI TIẾT</span>
                <h2>Xe đang chọn</h2>
              </div>
              {selectedTrack ? (
                <>
                  <div className="selected-vehicle-summary">
                    {cropPath ? (
                      <AuthImage alt="Ảnh xe đang chọn" className="selected-vehicle-image" path={cropPath} />
                    ) : (
                      <span className="selected-vehicle-image vehicle-fallback"><Car size={30} /></span>
                    )}
                    <div>
                      <strong>{selectedTrack.camera_id} · track #{selectedTrack.local_track_id ?? selectedTrack.tracklet_id}</strong>
                      <span>{labelVehicleType(selectedTrack.vehicle_type)} · {labelColor(selectedTrack.color)}</span>
                    </div>
                  </div>
                  <dl className="vehicle-details-grid">
                    <div><dt>Loại xe</dt><dd>{labelVehicleType(selectedTrack.vehicle_type)}</dd></div>
                    <div>
                      <dt>Thời gian</dt>
                      <dd>{clock(timestampMs(selectedTrack.t_start))} – {clock(timestampMs(selectedTrack.t_end))}</dd>
                    </div>
                    <div><dt>Độ dài</dt><dd>{Number.isFinite(duration) ? `${duration.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} s` : "—"}{Number.isFinite(frameCount) ? ` · ${frameCount} frame` : ""}</dd></div>
                    <div><dt>Vào → ra</dt><dd>{edgeLabel(selectedTrack.entry_edge)} → {edgeLabel(selectedTrack.exit_edge)}</dd></div>
                    <div><dt>Màu</dt><dd>{labelColor(selectedTrack.color)}{selectedTrack.color_conf != null ? ` · ${(Number(selectedTrack.color_conf) * 100).toFixed(0)}%` : ""}</dd></div>
                    <div><dt>Biển số</dt><dd>{selectedTrack.plate_text || "Chưa đọc được biển"}</dd></div>
                  </dl>
                  <div className="journey-link-block">
                    <strong>Ghép giữa camera</strong>
                    <div className="journey-link-meta">
                      <span>Mã xe</span>
                      <b title={selectedTrack?.global_id || selectedTrack?.tracklet_id}>
                        {shortGlobalId(selectedTrack?.global_id || selectedTrack?.tracklet_id)}
                      </b>
                    </div>
                    <span className="journey-camera-label">Camera đã qua</span>
                    <div className="journey-camera-pills">
                      {selectedCameraIds.map((cameraId) => (
                        <button className="pill-btn" key={cameraId} onClick={() => jumpToCamera(cameraId)} type="button">
                          {cameraId}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    className="btn pri video-open-journey"
                    disabled={!firstEventId}
                    onClick={() => onOpenJourney?.({
                      event_id: firstEventId,
                      batch_id: selectedBatchId,
                      global_id: selectedTrack?.global_id,
                      vehicle_id: selectedTrack.vehicle_id || selectedTrack.tracklet_id,
                    })}
                    type="button"
                  >
                    Mở hành trình
                  </button>
                  <small className="selected-tracklet-id">Tracklet: {selectedTrack.tracklet_id}</small>
                </>
              ) : (
                <div className="selected-vehicle-empty">
                  <Car size={30} />
                  <p>Chọn một khung xe để xem thông tin.</p>
                  {allTracks.slice(0, 5).map((track) => (
                    <button className="journey-suggestion" key={track?.tracklet_id} onClick={() => selectTrack(track)} type="button">
                      <span title={track?.global_id || track?.tracklet_id}>
                        {shortGlobalId(track?.global_id || track?.tracklet_id)}
                      </span>
                      <small>{track.camera_id} · {labelVehicleType(track.vehicle_type)}</small>
                    </button>
                  ))}
                </div>
              )}
            </aside>
          </div>
        </>
      ) : loadError ? null : (
        <EmptyState
          description="Chưa có video trong đợt đã chọn hoặc chưa có đợt video trong hệ thống."
          icon={VideoIcon}
          title="Chưa có video để phát"
        />
      )}
      {expandedJob && (
        <VideoModal
          error={errors[expandedJob.video_id]}
          isAdmin={isAdmin}
          onClose={() => setExpandedJob(null)}
          onRetry={() => retryStream(expandedJob)}
          sourceUrl={streams[expandedJob.video_id]}
          startAt={expandedJob.expandedStartAt || 0}
          videoId={expandedJob.video_id}
        />
      )}
    </div>
  );
}

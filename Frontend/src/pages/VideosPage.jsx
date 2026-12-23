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
const BOX_COLORS = ["#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#f97316", "#2dd4bf", "#c084fc"];

function localTrackKey(track) {
  return track.global_id || `tracklet:${track.tracklet_id}`;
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
  const key = localTrackKey(track);
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0;
  }
  return BOX_COLORS[Math.abs(hash) % BOX_COLORS.length];
}

function nearestFrameBoxes(boxMap, frame) {
  const nearestByTrack = new Map();
  for (let distance = 0; distance <= 2; distance += 1) {
    const frameCandidates = distance ? [frame - distance, frame + distance] : [frame];
    frameCandidates.forEach((candidateFrame) => {
      (boxMap.get(candidateFrame) || []).forEach((item) => {
        const key = localTrackKey(item.track);
        if (!nearestByTrack.has(key)) nearestByTrack.set(key, item);
      });
    });
  }
  return Array.from(nearestByTrack.values());
}

function VideoTile({
  job,
  src,
  error,
  isAdmin,
  selectedTrack,
  showAllBoxes,
  masterTimeMs,
  onSelectTrack,
  videoRefs,
  onVideoReady,
  onMediaError,
  onExpand,
  onRetry,
}) {
  const canvasRef = useRef(null);
  const videoElementRef = useRef(null);
  const activeHitboxes = useRef([]);
  const registerVideo = useCallback((element) => {
    videoElementRef.current = element;
    if (element) videoRefs.current[job.job_id] = element;
    else delete videoRefs.current[job.job_id];
  }, [job.job_id, videoRefs]);
  const tracklets = job.tracklets || [];
  const videoStartMs = timestampMs(job.video?.start_time || job.start_time);
  const fps = Number(job.video?.fps) > 0 ? Number(job.video.fps) : 25;
  const width = Number(job.video?.width) || 0;
  const height = Number(job.video?.height) || 0;
  const durationSeconds = videoDurationSeconds(job) || videoElementRef.current?.duration || 0;
  const boxMap = useMemo(() => {
    const map = new Map();
    tracklets.forEach((track) => {
      (track.boxes || []).forEach((box) => {
        if (!Array.isArray(box) || box.length < 5) return;
        const frame = Number(box[0]);
        if (!Number.isFinite(frame)) return;
        const items = map.get(frame) || [];
        items.push({ track, box: box.slice(1, 5).map(Number) });
        map.set(frame, items);
      });
    });
    return map;
  }, [tracklets]);
  const currentTrackSeconds = videoElementRef.current?.currentTime || 0;
  const hasFrame = videoStartMs != null && masterTimeMs >= videoStartMs
    && masterTimeMs <= videoStartMs + durationSeconds * 1000;
  const presence = tracklets.filter((track) => {
    const start = timestampMs(track.t_start);
    const end = timestampMs(track.t_end) ?? start;
    return start != null && end != null && masterTimeMs >= start && masterTimeMs <= end;
  });
  const fallbackPresence = presence.filter((track) => !track.boxes?.length);
  const camClock = videoStartMs == null ? null : videoStartMs + currentTrackSeconds * 1000;

  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoElementRef.current;
    if (!canvas || !video) return undefined;
    let animation = 0;
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const canvasWidth = Math.max(1, Math.round(rect.width * dpr));
      const canvasHeight = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
      }
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, canvasWidth, canvasHeight);
      activeHitboxes.current = [];
      const sourceWidth = video.videoWidth || width;
      const sourceHeight = video.videoHeight || height;
      if (sourceWidth && sourceHeight && boxMap.size) {
        const scale = Math.min(canvasWidth / sourceWidth, canvasHeight / sourceHeight);
        const drawWidth = sourceWidth * scale;
        const drawHeight = sourceHeight * scale;
        const offsetX = (canvasWidth - drawWidth) / 2;
        const offsetY = (canvasHeight - drawHeight) / 2;
        const frame = Math.round((video.currentTime || 0) * fps);
        const items = nearestFrameBoxes(boxMap, frame);
        items.forEach(({ track, box }) => {
          const [x1, y1, x2, y2] = box;
          const x = offsetX + x1 * scale;
          const y = offsetY + y1 * scale;
          const boxWidth = Math.max(0, (x2 - x1) * scale);
          const boxHeight = Math.max(0, (y2 - y1) * scale);
          const selected = selectedTrack && localTrackKey(track) === localTrackKey(selectedTrack);
          if (!showAllBoxes && !selected) return;
          const color = selected ? "#facc15" : trackColor(track);
          context.strokeStyle = color;
          context.lineWidth = (selected ? 3 : 2) * dpr;
          context.strokeRect(x, y, boxWidth, boxHeight);
          const label = `${labelVehicleType(track.vehicle_type)}${track.color ? ` · ${labelColor(track.color)}` : ""}${track.plate_text ? ` · ${track.plate_text}` : ""}`;
          context.font = `${11 * dpr}px "Be Vietnam Pro", sans-serif`;
          const labelWidth = Math.min(canvasWidth - 8 * dpr, context.measureText(label).width + 12 * dpr);
          const labelX = Math.max(4 * dpr, Math.min(x, canvasWidth - labelWidth - 4 * dpr));
          const labelY = Math.max(4 * dpr, y - 22 * dpr);
          context.fillStyle = selected ? "#facc15" : color;
          context.fillRect(labelX, labelY, labelWidth, 19 * dpr);
          context.fillStyle = "#101725";
          context.fillText(label, labelX + 6 * dpr, labelY + 13 * dpr, labelWidth - 10 * dpr);
          activeHitboxes.current.push({ track, x, y, width: boxWidth, height: boxHeight });
        });
      }
      animation = window.requestAnimationFrame(draw);
    };
    draw();
    return () => window.cancelAnimationFrame(animation);
  }, [boxMap, fps, height, selectedTrack, showAllBoxes, width]);

  function selectCanvasTrack(event) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratioX = canvas.width / rect.width;
    const ratioY = canvas.height / rect.height;
    const x = (event.clientX - rect.left) * ratioX;
    const y = (event.clientY - rect.top) * ratioY;
    const hit = activeHitboxes.current.findLast
      ? activeHitboxes.current.findLast((item) => x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height)
      : [...activeHitboxes.current].reverse().find((item) => x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height);
    if (hit) onSelectTrack(hit.track);
    else onExpand();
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
              className={`video-overlay-canvas ${boxMap.size ? "clickable" : ""}`}
              onClick={selectCanvasTrack}
              ref={canvasRef}
            />
          </>
        ) : (
          <div className="video-loading">Đang nạp luồng phát video…</div>
        )}
        <div className="video-stage-top">
          <span>{job.camera_id} · {labelView(job.view)}</span>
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
        {fallbackPresence.length > 0 && (
          <div className="video-presence-chips">
            {fallbackPresence.map((track) => (
              <button
                className={`video-presence-chip ${selectedTrack && localTrackKey(selectedTrack) === localTrackKey(track) ? "selected" : ""}`}
                key={track.tracklet_id}
                onClick={() => onSelectTrack(track)}
                style={{ "--track-color": trackColor(track) }}
                type="button"
              >
                {track.global_id || track.tracklet_id}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="video-tile-caption">
        <strong>{job.camera_id}</strong>
        <span>{formatDate(job.start_time)}</span>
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
        const detailsByJob = new Map((batch.jobs || []).map((job) => [job.job_id, job]));
        const mergedJobs = (overlay.jobs || []).map((job) => ({ ...detailsByJob.get(job.job_id), ...job }));
        setJobs(mergedJobs);
        setJourneys(overlay.journeys || []);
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
    (job.tracklets || []).map((track) => ({ ...track, job_id: job.job_id, camera_id: job.camera_id, batch_id: selectedBatchId })),
  ), [jobs, selectedBatchId]);
  const selectedTrack = allTracks.find((track) => localTrackKey(track) === selectedGlobalId)
    || allTracks.find((track) => track.global_id === selectedGlobalId)
    || null;
  const selectedJourney = journeys.find((journey) =>
    (journey.global_id && journey.global_id === selectedTrack?.global_id)
    || journey.vehicle_id === selectedTrack?.vehicle_id
    || journey.vehicle_id === selectedTrack?.tracklet_id,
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
    setMasterTimeMs((current) => Math.max(timeline.min, Math.min(timeline.max, current + direction * (1000 / fps))));
  }

  function jumpToCamera(cameraId) {
    const match = allTracks.find((track) =>
      track.camera_id === cameraId && localTrackKey(track) === selectedGlobalId,
    ) || allTracks.find((track) => track.camera_id === cameraId && track.global_id === selectedTrack?.global_id);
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
                    onRetry={() => retryStream(job)}
                    onSelectTrack={selectTrack}
                    onMediaError={(event) => handleMediaError(job, event)}
                    onExpand={() => openExpandedVideo(job)}
                    onVideoReady={() => setVideoReadyVersion((version) => version + 1)}
                    selectedTrack={selectedTrack}
                    showAllBoxes={showAllBoxes}
                    src={streams[job.video_id]}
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
                      <b>{selectedTrack.global_id || selectedTrack.tracklet_id}</b>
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
                      global_id: selectedTrack.global_id,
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
                    <button className="journey-suggestion" key={track.tracklet_id} onClick={() => selectTrack(track)} type="button">
                      <span>{track.global_id || track.tracklet_id}</span>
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

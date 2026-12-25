import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Car, Download, Maximize2, Pause, Play, RefreshCw, Video as VideoIcon,
} from "lucide-react";
import {
  getBatchDetails, getBatchVideoOverlays, getVideoStreamUrl, resolveApiUrl,
} from "../api.js";
import { AuthImage, EmptyState, ErrorState, Modal } from "../components/SharedUI.jsx";
import { formatClipLabel, formatDate } from "../lib/format.js";
import { COLOR_HEX, labelColor, labelVehicleType, labelView } from "../lib/labels.js";
import {
  buildBoxIndex, drawFrameOverlay, hitTestBoxes, isTouchEvent, localTrackKey, parseKeyframeBox, trackColor,
  watchPresentedFrames,
} from "../lib/trackOverlay.js";

const CAMERA_LIMIT = 4;

function shortGlobalId(globalId) {
  const value = String(globalId || "");
  return value.match(/(G\d+)$/i)?.[1] || value;
}

function mediaErrorMessage(event) {
  const mediaErrorCode = event.currentTarget.error?.code;
  return mediaErrorCode === 3 || mediaErrorCode === 4
    ? "Trình duyệt không giải mã được định dạng video này."
    : "Không tải được video. Kiểm tra video còn trong thời hạn lưu trữ.";
}

// "Xe máy · 59X1-234.56" or "Ô tô · chưa đọc biển": no internal ids for users.
function vehicleLabel(track) {
  return `${labelVehicleType(track?.vehicle_type)} · ${track?.plate_text || "chưa đọc biển"}`;
}

// Tag on the box, as in the engine's result video: "2 xe máy", "1 ô tô 50E07225".
function boxLabel(track) {
  const number = Number(track?.local_track_id);
  const prefix = track?.local_track_id != null && Number.isInteger(number) ? `${number} ` : "";
  const plate = track?.plate_text ? ` ${track.plate_text}` : "";
  return `${prefix}${labelVehicleType(track?.vehicle_type).toLowerCase()}${plate}`;
}

function boxSwatch(track) {
  return track?.color ? COLOR_HEX[labelColor(track.color)] || null : null;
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

function jobHasBoxes(job) {
  return job.has_boxes ?? (Array.isArray(job.tracklets) && job.tracklets.some((track) => track?.boxes?.length));
}

function mediaTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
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
  const boxIndexes = useMemo(
    () => tracklets.map(buildBoxIndex).filter((index) => index.boxes.length),
    [tracklets],
  );
  const currentTrackSeconds = videoElementRef.current?.currentTime || 0;
  const hasFrame = videoStartMs != null && masterTimeMs >= videoStartMs
    && masterTimeMs <= videoStartMs + durationSeconds * 1000;
  const presence = tracklets.filter((track) => {
    const start = timestampMs(track.t_start);
    const end = timestampMs(track.t_end) ?? start;
    return start != null && end != null && masterTimeMs >= start && masterTimeMs <= end;
  });
  const hasBoxes = jobHasBoxes(job);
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
    const stopFrameWatch = watchPresentedFrames(video, redraw);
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
      stopFrameWatch();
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
    activeHitboxes.current = drawFrameOverlay(canvas, video, {
      boxIndexes,
      fps,
      width,
      height,
      selectedKey: selectedTrack ? localTrackKey(selectedTrack) : null,
      showAll: showAllBoxes,
      label: boxLabel,
      swatch: boxSwatch,
      visible: hasFrame,
    });
  };
  drawOverlayRef.current = drawOverlay;

  useEffect(() => {
    drawOverlayRef.current();
  }, [boxIndexes, hasFrame, masterTimeMs, selectedTrack, showAllBoxes, videoReadyVersion]);

  function hitAt(event) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return hitTestBoxes(activeHitboxes.current, event.clientX - rect.left, event.clientY - rect.top, { touch: isTouchEvent(event) });
  }

  // A box selects its vehicle; empty space clears the selection and does nothing else.
  function selectCanvasTrack(event) {
    const hit = hitAt(event);
    onSelectTrack(hit?.track || null, job.camera_id);
  }

  function updateCanvasCursor(event) {
    const hit = hitAt(event);
    event.currentTarget.style.cursor = hit ? "pointer" : "default";
    event.currentTarget.title = hit ? vehicleLabel(hit.track) : "";
  }

  return (
    <article className="video-tile">
      <div className={`video-stage ${!hasFrame && src ? "no-frame" : ""}`}>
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
        <span className="video-stage-frame">khung {String(Math.round(currentTrackSeconds * fps)).padStart(4, "0")}</span>
        <span className="video-stage-clock">{clock(camClock)}</span>
        {!hasFrame && src && <div className="video-no-frame">Chưa có hình tại thời điểm này</div>}
        {src && (
          <button aria-label="Mở video lớn" className="video-expand-button" onClick={onExpand} title="Mở video lớn" type="button">
            <Maximize2 size={15} />
          </button>
        )}
      </div>
      <div className="video-tile-caption">
        <div className="video-tile-caption-heading">
          <div className="video-tile-name" title={isAdmin ? job.video_id : undefined}>
            <strong>{job.camera_id}{job.view && job.view !== "unknown" ? ` · ${labelView(job.view)}` : ""}</strong>
            {isAdmin && <span className="video-tile-system-id">{job.original_filename || job.video_id}</span>}
          </div>
          <div className="video-tile-meta">
            <span>{formatDate(job.start_time)}</span>
            {isAdmin && src && (
              <a className="video-download" download={`${job.video_id}.mp4`} href={src} title="Tải video gốc">
                <Download size={13} /> Tải video gốc
              </a>
            )}
          </div>
        </div>
        {!hasBoxes && fallbackPresence.length > 0 && (
          <div className="video-legacy-footer">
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
                        onSelectTrack(track, job.camera_id);
                        if (sampleBox && videoStartMs != null) {
                          onJumpToTime(videoStartMs + (sampleBox.frame / fps) * 1000);
                        }
                      }}
                      style={{ "--track-color": trackColor(track) }}
                      title={isAdmin ? (sampleBox ? `${id} · tới khung hình ${sampleBox.frame}` : id) : undefined}
                      type="button"
                    >
                      {vehicleLabel(track)}
                    </button>
                  );
                })}
              </div>
          </div>
        )}
      </div>
    </article>
  );
}

// Large view of one camera: draws the same boxes as the tile and lets the user pick vehicles in it.
function ExpandedVideo({
  job, src, error, isAdmin, startAt, selectedTrack, showAllBoxes, onSelectTrack, onRetry, onClose,
}) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const hitboxes = useRef([]);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(startAt || 0);
  const [duration, setDuration] = useState(0);
  const fps = Number(job.video?.fps) > 0 ? Number(job.video.fps) : 25;
  const boxIndexes = useMemo(
    () => (Array.isArray(job.tracklets) ? job.tracklets : [])
      .filter((track) => track && typeof track === "object")
      .map(buildBoxIndex)
      .filter((index) => index.boxes.length),
    [job.tracklets],
  );
  const selectedKey = selectedTrack ? localTrackKey(selectedTrack) : null;
  const videoStartMs = timestampMs(job.video?.start_time || job.start_time);
  const drawRef = useRef(() => {});
  drawRef.current = () => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;
    hitboxes.current = drawFrameOverlay(canvas, video, {
      boxIndexes,
      fps,
      width: Number(job.video?.width) || 0,
      height: Number(job.video?.height) || 0,
      selectedKey,
      showAll: showAllBoxes,
      label: boxLabel,
      swatch: boxSwatch,
    });
  };

  useEffect(() => watchPresentedFrames(videoRef.current, () => drawRef.current()), [src]);

  useEffect(() => {
    let frameId = 0;
    const tick = () => {
      drawRef.current();
      const video = videoRef.current;
      if (video) setTime(video.currentTime);
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, []);

  function close() {
    onClose(videoRef.current?.currentTime ?? time);
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function step(direction) {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.pause();
    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + direction / fps));
  }

  function hitAt(event) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return hitTestBoxes(hitboxes.current, event.clientX - rect.left, event.clientY - rect.top, { touch: isTouchEvent(event) });
  }

  const title = `Camera ${job.camera_id}${job.view && job.view !== "unknown" ? ` · ${labelView(job.view)}` : ""}`;
  const clockNow = videoStartMs == null ? null : videoStartMs + time * 1000;
  const shownTrack = selectedTrack;

  return (
    <Modal className="video-expanded-modal" onClose={close} title={title} wide>
      <div className="video-modal-bar">
        <span className="muted-hint">
          {isAdmin ? `${job.original_filename || job.video_id} · ` : ""}Bấm vào khung xe để xem thông tin
        </span>
        <div className="video-modal-actions">
          <button className="btn btn-sm" onClick={onRetry} type="button"><RefreshCw size={13} /> Làm mới link phát</button>
          {isAdmin && src && (
            <a className="btn btn-sm" download={`${job.video_id}.mp4`} href={src}><Download size={13} /> Tải video gốc</a>
          )}
        </div>
      </div>
      <div className="video-expanded-layout">
        <div className="video-expanded-main">
          <div className="video-stage video-expanded-stage">
            {error ? (
              <div className="video-stage-error"><ErrorState message={error} onRetry={onRetry} /></div>
            ) : src ? (
              <>
                <video
                  aria-label={`Video ${job.camera_id}`}
                  className="video-player"
                  muted
                  onLoadedMetadata={(event) => {
                    const video = event.currentTarget;
                    setDuration(Number.isFinite(video.duration) ? video.duration : 0);
                    if (startAt > 0 && Number.isFinite(video.duration)) video.currentTime = Math.min(startAt, video.duration);
                  }}
                  onPause={() => setPlaying(false)}
                  onPlay={() => setPlaying(true)}
                  playsInline
                  preload="auto"
                  ref={videoRef}
                  src={src}
                />
                <canvas
                  aria-label={`Khung xe camera ${job.camera_id}`}
                  className="video-overlay-canvas"
                  onClick={(event) => {
                    const hit = hitAt(event);
                    onSelectTrack(hit?.track || null, job.camera_id);
                  }}
                  onMouseMove={(event) => {
                    const hit = hitAt(event);
                    event.currentTarget.style.cursor = hit ? "pointer" : "default";
                    event.currentTarget.title = hit ? vehicleLabel(hit.track) : "";
                  }}
                  ref={canvasRef}
                />
              </>
            ) : (
              <div className="video-loading">Đang nạp luồng phát video…</div>
            )}
          </div>
          <div className="video-expanded-controls">
            <button className="btn pri btn-sm" disabled={!src || Boolean(error)} onClick={togglePlay} type="button">
              {playing ? <Pause size={15} /> : <Play size={15} />}
              {playing ? "Dừng" : "Phát"}
            </button>
            <button aria-label="Lùi một khung hình" className="btn btn-sm" disabled={playing || !src} onClick={() => step(-1)} type="button">◀ 1</button>
            <button aria-label="Tiến một khung hình" className="btn btn-sm" disabled={playing || !src} onClick={() => step(1)} type="button">1 ▶</button>
            <input
              aria-label="Vị trí trong video"
              className="video-expanded-seek"
              disabled={!duration}
              max={duration || 0}
              min={0}
              onChange={(event) => {
                const video = videoRef.current;
                if (video) video.currentTime = Number(event.target.value);
              }}
              step={1 / fps}
              type="range"
              value={Math.min(time, duration || 0)}
            />
            <span className="video-expanded-time">{mediaTime(time)} / {mediaTime(duration)} · {clock(clockNow)}</span>
          </div>
        </div>
        <aside className="video-expanded-info">
          {shownTrack ? (
            <>
              <strong>{vehicleLabel(shownTrack)}</strong>
              <dl>
                <div><dt>Camera</dt><dd>{shownTrack.camera_id || job.camera_id}</dd></div>
                <div><dt>Loại xe</dt><dd>{labelVehicleType(shownTrack.vehicle_type)}</dd></div>
                <div><dt>Thời gian</dt><dd>{clock(timestampMs(shownTrack.t_start))} – {clock(timestampMs(shownTrack.t_end))}</dd></div>
                <div><dt>Màu</dt><dd>{labelColor(shownTrack.color)}</dd></div>
                <div><dt>Biển số</dt><dd>{shownTrack.plate_text || "Chưa đọc được biển"}</dd></div>
              </dl>
            </>
          ) : (
            <p>Chưa chọn xe. Bấm vào một khung xe trên video.</p>
          )}
        </aside>
      </div>
    </Modal>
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
  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [masterTimeMs, setMasterTimeMs] = useState(0);
  const [videoReadyVersion, setVideoReadyVersion] = useState(0);
  const [expandedJob, setExpandedJob] = useState(null);
  const videoRefs = useRef({});
  const pendingPlay = useRef(new Set());
  const failedPlay = useRef(new Set());

  function handleMediaError(job, event) {
    const message = mediaErrorMessage(event);
    setErrors((previous) => ({ ...previous, [job.video_id]: message }));
  }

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

  const allTracks = useMemo(() => jobs.flatMap((job) =>
    (Array.isArray(job.tracklets) ? job.tracklets : [])
      .filter((track) => track && typeof track === "object")
      .map((track) => ({ ...track, job_id: job.job_id, camera_id: job.camera_id, batch_id: selectedBatchId })),
  ), [jobs, selectedBatchId]);
  const selectedTrack = allTracks.find((track) => localTrackKey(track) === selectedGlobalId && track.camera_id === selectedCameraId)
    || allTracks.find((track) => localTrackKey(track) === selectedGlobalId)
    || allTracks.find((track) => track?.global_id === selectedGlobalId)
    || null;
  const legacyBatch = jobs.length > 0 && !jobs.some(jobHasBoxes);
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

  const selectTrack = useCallback((track, cameraId) => {
    if (!track) {
      setSelectedGlobalId("");
      setSelectedCameraId("");
      return;
    }
    setSelectedGlobalId(localTrackKey(track));
    setSelectedCameraId(cameraId || track.camera_id || "");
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

  // Closing the large view keeps the chosen vehicle and moves every camera to the moment being watched.
  function closeExpandedVideo(seconds) {
    const startMs = timestampMs(expandedJob?.video?.start_time || expandedJob?.start_time);
    if (startMs != null && Number.isFinite(seconds)) setMasterTimeMs(startMs + seconds * 1000);
    setExpandedJob(null);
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

  const selectedBatch = batches.find((batch) => batch.batch_id === selectedBatchId) || null;
  // Vehicles on screen now come first, so old batches without boxes can still be picked from the list.
  const suggestedTracks = useMemo(() => {
    const visibleCameraIds = new Set(visibleJobs.map((job) => job.camera_id));
    const onScreen = allTracks.filter((track) => {
      const start = timestampMs(track.t_start);
      const end = timestampMs(track.t_end) ?? start;
      return visibleCameraIds.has(track.camera_id) && start != null && masterTimeMs >= start && masterTimeMs <= end;
    });
    const rest = allTracks.filter((track) => !onScreen.includes(track));
    return [...onScreen, ...rest].slice(0, legacyBatch ? 8 : 5);
  }, [allTracks, legacyBatch, masterTimeMs, visibleJobs]);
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
            {selectedBatch ? formatClipLabel(selectedBatch, isAdmin) : "Chọn đoạn video"}
            {" · Bấm vào khung xe để xem thông tin"}
          </p>
        </div>
        <div className="videos-heading-filters">
          <label>
            <span className="lbl">Đoạn video</span>
            <select
              className="in"
              onChange={(event) => {
                setSelectedBatchId(event.target.value);
                sessionStorage.setItem("mtmct_active_batch", event.target.value);
              }}
              value={selectedBatchId}
            >
              <option value="">— Chọn đoạn video —</option>
              {batches.map((batch) => (
                <option key={batch.batch_id} value={batch.batch_id}>
                  {formatClipLabel(batch, isAdmin)}
                </option>
              ))}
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
              <button aria-label="Lùi một khung hình" className="btn btn-sm" disabled={playing} onClick={() => stepFrame(-1)} type="button">◀ 1</button>
              <button aria-label="Tiến một khung hình" className="btn btn-sm" disabled={playing} onClick={() => stepFrame(1)} type="button">1 ▶</button>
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
              {legacyBatch && (
                <p className="video-legacy-note">
                  Đợt này xử lý bằng engine cũ nên không có khung xe để bấm. Chọn xe trong danh sách bên phải.
                </p>
              )}
              <div className={`video-quad-grid cams-${visibleJobs.length}`}>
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
                <div>
                  <span className="panel-kicker">CHI TIẾT</span>
                  <h2>Xe đang chọn</h2>
                </div>
                {selectedTrack && (
                  <button className="text-button" onClick={() => selectTrack(null)} type="button">Bỏ chọn</button>
                )}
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
                      <strong>{vehicleLabel(selectedTrack)}</strong>
                      <span>{selectedTrack.camera_id} · {labelColor(selectedTrack.color)}</span>
                    </div>
                  </div>
                  <dl className="vehicle-details-grid">
                    <div><dt>Loại xe</dt><dd>{labelVehicleType(selectedTrack.vehicle_type)}</dd></div>
                    <div>
                      <dt>Thời gian</dt>
                      <dd>{clock(timestampMs(selectedTrack.t_start))} – {clock(timestampMs(selectedTrack.t_end))}</dd>
                    </div>
                    <div><dt>Độ dài</dt><dd>{Number.isFinite(duration) ? `${duration.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} s` : "—"}{Number.isFinite(frameCount) ? ` · ${frameCount} khung hình` : ""}</dd></div>
                    <div><dt>Vào → ra</dt><dd>{edgeLabel(selectedTrack.entry_edge)} → {edgeLabel(selectedTrack.exit_edge)}</dd></div>
                    <div><dt>Màu</dt><dd>{labelColor(selectedTrack.color)}{selectedTrack.color_conf != null ? ` · ${(Number(selectedTrack.color_conf) * 100).toFixed(0)}%` : ""}</dd></div>
                    <div><dt>Biển số</dt><dd>{selectedTrack.plate_text || "Chưa đọc được biển"}</dd></div>
                  </dl>
                  <div className="journey-link-block">
                    <strong>Ghép giữa camera</strong>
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
                  {isAdmin && (
                    <small className="selected-tracklet-id">
                      Mã xe {shortGlobalId(selectedTrack.global_id) || "—"} · Tracklet {selectedTrack.tracklet_id}
                    </small>
                  )}
                </>
              ) : (
                <div className="selected-vehicle-empty">
                  <Car size={30} />
                  <p>Chọn một khung xe để xem thông tin.</p>
                  {suggestedTracks.map((track) => (
                    <button className="journey-suggestion" key={`${track.camera_id}-${track?.tracklet_id}`} onClick={() => selectTrack(track, track.camera_id)} type="button">
                      <span title={isAdmin ? track?.global_id || track?.tracklet_id : undefined}>
                        {vehicleLabel(track)}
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
        <ExpandedVideo
          error={errors[expandedJob.video_id]}
          isAdmin={isAdmin}
          job={expandedJob}
          onClose={closeExpandedVideo}
          onRetry={() => retryStream(expandedJob)}
          onSelectTrack={selectTrack}
          selectedTrack={selectedTrack}
          showAllBoxes={showAllBoxes}
          src={streams[expandedJob.video_id]}
          startAt={expandedJob.expandedStartAt || 0}
        />
      )}
    </div>
  );
}

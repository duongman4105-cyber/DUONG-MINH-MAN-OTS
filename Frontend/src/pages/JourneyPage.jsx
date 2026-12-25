import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, MoreHorizontal, RotateCcw, Split, Video } from "lucide-react";
import {
  getBatchDetails, getBatchTopology, getBatchVideoOverlaysCached, getVideoStreamUrl, resolveApiUrl,
} from "../api.js";
import PhotoViewer from "../components/PhotoViewer.jsx";
import { AuthImage, EmptyState } from "../components/SharedUI.jsx";
import { formatDuration, formatTimeOnly } from "../lib/format.js";
import { findRoute } from "../lib/journeyOrder.js";
import { describeColor, describePlate, normalizePlate } from "../lib/journeys.js";
import { labelColor, labelConfidence, labelVehicleType } from "../lib/labels.js";
import {
  SELECTED_BOX_COLOR, buildBoxIndex, drawTrackBox, prepareOverlayCanvas, resolveTrackBox, videoFrameAt,
} from "../lib/trackOverlay.js";

// Seconds of video kept before the vehicle enters and after it leaves.
const SEGMENT_PAD_SECONDS = 1;

function vehicleTitle(track) {
  const type = labelVehicleType(track.vehicle_type);
  const kind = track.color ? `${type} ${labelColor(track.color).toLowerCase()}` : type;
  return { kind, plate: track.plate_text || "" };
}

function cameraName(cameras, camId, event) {
  return cameras?.find((camera) => camera.cam_id === camId)?.cam_name || event?.cam_name || camId || "Camera";
}

// Text between two stops of the strip.
function stepNote(previous, stop, topology) {
  if (stop.together) return { text: "thấy cùng lúc", late: false };
  if (previous.t_out == null || stop.t_in == null) return { text: "", late: false };
  const gap = (stop.t_in - previous.t_out) / 1000;
  const route = findRoute(topology, previous.cam_id, stop.cam_id);
  const maxGap = Number(route?.max_s);
  return {
    text: `sau ${Math.max(0, Math.round(gap))} giây`,
    late: Boolean(route) && Number.isFinite(maxGap) && gap > maxGap,
  };
}

function stopPlate(stop) {
  return stop.events.map((ev) => ev.plate_text).find(Boolean) || "";
}

function StopVideo({ track, stop, event, title, cameraId }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const frameRef = useRef(0);
  const [jobs, setJobs] = useState(null);
  const [overlay, setOverlay] = useState(null);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [outOfRange, setOutOfRange] = useState(false);
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    let active = true;
    setJobs(null);
    setOverlay(null);
    getBatchDetails(track.batch_id)
      .then((res) => { if (active) setJobs(res.jobs || []); })
      .catch(() => { if (active) setJobs([]); });
    getBatchVideoOverlaysCached(track.batch_id)
      .then((res) => { if (active) setOverlay(res); })
      .catch(() => { if (active) setOverlay({ jobs: [] }); });
    return () => { active = false; };
  }, [track.batch_id]);

  const job = jobs?.find((item) => item.camera_id === cameraId) || null;
  const overlayJob = overlay?.jobs?.find((item) => item.camera_id === cameraId) || null;
  const tracklet = useMemo(() => {
    const list = Array.isArray(overlayJob?.tracklets) ? overlayJob.tracklets : [];
    return list.find((item) => item.event_id === event?.event_id)
      || list.find((item) => stop.event_ids?.includes(item.event_id))
      || null;
  }, [overlayJob, event?.event_id, stop.event_ids]);
  const boxIndex = useMemo(
    () => (tracklet?.boxes?.length ? buildBoxIndex(tracklet) : null),
    [tracklet],
  );
  const fps = Number(overlayJob?.video?.fps) || 0;
  const hasBoxes = Boolean(overlayJob?.has_boxes && boxIndex?.boxes.length && fps);

  const startMs = Date.parse(overlayJob?.video?.start_time || job?.start_time || "");
  const segment = Number.isFinite(startMs) && stop.t_in != null
    ? {
      from: Math.max(0, (stop.t_in - startMs) / 1000 - SEGMENT_PAD_SECONDS),
      to: ((stop.t_out ?? stop.t_in) - startMs) / 1000 + SEGMENT_PAD_SECONDS,
    }
    : null;

  useEffect(() => {
    setSrc("");
    setError("");
    setOutOfRange(false);
    setEnded(false);
    if (jobs && !job?.video_id) {
      setError("Chưa có video gốc cho camera này.");
      return undefined;
    }
    if (!job?.video_id) return undefined;
    let active = true;
    getVideoStreamUrl(job.video_id)
      .then((res) => { if (active) setSrc(resolveApiUrl(res.stream_url)); })
      .catch((err) => { if (active) setError(err.message || "Không tải được video."); });
    return () => { active = false; };
  }, [jobs, job?.video_id, stop.cam_id, stop.t_in]);

  const draw = () => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;
    const prepared = prepareOverlayCanvas(
      canvas,
      video.videoWidth || overlayJob?.video?.width,
      video.videoHeight || overlayJob?.video?.height,
    );
    if (!prepared?.frame || !hasBoxes) return;
    const item = resolveTrackBox(boxIndex, videoFrameAt(video, fps));
    if (!item) return;
    drawTrackBox(prepared.context, prepared.rect, prepared.frame, item.box, {
      color: SELECTED_BOX_COLOR,
      selected: true,
      label: track.plate_text || labelVehicleType(track.vehicle_type),
    });
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [src]);

  useEffect(() => {
    drawRef.current();
  }, [hasBoxes, boxIndex]);

  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  function tick() {
    const video = videoRef.current;
    if (!video) return;
    if (segment && video.currentTime >= segment.to) {
      video.pause();
      setEnded(true);
    }
    drawRef.current();
    if (!video.paused) frameRef.current = requestAnimationFrame(tick);
  }

  function handleLoaded(e) {
    const video = e.currentTarget;
    const duration = Number.isFinite(video.duration) ? video.duration : Number(overlayJob?.video?.duration_s);
    if (segment && Number.isFinite(duration) && segment.from > duration) {
      setOutOfRange(true);
      video.pause();
      return;
    }
    if (segment) video.currentTime = segment.from;
    video.play().catch(() => {});
  }

  function replay() {
    const video = videoRef.current;
    if (!video || !segment) return;
    setEnded(false);
    video.currentTime = segment.from;
    video.play().catch(() => {});
  }

  const note = !overlay
    ? ""
    : !overlayJob?.has_boxes ? "Đợt này không có khung xe" : !hasBoxes ? "Không có khung cho xe này ở camera này" : "";

  return (
    <section className="card journey-video">
      <h2 className="journey-video-title">{title}</h2>
      {error ? (
        <div className="journey-video-empty">{error}</div>
      ) : outOfRange ? (
        <div className="journey-video-empty">Video không có đoạn này</div>
      ) : src ? (
        <div className="journey-video-stage">
          <video
            className="journey-video-player"
            controls
            key={src}
            muted
            onError={() => setError("Không phát được video của camera này.")}
            onLoadedMetadata={handleLoaded}
            onPause={() => { cancelAnimationFrame(frameRef.current); drawRef.current(); }}
            onPlay={() => { setEnded(false); cancelAnimationFrame(frameRef.current); frameRef.current = requestAnimationFrame(tick); }}
            onSeeked={() => drawRef.current()}
            onTimeUpdate={() => drawRef.current()}
            playsInline
            ref={videoRef}
            src={src}
          />
          <canvas aria-hidden="true" className="journey-video-canvas" ref={canvasRef} />
        </div>
      ) : (
        <div className="journey-video-empty">Đang tải video…</div>
      )}
      <div className="journey-video-foot">
        {note && <span className="journey-video-note">{note}</span>}
        {ended && !outOfRange && (
          <button className="btn pri btn-sm" onClick={replay} type="button">
            <RotateCcw size={13} /> Phát lại đoạn này
          </button>
        )}
      </div>
    </section>
  );
}

export default function JourneyPage({
  track,
  cameras,
  isAdmin,
  onBack,
  backPage,
  onSplitJourney,
  onReportWrong,
  onOpenMultiVideo,
}) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [photo, setPhoto] = useState(null);
  const [topology, setTopology] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const stops = useMemo(() => {
    if (!track?.events?.length) return [];
    const source = track.stops?.length
      ? track.stops
      : track.events.map((ev) => ({ cam_id: ev.cam_id, t_in: Date.parse(ev.timestamp), t_out: Date.parse(ev.t_end || ev.timestamp), event_ids: [ev.event_id] }));
    return source.map((stop) => {
      const events = track.events.filter((ev) => stop.event_ids?.includes(ev.event_id));
      return { ...stop, events, event: events.find((ev) => ev.image_path) || events[0] || null };
    }).filter((stop) => stop.event);
  }, [track]);

  useEffect(() => {
    const focus = stops.findIndex((stop) => stop.event_ids?.includes(track?.focusEventId));
    setSelectedIdx(Math.max(0, focus));
    setPhoto(null);
    setMenuOpen(false);
    setTopology(null);
    if (!track?.batch_id) return undefined;
    let active = true;
    getBatchTopology(track.batch_id)
      .then((value) => { if (active) setTopology(value); })
      .catch(() => { if (active) setTopology(null); });
    return () => { active = false; };
  }, [track, stops]);

  useEffect(() => {
    const move = (e) => {
      if (photo || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, select, textarea, video, [contenteditable]")) return;
      if (e.key === "ArrowLeft") setSelectedIdx((i) => Math.max(0, i - 1));
      if (e.key === "ArrowRight") setSelectedIdx((i) => Math.min(stops.length - 1, i + 1));
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, [photo, stops.length]);

  const backLabel = backPage === "events" ? "Quay lại nhật ký" : backPage === "my-reports" ? "Quay lại báo cáo" : "Quay lại";
  if (!track || !stops.length) {
    return (
      <div className="page-stack">
        <div className="journey-top">
          <button className="btn btn-sm" onClick={onBack} type="button"><ArrowLeft size={14} /> {backLabel}</button>
        </div>
        <EmptyState
          description="Hãy chọn một phương tiện ở trang Tổng quan hoặc Tìm xe để xem hành trình."
          title="Chưa chọn phương tiện"
        />
      </div>
    );
  }

  const current = stops[Math.min(selectedIdx, stops.length - 1)];
  const currentEvent = current.event;
  const photos = stops.flatMap((stop) => stop.events.filter((ev) => ev.image_path));
  const heroEvent = currentEvent?.image_path ? currentEvent : photos[0] || null;
  const conf = labelConfidence(track.score);
  const { kind, plate } = vehicleTitle(track);
  const mismatch = Boolean(track.plate_others?.length || track.color_others?.length);
  const trackPlate = normalizePlate(track.plate_text);
  const durationSeconds = Number.isFinite(track.duration_seconds)
    ? track.duration_seconds
    : (Date.parse(track.end_time) - Date.parse(track.start_time)) / 1000;
  const vehicleCode = track.global_id || track.vehicle_id || "";

  return (
    <div className="page-stack journey-page">
      <div className="journey-top">
        <button className="btn btn-sm" onClick={onBack} type="button"><ArrowLeft size={14} /> {backLabel}</button>
        {isAdmin && (
          <div className="journey-menu">
            <button
              aria-expanded={menuOpen}
              aria-label="Thêm thao tác"
              className="icon-button"
              onClick={() => setMenuOpen((open) => !open)}
              type="button"
            >
              <MoreHorizontal size={17} />
            </button>
            {menuOpen && (
              <div className="journey-menu-pop" role="menu">
                <button
                  className="btn btn-sm btn-danger-outline"
                  disabled={stops.length < 2}
                  onClick={() => { setMenuOpen(false); onSplitJourney?.(track, currentEvent); }}
                  role="menuitem"
                  type="button"
                >
                  <Split size={13} /> Tách camera này khỏi hành trình
                </button>
                {vehicleCode && (
                  <div className="journey-menu-code">
                    <span>Mã xe</span>
                    <code>{vehicleCode}</code>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <section className="card journey-head">
        <button
          aria-label="Xem ảnh xe"
          className="journey-hero"
          disabled={!heroEvent}
          onClick={() => heroEvent && setPhoto(heroEvent)}
          type="button"
        >
          <AuthImage className="journey-hero-img" path={heroEvent?.image_path} />
        </button>
        <div className="journey-head-text">
          <h1 className="journey-title">
            {kind} · {plate || <span className="journey-no-plate">chưa đọc biển</span>}
          </h1>
          <p className="journey-meta">
            {stops.length} camera · {formatTimeOnly(track.start_time)}–{formatTimeOnly(track.end_time)}
            {" · "}{formatDuration(durationSeconds)}{" · "}
            <span className={conf.tone === "ok" ? "journey-conf-ok" : "journey-conf-warn"}>{conf.text}</span>
          </p>
          {mismatch && <p className="journey-mismatch">{describePlate(track)} · {describeColor(track)}</p>}
        </div>
      </section>

      <section className="card journey-route" aria-label="Hành trình qua các camera">
        <ol className="journey-strip">
          {stops.map((stop, index) => {
            const step = index > 0 ? stepNote(stops[index - 1], stop, topology) : null;
            const read = stopPlate(stop);
            const otherRead = read && trackPlate && normalizePlate(read) !== trackPlate;
            const name = cameraName(cameras, stop.cam_id, stop.event);
            return (
              <li className="journey-strip-item" key={stop.cam_id}>
                {step && (
                  <span className={`journey-step ${step.late ? "late" : ""}`}>
                    {step.text}{step.late && " · lâu hơn bình thường"}
                  </span>
                )}
                <button
                  aria-current={index === selectedIdx ? "step" : undefined}
                  className={`journey-stop ${index === selectedIdx ? "on" : ""}`}
                  onClick={() => setSelectedIdx(index)}
                  type="button"
                >
                  <AuthImage className="journey-stop-img" path={stop.event?.image_path} />
                  <span className="journey-stop-text">
                    <strong>{name === stop.cam_id ? stop.cam_id : `${stop.cam_id} · ${name}`}</strong>
                    <span>{formatTimeOnly(stop.t_in != null ? new Date(stop.t_in).toISOString() : stop.event?.timestamp)}</span>
                    {otherRead && <span className="journey-stop-read">đọc {read}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </section>

      <StopVideo
        cameraId={current.cam_id}
        event={currentEvent}
        key={`${track.key || vehicleCode}-${current.cam_id}`}
        stop={current}
        title={`${cameraName(cameras, current.cam_id, currentEvent)} · ${formatTimeOnly(currentEvent?.timestamp)}`}
        track={track}
      />

      <div className="journey-actions">
        <button className="btn btn-sm" onClick={() => onOpenMultiVideo?.(track.batch_id)} type="button">
          <Video size={13} /> Xem các camera cùng lúc
        </button>
        {!isAdmin && onReportWrong && (
          <button className="btn btn-sm btn-warn-soft" onClick={() => onReportWrong(track, currentEvent)} type="button">
            <AlertTriangle size={13} /> Báo ghép sai
          </button>
        )}
      </div>

      {photo && (
        <PhotoViewer
          current={photo}
          events={photos}
          isAdmin={isAdmin}
          onClose={() => setPhoto(null)}
          onSelect={setPhoto}
        />
      )}
    </div>
  );
}

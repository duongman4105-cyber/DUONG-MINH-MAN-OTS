import { useEffect, useState } from "react";
import { ArrowLeft, AlertTriangle, Play, Split, Video } from "lucide-react";
import { getBatchDetails, getBatchTopology, getVideoStreamUrl, resolveApiUrl } from "../api.js";
import PhotoViewer from "../components/PhotoViewer.jsx";
import TrajectoryViewer from "../components/TrajectoryViewer.jsx";
import { AuthImage, EmptyState } from "../components/SharedUI.jsx";
import { cameraGapSeconds, formatDuration, formatTimeOnly } from "../lib/format.js";
import { describeColor, describePlate } from "../lib/journeys.js";
import { labelColor, labelConfidence, labelVehicleType } from "../lib/labels.js";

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
  const [batchJobs, setBatchJobs] = useState([]);
  const [streamSrc, setStreamSrc] = useState("");
  const [streamErr, setStreamErr] = useState("");
  const [streamLoading, setStreamLoading] = useState(false);
  const [seekSeconds, setSeekSeconds] = useState(0);

  useEffect(() => {
    setSelectedIdx(Math.max(0, track?.events?.findIndex((ev) => ev.event_id === track.focusEventId) ?? 0));
    setStreamSrc("");
    setStreamErr("");
    setBatchJobs([]);
    setTopology(null);
    setPhoto(null);
    if (!track?.batch_id) {
      return undefined;
    }
    let active = true;
    getBatchDetails(track.batch_id)
      .then((res) => {
        if (active) setBatchJobs(res.jobs || []);
      })
      .catch(() => {});
    getBatchTopology(track.batch_id)
      .then((value) => {
        if (active) setTopology(value);
      })
      .catch(() => {
        if (active) setTopology(null);
      });
    return () => { active = false; };
  }, [track]);

  const currentEv = track?.events?.[selectedIdx] || null;
  const matchingJob = batchJobs.find((j) => j.camera_id === currentEv?.cam_id);

  useEffect(() => {
    if (!currentEv || !matchingJob?.video_id) {
      setStreamSrc("");
      setStreamLoading(false);
      setStreamErr(currentEv ? "Chưa tìm thấy video gốc cho lần xuất hiện này." : "");
      return undefined;
    }
    let active = true;
    setStreamErr("");
    setStreamSrc("");
    setStreamLoading(true);
    const jobStart = Date.parse(matchingJob.start_time || "");
    const evTime = Date.parse(currentEv.timestamp || "");
    const offset = Number.isFinite(jobStart) && Number.isFinite(evTime) ? Math.max(0, (evTime - jobStart) / 1000 - 1) : 0;
    setSeekSeconds(offset);

    getVideoStreamUrl(matchingJob.video_id)
      .then((res) => {
        if (!active) return;
        const url = resolveApiUrl(res.stream_url);
        setStreamSrc(url);
      })
      .catch((err) => {
        if (active) setStreamErr(err.message);
      })
      .finally(() => {
        if (active) setStreamLoading(false);
      });
    return () => { active = false; };
  }, [currentEv, matchingJob?.video_id, matchingJob?.start_time]);

  if (!track) {
    return (
      <div className="page-stack">
        <button className="btn" onClick={onBack} style={{ alignSelf: "flex-start" }} type="button">
          <ArrowLeft size={15} /> Quay lại danh sách xe
        </button>
        <EmptyState
          description="Hãy chọn một phương tiện ở trang Tổng quan hoặc Tìm xe để xem hành trình chi tiết."
          title="Chưa chọn phương tiện"
        />
      </div>
    );
  }

  const conf = labelConfidence(track.score, isAdmin);
  const photos = track.events.filter((ev) => ev.image_path);
  const seenTogether = new Set((track.stops || []).filter((stop) => stop.together).map((stop) => stop.cam_id));

  return (
    <div className="page-stack">
      <button className="btn btn-sm" onClick={onBack} style={{ alignSelf: "flex-start" }} type="button">
        <ArrowLeft size={14} /> {backPage === "events" ? "Quay lại nhật ký" : backPage === "my-reports" ? "Quay lại báo cáo" : "Quay lại"}
      </button>

      <section className="card" style={{ padding: 20, display: "flex", flexWrap: "wrap", gap: 18, alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
          <div className="field-stack">
            <AuthImage className="journey-hero-crop" path={currentEv?.image_path || photos[0]?.image_path} />
            {photos.length > 0 && <button className="btn btn-sm" onClick={() => setPhoto(currentEv?.image_path ? currentEv : photos[0])}>
              Xem ảnh ({photos.length})
            </button>}
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 24 }}>
                {labelVehicleType(track.vehicle_type)} {labelColor(track.color)} · {track.plate_text || "Chưa đọc được biển"}
              </h1>
              {isAdmin && track.global_id && <span className="plate-chip">{track.global_id}</span>}
            </div>
            <span style={{ color: "#5b6672", fontSize: 14 }}>
              {describePlate(track)} · {describeColor(track)}
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 18, fontSize: 14 }}>
              <span>Đi qua <b>{track.camera_count} camera</b></span>
              <span>Lần đầu <b>{formatTimeOnly(track.start_time)}</b></span>
              <span>Lần cuối <b>{formatTimeOnly(track.end_time)}</b></span>
              <span>Tổng <b>{formatDuration(track.duration_seconds)}</b></span>
              <span style={{ color: conf.tone === "ok" ? "#157347" : "#b45309", fontWeight: 700 }}>{conf.text}</span>
            </div>
          </div>
        </div>
      </section>

      <section className="card" style={{ padding: 18, display: "grid", gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>Đường đi qua các camera</h2>
        {track.events.length > 0 && <TrajectoryViewer key={track.key} events={track.events} cameras={cameras}
          seenTogether={seenTogether} topology={topology} index={selectedIdx} onSelect={setSelectedIdx} />}
        <div className="route-chain">
          {track.events.map((ev, idx) => {
            const prev = idx > 0 ? track.events[idx - 1] : null;
            const gap = cameraGapSeconds(prev, ev);
            const together = prev && prev.cam_id !== ev.cam_id && seenTogether.has(ev.cam_id);
            return (
              <div className="route-step-wrap" key={ev.event_id}>
                {together ? <span className="route-gap">thấy cùng lúc →</span>
                  : gap !== null && <span className="route-gap">{gap < 0 ? "trùng" : "sau"} {Math.abs(gap).toFixed(1)}s →</span>}
                <button
                  className={`route-node ${idx === selectedIdx ? "on" : ""}`}
                  onClick={() => setSelectedIdx(idx)}
                  type="button"
                >
                  <strong>{ev.cam_id}</strong>
                  <span>{formatTimeOnly(ev.timestamp)}</span>
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {photo && <PhotoViewer events={photos} current={photo} onSelect={setPhoto} onClose={() => setPhoto(null)} />}
      <div className="journey-grid">
        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>Các lần xuất hiện ({track.events.length})</h2>
          {track.events.map((ev, idx) => (
            <button
              className={`card appearance-card ${idx === selectedIdx ? "on" : ""}`}
              key={ev.event_id}
              onClick={() => setSelectedIdx(idx)}
              type="button"
            >
              <AuthImage className="app-crop" path={ev.image_path} />
              <div style={{ display: "grid", gap: 3, textAlign: "left" }}>
                <strong>{ev.cam_id} · {formatTimeOnly(ev.timestamp)}</strong>
                <span style={{ fontSize: 13, color: "#5b6672" }}>Biển: {ev.plate_text || "chưa đọc được"}</span>
                <span style={{ fontSize: 12.5, color: "#5b6672" }}>Màu: {labelColor(ev.color)}</span>
              </div>
            </button>
          ))}
        </div>

        <section className="card" style={{ padding: 18, display: "grid", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 17 }}>
              Video {currentEv?.cam_id || "—"} {matchingJob?.video_id ? `· ${matchingJob.video_id}` : ""}
            </h2>
            <span style={{ fontSize: 13, color: "#5b6672" }}>
              <Play size={13} style={{ verticalAlign: "middle" }} /> Tua sẵn tới 1 giây trước khi xe vào
            </span>
          </div>

          {streamErr ? (
            <div className="inline-error">{streamErr}</div>
          ) : streamSrc ? (
            <video
              autoPlay
              className="video-player"
              controls
              key={streamSrc}
              onLoadedMetadata={(e) => {
                if (Number.isFinite(e.currentTarget.duration) && seekSeconds > 0) {
                  e.currentTarget.currentTime = Math.min(seekSeconds, e.currentTarget.duration);
                }
              }}
              src={streamSrc}
            />
          ) : streamLoading ? (
            <div style={{ display: "grid", placeItems: "center", minHeight: 240, background: "#101725", color: "#cbd5e1", borderRadius: 8 }}>
              Đang tải luồng phát video…
            </div>
          ) : (
            <div style={{ display: "grid", placeItems: "center", minHeight: 240, background: "#101725", color: "#98a2b3", borderRadius: 8 }}>
              Chưa có video gốc cho camera này.
            </div>
          )}

          {(isAdmin || onReportWrong) && <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, padding: "10px 14px", background: "#f8fafc", borderRadius: 8 }}>
            <span style={{ fontSize: 14 }}>Xe trong video {currentEv?.cam_id} không phải xe này?</span>
            {isAdmin ? (
              <button
                disabled={track.events.length < 2}
                onClick={() => onSplitJourney(track, currentEv)}
                className="btn btn-sm btn-danger-outline"
                type="button"
              >
                <Split size={13} /> Tách {currentEv?.cam_id} khỏi hành trình
              </button>
            ) : (
              <button
                className="btn btn-sm"
                onClick={() => onReportWrong(track, currentEv)}
                style={{ color: "#b45309", borderColor: "#f5c27a" }}
                type="button"
              >
                <AlertTriangle size={13} /> Báo ghép sai
              </button>
            )}
          </div>}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              className="btn btn-sm"
              disabled={selectedIdx === 0}
              onClick={() => setSelectedIdx((i) => Math.max(0, i - 1))}
              type="button"
            >
              ← Camera trước
            </button>
            <button
              className="btn btn-sm"
              disabled={selectedIdx >= track.events.length - 1}
              onClick={() => setSelectedIdx((i) => Math.min(track.events.length - 1, i + 1))}
              type="button"
            >
              Camera sau →
            </button>
            <button className="btn btn-sm" onClick={() => onOpenMultiVideo?.(track?.batch_id)} type="button">
              <Video size={13} /> Xem các camera cùng lúc
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

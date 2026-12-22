import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Pause, Play, Video } from "lucide-react";
import { getBatchDetails, getVideoStreamUrl, resolveApiUrl } from "../api.js";
import { EmptyState, ErrorState } from "../components/SharedUI.jsx";
import { formatDate } from "../lib/format.js";

export default function VideosPage({ batches, initialBatchId, isAdmin, onNotify }) {
  const [selectedBatchId, setSelectedBatchId] = useState(() => initialBatchId || batches[0]?.batch_id || "");
  const [jobs, setJobs] = useState([]);
  const [pickedCams, setPickedCams] = useState([]);
  const [streams, setStreams] = useState({});
  const [errors, setErrors] = useState({});
  const [playing, setPlaying] = useState(false);
  const videoRefs = useRef({});

  useEffect(() => {
    if (!selectedBatchId && batches[0]?.batch_id) {
      setSelectedBatchId(batches[0].batch_id);
    }
  }, [batches, selectedBatchId]);

  useEffect(() => {
    if (!selectedBatchId) {
      setJobs([]);
      return undefined;
    }
    let active = true;
    getBatchDetails(selectedBatchId)
      .then((res) => {
        if (!active) return;
        const jobList = res.jobs || [];
        setJobs(jobList);
        setPickedCams(jobList.slice(0, 4).map((j) => j.camera_id));
      })
      .catch(() => {
        if (active) setJobs([]);
      });
    return () => { active = false; };
  }, [selectedBatchId]);

  const visibleJobs = useMemo(
    () => jobs.filter((j) => pickedCams.includes(j.camera_id)).slice(0, 4),
    [jobs, pickedCams],
  );

  useEffect(() => {
    let active = true;
    visibleJobs.forEach((job) => {
      if (!job.video_id || streams[job.video_id] || errors[job.video_id]) return;
      getVideoStreamUrl(job.video_id)
        .then((res) => {
          if (!active) return;
          const url = resolveApiUrl(res.stream_url);
          setStreams((prev) => ({ ...prev, [job.video_id]: url }));
        })
        .catch((err) => {
          if (!active) return;
          setErrors((prev) => ({ ...prev, [job.video_id]: err.message }));
        });
    });
    return () => { active = false; };
  }, [visibleJobs, streams, errors]);

  function toggleCam(camId) {
    setPickedCams((prev) => {
      if (prev.includes(camId)) return prev.filter((c) => c !== camId);
      if (prev.length >= 4) {
        onNotify?.("Tối đa xem 4 camera cùng lúc.");
        return prev;
      }
      return [...prev, camId];
    });
  }

  function togglePlayAll() {
    const next = !playing;
    setPlaying(next);
    Object.values(videoRefs.current).forEach((el) => {
      if (!el) return;
      if (next) el.play().catch(() => {});
      else el.pause();
    });
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">PHÁT ĐỒNG BỘ ĐA CAMERA</span>
          <h1>Xem video</h1>
          <span className="page-sub">Chọn tối đa 4 camera chạy cùng giờ thực tế theo đợt quay.</span>
        </div>
        <div className="heading-actions">
          <select
            className="in"
            onChange={(e) => setSelectedBatchId(e.target.value)}
            value={selectedBatchId}
          >
            <option value="">— Chọn đợt video —</option>
            {batches.map((b) => (
              <option key={b.batch_id} value={b.batch_id}>
                {b.name || b.batch_id} ({b.uploaded_jobs || 0} video)
              </option>
            ))}
          </select>
        </div>
      </div>

      {jobs.length ? (
        <>
          <section className="card" style={{ padding: 14, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <span className="lbl" style={{ marginRight: 4 }}>Camera (tối đa 4):</span>
              {jobs.map((j) => (
                <button
                  className={`pill-btn ${pickedCams.includes(j.camera_id) ? "on" : ""}`}
                  key={j.job_id}
                  onClick={() => toggleCam(j.camera_id)}
                  type="button"
                >
                  {j.camera_id}
                </button>
              ))}
            </div>
            <button className="btn pri btn-sm" onClick={togglePlayAll} type="button">
              {playing ? <Pause size={14} /> : <Play size={14} />}
              {playing ? "Tạm dừng đồng bộ" : "Phát tất cả cùng lúc"}
            </button>
          </section>

          <div className="video-quad-grid">
            {visibleJobs.map((job) => {
              const src = streams[job.video_id];
              const err = errors[job.video_id];
              return (
                <article className="card" key={job.job_id} style={{ padding: 14, display: "grid", gap: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div>
                      <strong>{job.camera_id} · {job.video_id}</strong>
                      <div style={{ fontSize: 12.5, color: "#5b6672" }}>Bắt đầu: {formatDate(job.start_time)}</div>
                    </div>
                    {isAdmin && src && (
                      <a className="btn btn-sm" download={`${job.video_id}.mp4`} href={src}>
                        <Download size={13} /> Tải
                      </a>
                    )}
                  </div>
                  {err ? (
                    <ErrorState message={err} onRetry={() => setErrors((p) => { const n = { ...p }; delete n[job.video_id]; return n; })} />
                  ) : src ? (
                    <video
                      className="video-player"
                      controls
                      ref={(el) => { videoRefs.current[job.job_id] = el; }}
                      src={src}
                    />
                  ) : (
                    <div style={{ display: "grid", placeItems: "center", height: 220, background: "#101725", color: "#98a2b3", borderRadius: 8 }}>
                      Đang nạp luồng phát video…
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </>
      ) : (
        <EmptyState
          description="Chưa có video nào trong đợt đã chọn hoặc chưa có đợt video trong hệ thống."
          icon={Video}
          title="Chưa có video để phát"
        />
      )}
    </div>
  );
}

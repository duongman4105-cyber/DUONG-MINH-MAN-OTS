import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, RotateCcw, Sparkles, Video, ZoomIn } from "lucide-react";
import {
  deleteMatchDecision,
  getBatchDetails,
  listBatchTracklets,
  listCandidates,
  listMatchDecisions,
  runBatchMatch,
  saveMatchDecision,
} from "../api.js";
import { AuthImage, EmptyState, ErrorState, LoadingSkeleton, Modal, StatusBadge } from "../components/SharedUI.jsx";
import { labelColor, labelVehicleType } from "../lib/labels.js";
import { formatDateTimeSeconds, formatTimeOnly } from "../lib/format.js";
import { buildReviewItems, itemsForFilter } from "../lib/reviewQueue.js";

function matchScore(score) {
  return score != null && score !== "" && Number.isFinite(Number(score)) ? Number(score).toFixed(2) : "—";
}

// Plain-language reading of the internal match score; the raw number goes into the tooltip.
function matchScoreText(score) {
  if (score == null || score === "" || !Number.isFinite(Number(score))) return "—";
  const value = Number(score);
  if (value >= 1) return "Rất giống, nhưng xung đột với cặp khác";
  if (value >= 0) return "Khá giống";
  return "Ít giống";
}

function scoreTitle(score) {
  const value = matchScore(score);
  return value === "—" ? undefined : `Điểm ghép ${value}`;
}

// Vehicle type and time of the first vehicle in a pair; parts with no data are left out.
function queueDetail(cand, evA) {
  const rawType = evA?.vehicle_type || (Array.isArray(cand.vehicle_type) ? cand.vehicle_type[0] : cand.vehicle_type);
  const parts = [];
  if (rawType) parts.push(labelVehicleType(rawType));
  if (evA?.timestamp) parts.push(formatTimeOnly(evA.timestamp));
  return parts.length ? parts.join(" · ") : "—";
}

export default function ReviewPage({ batches, initialBatchId, pendingAllBatches, onRefreshGlobal, onOpenVideo, onAskConfirm, onNotify }) {
  const [batchId, setBatchId] = useState(() => initialBatchId || batches[0]?.batch_id || "");
  const requestId = useRef(0);
  const [term, setTerm] = useState("");
  const [candidates, setCandidates] = useState([]);
  const [decisions, setDecisions] = useState([]);
  const [eventsMap, setEventsMap] = useState(new Map());
  const [jobs, setJobs] = useState([]);
  const [statusFilter, setStatusFilter] = useState("pending");
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    if (!batchId && batches[0]?.batch_id) setBatchId(batches[0].batch_id);
  }, [batches, batchId]);

  const loadBatchReview = useCallback(async ({ reuseDetails = false } = {}) => {
    const id = ++requestId.current;
    if (!batchId) {
      setLoading(false);
      setError("");
      setCandidates([]);
      setDecisions([]);
      setEventsMap(new Map());
      setJobs([]);
      setSelectedId(null);
      return;
    }
    setLoading(true);
    setError("");
    setDecisions([]);
    try {
      const [candRes, batchRes, decisionRes] = await Promise.all([
        listCandidates(batchId, "all", { reuseDetails }),
        getBatchDetails(batchId),
        listMatchDecisions(batchId),
      ]);
      if (requestId.current !== id) return;
      let tracklets = candRes.tracklets;
      if (!reuseDetails && !tracklets && decisionRes.data?.length) {
        tracklets = await listBatchTracklets(batchId);
        if (requestId.current !== id) return;
      }
      setCandidates(candRes.data || []);
      setDecisions(decisionRes.data || []);
      setJobs(batchRes.jobs || []);
      if (!reuseDetails || tracklets) {
        setEventsMap(new Map(Object.entries(tracklets || {})));
      }
    } catch (err) {
      if (requestId.current === id) setError(err.message);
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    setCandidates([]);
    setSelectedId(null);
    setTerm("");
    loadBatchReview();
    return () => { requestId.current += 1; };
  }, [loadBatchReview]);

  const reviewItems = useMemo(() => buildReviewItems(candidates, decisions, eventsMap), [candidates, decisions, eventsMap]);

  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase();
    return itemsForFilter(reviewItems, statusFilter).filter((c) => (!q || [c.tracklet_a, c.tracklet_b, c.camera_a, c.camera_b, c.global_id_a, c.global_id_b,
        eventsMap.get(c.tracklet_a)?.plate_text, eventsMap.get(c.tracklet_b)?.plate_text]
        .some((value) => value?.toLowerCase().includes(q))));
  }, [reviewItems, statusFilter, term, eventsMap]);

  useEffect(() => {
    if (!filtered.some((c) => c.id === selectedId)) {
      setSelectedId(filtered[0]?.id ?? null);
    }
  }, [filtered, selectedId]);

  const pendingHere = reviewItems.pending.length;
  const current = filtered.find((c) => c.id === selectedId) || null;
  const currentIndex = filtered.findIndex((c) => c.id === selectedId);
  const evA = current ? eventsMap.get(current.tracklet_a) : null;
  const evB = current ? eventsMap.get(current.tracklet_b) : null;
  const jobA = jobs.find((j) => j.camera_id === (current?.camera_a || evA?.cam_id));
  const jobB = jobs.find((j) => j.camera_id === (current?.camera_b || evB?.cam_id));

  function exportDecisionsCsv() {
    const columns = ["tracklet_a", "tracklet_b", "decision", "decided_by", "updated_at"];
    const escapeCsv = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const csv = [
      columns.join(","),
      ...decisions.map((decision) => columns.map((column) => escapeCsv(decision[column])).join(",")),
    ].join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "decisions.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 500);
    onNotify(`Đã xuất ${decisions.length} quyết định đã lưu.`);
  }

  const saveDraft = useCallback(async (cand, decision) => {
    if (!cand || saving) return;
    setSaving(true);
    try {
      await saveMatchDecision(batchId, {
        tracklet_a: cand.tracklet_a,
        tracklet_b: cand.tracklet_b,
        decision,
      });
      await loadBatchReview({ reuseDetails: true });
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSaving(false);
    }
  }, [batchId, saving, loadBatchReview, onNotify]);

  async function undoDecision(cand) {
    if (!cand || saving) return;
    setSaving(true);
    try {
      await deleteMatchDecision(batchId, cand.tracklet_a, cand.tracklet_b);
      await loadBatchReview({ reuseDetails: true });
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSaving(false);
    }
  }

  function applyAllAndRematch() {
    onAskConfirm({
      title: "Áp dụng quyết định và ghép lại đợt?",
      body: `Hệ thống sẽ dùng các quyết định đã duyệt để ghép lại hành trình xe trong đợt "${batchId}".`,
      ok: "Chạy ghép lại",
      onOk: async () => {
        setSaving(true);
        try {
          await runBatchMatch(batchId);
          onNotify("Đã chạy ghép lại đợt theo quyết định duyệt.");
          await Promise.all([loadBatchReview(), onRefreshGlobal()]);
        } catch (err) {
          onNotify(err.message, true);
        } finally {
          setSaving(false);
        }
      },
    });
  }

  useEffect(() => {
    const onKey = (e) => {
      if (!current || e.target instanceof HTMLElement && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (k === "s") { e.preventDefault(); saveDraft(current, "same"); }
      if (k === "d") { e.preventDefault(); saveDraft(current, "different"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, saveDraft]);

  return (
    <div className="page-stack review-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">KIỂM TRA CẶP NGHI VẤN</span>
          <h1>Duyệt ghép</h1>
          {batchId && !loading && !error && (
            <p className="page-heading-note">
              {pendingHere.toLocaleString("vi-VN")} cặp của đợt này
              {pendingAllBatches != null && ` · ${Number(pendingAllBatches).toLocaleString("vi-VN")} cặp ở mọi đợt`}
            </p>
          )}
        </div>
        <div className="heading-actions">
          <select
            className="in"
            onChange={(e) => {
              setDecisions([]);
              setBatchId(e.target.value);
            }}
            disabled={saving}
            value={batchId}
          >
            <option value="">— Chọn đợt video —</option>
            {batches.map((b) => (
              <option key={b.batch_id} value={b.batch_id}>
                {b.name || b.batch_id}
              </option>
            ))}
          </select>
          <button
            className="btn"
            disabled={!batchId || !decisions.length}
            onClick={exportDecisionsCsv}
            type="button"
          >
            <Download size={14} /> Xuất danh sách quyết định ({decisions.length})
          </button>
          <button className="btn pri" disabled={!batchId || saving} onClick={applyAllAndRematch} type="button">
            <Sparkles size={14} /> Áp dụng &amp; ghép lại
          </button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={loadBatchReview} />}

      <div className="review-layout">
        <aside className="card" style={{ padding: 14, display: "grid", gap: 10, alignContent: "start" }}>
          <div className="review-row">
            <strong style={{ fontSize: 15 }}>{statusFilter === "pending" ? "Hàng chờ" : "Cặp xe"} ({filtered.length}) · Đã duyệt {decisions.length}</strong>
            <select aria-label="Lọc theo trạng thái duyệt" className="in" onChange={(e) => setStatusFilter(e.target.value)} style={{ minHeight: 34 }} value={statusFilter}>
              <option value="pending">Chờ duyệt</option>
              <option value="reviewed">Đã duyệt</option>
              <option value="same">Cùng xe</option>
              <option value="different">Khác xe</option>
              <option value="all">Tất cả</option>
            </select>
          </div>
          <input className="in" type="search" placeholder="Mã xe, camera, biển số"
            aria-label="Lọc cặp xe" value={term} onChange={(e) => setTerm(e.target.value)} />
          {loading ? (
            <LoadingSkeleton rows={4} />
          ) : filtered.length ? (
            <div className="review-queue">
              {filtered.map((c) => (
                <button
                  className={`queue-card ${c.id === selectedId ? "on" : ""}`}
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  type="button"
                >
                  <div className="review-row">
                    <strong>{c.camera_a || "—"} → {c.camera_b || "—"}</strong>
                    <StatusBadge status={c.status} />
                  </div>
                  <span className="table-subtext" title={`${c.tracklet_a || "—"} → ${c.tracklet_b || "—"}`}>
                    {queueDetail(c, eventsMap.get(c.tracklet_a))}
                  </span>
                  {c.decided_at ? (
                    <span className="table-subtext">Duyệt {formatDateTimeSeconds(c.decided_at)}{c.decided_by ? ` · ${c.decided_by}` : ""}</span>
                  ) : (
                    <span className="table-subtext" title={scoreTitle(c.score)}>{matchScoreText(c.score)}</span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            statusFilter === "pending" ? (
              <EmptyState description="Không có cặp nghi vấn nào đang chờ duyệt." icon={CheckCircle2} title="Hàng chờ trống" />
            ) : (
              <EmptyState description="Chưa có cặp nào được duyệt ở trạng thái đã chọn." icon={CheckCircle2} title="Chưa có cặp đã duyệt" />
            )
          )}
        </aside>

        <section className="card review-comparison">
          {current ? (
            <>
              <div className="review-pair-nav">
                <button
                  className="btn btn-sm"
                  disabled={currentIndex <= 0}
                  onClick={() => setSelectedId(filtered[currentIndex - 1]?.id ?? null)}
                  type="button"
                >
                  ‹ Cặp trước
                </button>
                <strong>{currentIndex + 1} / {filtered.length}</strong>
                <button
                  className="btn btn-sm"
                  disabled={currentIndex >= filtered.length - 1}
                  onClick={() => setSelectedId(filtered[currentIndex + 1]?.id ?? null)}
                  type="button"
                >
                  Cặp sau ›
                </button>
              </div>
              <div className="review-summary">
                <span title={scoreTitle(current.score)}>Mức giống <strong>{matchScoreText(current.score)}</strong></span>
                <span>Lý do duyệt · {current.kind || "Chưa có thông tin"}</span>
                {current.decided_at && (
                  <span>Đã duyệt <strong>{current.status === "same" ? "Cùng xe" : "Khác xe"}</strong> · {formatDateTimeSeconds(current.decided_at)}{current.decided_by ? ` · ${current.decided_by}` : ""}</span>
                )}
                {current.status !== "pending" && (
                  <button className="btn btn-sm" disabled={saving} onClick={() => undoDecision(current)} type="button">
                    <RotateCcw size={14} /> Hoàn tác quyết định
                  </button>
                )}
              </div>
              <div className="compare-pair-grid">
                {[
                  { side: "Xe A", cam: current.camera_a || evA?.cam_id, tracklet: current.tracklet_a, crop: current.crop_a || evA?.image_path, ev: evA, job: jobA },
                  { side: "Xe B", cam: current.camera_b || evB?.cam_id, tracklet: current.tracklet_b, crop: current.crop_b || evB?.image_path, ev: evB, job: jobB },
                ].map((item) => (
                  <article className="card review-vehicle" key={item.side}>
                    <div className="review-row">
                      <strong title={item.tracklet || undefined}>{item.side} · {item.cam || "Camera"}</strong>
                      <span className="plate-chip">{item.ev?.plate_text || "Chưa đọc biển"}</span>
                    </div>
                    <button
                      aria-label={`Phóng to ảnh ${item.side}`}
                      className="review-crop-button"
                      onClick={() => setLightboxOpen(true)}
                      type="button"
                    >
                      <AuthImage className="review-large-crop" path={item.crop} />
                      {item.crop && <ZoomIn className="zoom-badge" aria-hidden="true" />}
                    </button>
                    <div style={{ fontSize: 13.5, color: "#5b6672", display: "grid", gap: 2 }}>
                      <span>Giờ xe qua <strong>{formatTimeOnly(item.ev?.timestamp)}</strong></span>
                      <span>Loại: <b>{labelVehicleType(item.ev?.vehicle_type)}</b> · Màu: <b>{labelColor(item.ev?.color)}</b></span>
                    </div>
                    <button
                      aria-label={`Xem video ${item.cam}`}
                      className="btn btn-sm"
                      disabled={!item.job?.video_id}
                      onClick={() => {
                        const offset = (Date.parse(item.ev?.timestamp) - Date.parse(item.job?.start_time)) / 1000;
                        if (!item.job?.video_id) return;
                        onOpenVideo(item.job.video_id, Number.isFinite(offset) ? Math.max(0, offset - 1) : 0, {
                          batchId,
                          cameraId: item.cam,
                          trackletId: item.tracklet,
                          label: item.ev?.plate_text || labelVehicleType(item.ev?.vehicle_type),
                        });
                      }}
                      type="button"
                    >
                      <Video size={13} /> <span>Xem video <span className="review-camera-name">{item.cam}</span></span>
                    </button>
                  </article>
                ))}
              </div>

              <div className="review-decisions">
                <button className="btn pri" disabled={saving} onClick={() => saveDraft(current, "same")} type="button">
                  Cùng một xe (S)
                </button>
                <button className="btn btn-danger" disabled={saving} onClick={() => saveDraft(current, "different")} type="button">
                  Khác xe (D)
                </button>
              </div>
            </>
          ) : (
            <EmptyState description="Chọn một cặp nghi vấn ở cột bên trái để đối chiếu ảnh và video." icon={CheckCircle2} title="Chưa chọn cặp để duyệt" />
          )}
        </section>
      </div>
      {lightboxOpen && current && (
        <Modal onClose={() => setLightboxOpen(false)} title={`Đối chiếu ảnh · ${current.camera_a || "Xe A"} / ${current.camera_b || "Xe B"}`} wide>
          <div className="review-lightbox-grid">
            {[
              { label: "Xe A", camera: current.camera_a || evA?.cam_id, crop: current.crop_a || evA?.image_path },
              { label: "Xe B", camera: current.camera_b || evB?.cam_id, crop: current.crop_b || evB?.image_path },
            ].map((item) => (
              <div key={item.label}>
                <strong>{item.label} · {item.camera || "Camera"}</strong>
                <AuthImage zoomable alt={`Ảnh phóng to ${item.label}`} className="review-lightbox-crop" path={item.crop} />
              </div>
            ))}
          </div>
          <div className="modal-actions">
            <button className="btn pri" disabled={saving} onClick={() => { setLightboxOpen(false); saveDraft(current, "same"); }} type="button">
              Cùng xe
            </button>
            <button className="btn btn-danger-outline" disabled={saving} onClick={() => { setLightboxOpen(false); saveDraft(current, "different"); }} type="button">
              Khác xe
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

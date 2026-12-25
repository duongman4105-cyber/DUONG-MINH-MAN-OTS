import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, FileVideo2, Plus, RefreshCw, Sparkles, Trash2, Video } from "lucide-react";
import {
  deleteBatch,
  getBatchDetails,
  getJobDetails,
  listMatchRuns,
  listTopologies,
  runBatchMatch,
  sealBatch,
} from "../api.js";
import { EmptyState, StatusBadge } from "../components/SharedUI.jsx";
import { formatDate, formatDateTimeSeconds } from "../lib/format.js";
import { labelStatus } from "../lib/labels.js";

import ResumeBatch from "../components/ResumeBatch.jsx";
import MatchRunHistory from "../components/MatchRunHistory.jsx";
import NewBatchForm from "../components/NewBatchForm.jsx";
import MatchSettingsFields from "../components/MatchSettingsFields.jsx";
import {
  DEFAULT_MATCH_SETTINGS,
  matchSettingsErrors,
  routeGapWarnings,
  sameMatchSettings,
  settingsFromOptions,
  toMatchOptions,
} from "../lib/matchSettings.js";

function isBatchSealed(batch) {
  return batch?.is_sealed === true || batch?.is_sealed === 1 || batch?.is_sealed === "1";
}

const PROGRESS_REFRESH_MS = 5000;

// A batch whose progress can still change: a video waiting or processing, or matching running.
function batchIsBusy(batch) {
  if (!batch) return false;
  if (batch.match_status === "matching") return true;
  return (batch.jobs || []).some((job) => job.status === "pending" || job.status === "processing");
}

// The batch's own matching options, folded by default; changing them runs the match again.
function BatchMatchOptions({ batch, canRun, disabled, running, onRun }) {
  const savedKey = JSON.stringify(batch.match_options || null);
  const saved = settingsFromOptions(batch.match_options);
  const [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft(settingsFromOptions(batch.match_options)); }, [savedKey]);
  const errors = matchSettingsErrors(draft);
  const changed = !sameMatchSettings(draft, saved);
  const isDefault = sameMatchSettings(saved, DEFAULT_MATCH_SETTINGS);

  // The route map this batch was created with, to compare with the maximum gap.
  const [routes, setRoutes] = useState([]);
  useEffect(() => {
    let active = true;
    setRoutes([]);
    if (!batch.site_id || !batch.topology_version_id) return undefined;
    listTopologies(batch.site_id)
      .then((response) => {
        const topology = (response.data || []).find((item) => item.id === batch.topology_version_id);
        if (active) setRoutes(topology?.routes || []);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [batch.site_id, batch.topology_version_id]);
  const cameraKey = (batch.jobs || []).map((job) => job.camera_id).join("\0");
  const gapWarnings = useMemo(
    () => routeGapWarnings(routes, draft.max_gap_s, [...new Set((batch.jobs || []).map((job) => job.camera_id).filter(Boolean))]),
    [routes, draft.max_gap_s, cameraKey],
  );

  return (
    <details className="batch-match-options">
      <summary>
        <strong>Thông số ghép</strong>
        <span>{changed ? "Đã sửa, chưa ghép lại" : isDefault ? "Mặc định" : "Riêng của đợt"}</span>
        {gapWarnings.length > 0 && <span className="batch-match-options-flag"><AlertTriangle size={13} /> Khoảng lệch ngắn hơn đường đi</span>}
      </summary>
      <div className="batch-match-options-body">
        <MatchSettingsFields disabled={disabled} onChange={setDraft} settings={draft} />
        {errors.length > 0 && (
          <ul aria-label="Lỗi cần sửa" className="nb-messages error">
            {errors.map((message) => <li key={message}><AlertTriangle size={14} /> {message}</li>)}
          </ul>
        )}
        {gapWarnings.length > 0 && (
          <ul aria-label="Cảnh báo" className="nb-messages warn">
            {gapWarnings.map((message) => <li key={message}><AlertTriangle size={14} /> {message}</li>)}
          </ul>
        )}
        <div className="batch-match-options-actions">
          <button className="btn pri btn-sm" disabled={disabled || !canRun || !changed || errors.length > 0} onClick={() => onRun(toMatchOptions(draft))} type="button">
            <Sparkles size={13} /> {running ? "Đang ghép…" : "Ghép lại với thông số này"}
          </button>
          <button className="text-button" disabled={disabled || !changed} onClick={() => setDraft(saved)} type="button">Bỏ thay đổi</button>
          <button className="text-button" disabled={disabled} onClick={() => setDraft({ ...DEFAULT_MATCH_SETTINGS })} type="button">Về mặc định</button>
          {!canRun && <span className="muted-hint">Ghép được khi đợt đã chốt và mọi video đã xử lý xong.</span>}
        </div>
      </div>
    </details>
  );
}

export default function BatchesPage({
  initialBatchId,
  batches,
  cameras,
  onRefreshGlobal,
  onOpenVideo,
  onOpenReview,
  onAskConfirm,
  onNotify,
}) {
  const [wizardOpen, setWizardOpen] = useState(false);
  const [sealing, setSealing] = useState(false);
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [history, setHistory] = useState(null);
  const [resuming, setResuming] = useState(false);
  const [matching, setMatching] = useState(false);
  const detailRequest = useRef(0);
  const detailPanel = useRef(null);
  const [inspectedJob, setInspectedJob] = useState(null);

  const locked = sealing || resuming || matching;
  const canMatch = Boolean(selectedBatch)
    && isBatchSealed(selectedBatch)
    && (selectedBatch.jobs?.length || 0) > 0
    && selectedBatch.jobs.every((job) => job.status === "done");

  // No options: match again with the batch's saved ones. New options are saved once the run succeeds.
  async function runMatch(options) {
    const batchId = selectedBatch.batch_id;
    setMatching(true);
    try {
      await runBatchMatch(batchId, options);
      onNotify(options ? "Đã lưu thông số và ghép lại đợt." : "Đã chạy ghép đa camera cho đợt.");
      await Promise.all([openBatchDetail(batchId), onRefreshGlobal()]);
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setMatching(false);
    }
  }

  // Leaving the form: a batch that already has uploads opens at its progress.
  function closeWizard(batchId = "") {
    setWizardOpen(false);
    if (batchId) {
      onNotify("Đã giữ các video tải thành công. Bạn có thể tải tiếp ở phần tiến độ đợt.");
      showNewBatch(batchId);
    }
  }

  // The list gains a row for the new batch; load it first so the scroll lands on the detail.
  async function showNewBatch(batchId) {
    try {
      await onRefreshGlobal();
    } finally {
      openBatchDetail(batchId, true);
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

  // While the open batch still has videos waiting or processing, or is being matched, reload its progress
  // every few seconds (not while the tab is hidden). The batch list and match runs reload when a video
  // finishes and once everything is done.
  const selectedBusy = batchIsBusy(selectedBatch);
  const selectedId = selectedBatch?.batch_id;
  useEffect(() => {
    if (!selectedId || !selectedBusy) return undefined;
    let stopped = false;
    let doneCount = null;
    const tick = async () => {
      if (document.hidden) return;
      const request = detailRequest.current;
      try {
        const detail = await getBatchDetails(selectedId);
        if (stopped || request !== detailRequest.current) return;
        setSelectedBatch(detail);
        const done = (detail.jobs || []).filter((job) => job.status === "done").length;
        const finished = !batchIsBusy(detail);
        if ((doneCount !== null && done !== doneCount) || finished) onRefreshGlobal();
        doneCount = done;
        if (finished) {
          const response = await listMatchRuns(selectedId);
          if (!stopped && request === detailRequest.current) setHistory(response);
        }
      } catch {
        // Keep what is shown; the next tick tries again.
      }
    };
    const timer = window.setInterval(tick, PROGRESS_REFRESH_MS);
    const onVisible = () => { if (!document.hidden) tick(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [selectedId, selectedBusy]);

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


  return (
    <div className="page-stack">
      {wizardOpen ? (
        <NewBatchForm
          batches={batches}
          cameras={cameras}
          onAskConfirm={onAskConfirm}
          onBack={closeWizard}
          onCreated={(batchId) => {
            setWizardOpen(false);
            showNewBatch(batchId);
          }}
          onNotify={onNotify}
          onOpenVideo={onOpenVideo}
          onRefreshGlobal={onRefreshGlobal}
        />
      ) : (
        <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">VẬN HÀNH XỬ LÝ VIDEO</span>
          <h1>Đợt video</h1>
        </div>
        <button className="btn pri" disabled={locked} onClick={() => { setWizardOpen(true); window.scrollTo({ top: 0 }); }} type="button">
          <Plus size={15} /> Tạo đợt mới
        </button>
      </div>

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
                        disabled={locked}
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
                  disabled={locked || (selectedBatch.jobs?.length || 0) < (selectedBatch.total_jobs || 0)}
                  onClick={handleSealSelectedBatch}
                  type="button"
                >
                  <Check size={13} /> {sealing ? "Đang chốt…" : "Chốt đợt"}
                </button>
              )}
              <button
                className="btn pri btn-sm"
                disabled={locked || !canMatch}
                onClick={() => runMatch()}
                type="button"
              >
                <Sparkles size={13} /> {matching ? "Đang ghép…" : "Chạy ghép đa camera"}
              </button>
              <button className="btn btn-sm" disabled={locked} onClick={() => onOpenReview(selectedBatch.batch_id)} type="button">
                Mở Duyệt ghép
              </button>
            </div>
          </div>

          {!isBatchSealed(selectedBatch) && selectedBatch.jobs.length < selectedBatch.total_jobs && (
            <ResumeBatch key={"upload-" + selectedBatch.batch_id} batch={selectedBatch} cameras={cameras}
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

          <BatchMatchOptions
            batch={selectedBatch}
            canRun={canMatch}
            disabled={locked}
            key={"options-" + selectedBatch.batch_id}
            running={matching}
            onRun={runMatch}
          />

          {history?.error ? (
            <div className="inline-error">{history.error}
              <button className="btn btn-sm" onClick={() => openBatchDetail(selectedBatch.batch_id)}>Thử lại</button>
            </div>
          ) : history ? (
            <MatchRunHistory key={"history-" + selectedBatch.batch_id} runs={history.data || []} details={history.tracklets || {}} />
          ) : <span className="muted-hint">Đang tải lịch sử ghép…</span>}
        </section>
      )}

        </>
      )}
    </div>
  );
}

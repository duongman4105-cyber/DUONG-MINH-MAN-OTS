import { useMemo } from "react";
import { FileVideo2, Search } from "lucide-react";
import { AuthImage, EmptyState } from "../components/SharedUI.jsx";
import { formatCount, formatDate } from "../lib/format.js";
import { labelColor, labelConfidence, labelStatus, labelVehicleType } from "../lib/labels.js";

const RANGE_OPTIONS = [
  ["today", "Hôm nay"],
  ["7d", "7 ngày qua"],
  ["30d", "30 ngày qua"],
  ["all", "Tất cả"],
];

function countOrDash(value) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  return formatCount(value);
}

function sumBatchField(batches, field) {
  return batches.reduce((sum, batch) => sum + Number(batch[field] || 0), 0);
}

export default function MainOverviewPage({
  batches,
  cameras,
  events,
  overviewStats,
  tracks,
  rangeKey,
  onChangeRange,
  quickPlate,
  onChangeQuickPlate,
  onGoSearch,
  onOpenBatches,
  onOpenBatch,
  onOpenReview,
  onOpenJourney,
}) {
  const totalCameras = Number(overviewStats?.total_cameras ?? cameras.length);
  const totalEvents = Number(overviewStats?.sightings ?? events.length);
  const pendingCandidates = Number(overviewStats?.pending_candidates ?? 0);
  const totalBatches = Number(overviewStats?.total_batches ?? batches.length);
  const multiCamTracks = tracks;
  const activeCameras = cameras.filter((c) => c.status === "active").length;

  const totalJobs = Number(overviewStats?.total_jobs ?? sumBatchField(batches, "uploaded_jobs"));
  const completedJobs = Number(overviewStats?.done_jobs ?? sumBatchField(batches, "done_jobs"));
  const failedJobs = Number(overviewStats?.failed_jobs ?? sumBatchField(batches, "failed_jobs"));
  const runningJobs = overviewStats
    ? Number(overviewStats.pending_jobs ?? 0) + Number(overviewStats.processing_jobs ?? 0)
    : 0;
  const jobSummary = [
    `${formatCount(totalJobs)} video`,
    `${formatCount(completedJobs)} xong`,
    runningJobs > 0 ? `${formatCount(runningJobs)} đang xử lý` : null,
    failedJobs > 0 ? `${formatCount(failedJobs)} lỗi` : null,
  ].filter(Boolean).join(" · ");

  const hourlyCounts = useMemo(() => {
    const counts = Array(24).fill(0);
    events.forEach((event) => {
      const timestamp = Date.parse(event.timestamp || "");
      if (!Number.isFinite(timestamp)) return;
      const hour = Number(new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Ho_Chi_Minh",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(new Date(timestamp)));
      if (hour >= 0 && hour < counts.length) counts[hour] += 1;
    });
    return counts;
  }, [events]);

  const maxHourlyCount = Math.max(1, ...hourlyCounts);
  const validEventCount = hourlyCounts.reduce((sum, count) => sum + count, 0);
  const activeHours = hourlyCounts.filter((count) => count > 0).length;

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <h1>Tổng quan</h1>
        </div>
        <div className="heading-actions">
          <div aria-label="Khoảng thời gian" className="seg-group" role="group">
            {RANGE_OPTIONS.map(([key, label]) => (
              <button
                aria-pressed={rangeKey === key}
                className={`seg-btn ${rangeKey === key ? "on" : ""}`}
                key={key}
                onClick={() => onChangeRange(key)}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
          <button className="btn" onClick={() => window.print()} type="button">
            Xuất báo cáo
          </button>
        </div>
      </div>

      <section className="metric-grid">
        <article className="metric-card">
          <div className="metric-label">Camera</div>
          <div className="metric-value">{formatCount(totalCameras)}</div>
          <div className="metric-note">{formatCount(activeCameras)} đang hoạt động</div>
        </article>
        <article className="metric-card">
          <div className="metric-label">Lượt xe &amp; Đợt video</div>
          <div className="metric-value">{formatCount(totalEvents)}</div>
          <div className="metric-note">{countOrDash(overviewStats?.journeys)} lộ trình · {formatCount(totalBatches)} đợt</div>
        </article>
        <article className="metric-card">
          <div className="metric-label">Cần duyệt ghép</div>
          <div className="metric-value">{formatCount(pendingCandidates)}</div>
          <div className="metric-note">
            ở {overviewStats?.pending_candidate_batches == null ? "—" : formatCount(overviewStats.pending_candidate_batches)} đợt video
          </div>
        </article>
        <article className="metric-card">
          <div className="metric-label">Xe qua ≥ 2 camera</div>
          <div className="metric-value">{countOrDash(overviewStats?.multi)}</div>
          <div className="metric-note">{countOrDash(overviewStats?.plated)} xe đọc được biển</div>
        </article>
      </section>

      <div className="overview-grid">
        <section className="panel">
          <div className="panel-heading">
            <h2>Tạo đợt rồi tải video</h2>
          </div>
          <div className="overview-actions">
            <button className="btn" onClick={onOpenBatches} type="button">
              + Mở trang Đợt video
            </button>
            <button className="btn btn-warn-soft" onClick={onOpenReview} type="button">
              Duyệt {formatCount(pendingCandidates)} cặp chờ
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <h2>Tìm nhanh biển số</h2>
          </div>
          <form
            className="quick-search"
            onSubmit={(e) => {
              e.preventDefault();
              onGoSearch(quickPlate);
            }}
          >
            <Search size={17} />
            <input
              onChange={(e) => onChangeQuickPlate(e.target.value)}
              placeholder="Nhập biển số"
              value={quickPlate}
            />
            <button className="btn pri" type="submit">Tìm kiếm</button>
          </form>
        </section>
      </div>

      <div className="overview-grid">
        <section className="panel">
          <div className="panel-heading">
            <h2>Xe đi qua nhiều camera</h2>
            <button className="text-button" onClick={() => onGoSearch("")} type="button">
              Xem tất cả →
            </button>
          </div>
          {multiCamTracks.length ? (
            <div className="vehicle-card-grid">
              {multiCamTracks.map((tr) => {
                const conf = labelConfidence(tr.score, true);
                const visibleEvents = tr.events.slice(0, 2);
                const extraCams = Math.max(0, tr.camera_count - 2);
                return (
                  <button
                    className="card vc"
                    key={tr.key}
                    onClick={() => onOpenJourney(tr)}
                    style={{ textAlign: "left", cursor: "pointer" }}
                    type="button"
                  >
                    <div style={{ display: "flex", gap: 6, width: "100%" }}>
                      {visibleEvents.map((ev) => (
                        <div key={ev.event_id} style={{ flex: 1, minWidth: 0, display: "grid", gap: 3 }}>
                          <AuthImage className="vc-thumb" path={ev.image_path} />
                          <span className="vc-cam-cap">{ev.cam_id}</span>
                        </div>
                      ))}
                      {extraCams > 0 && (
                        <div className="vc-more">
                          <b>+{extraCams}</b>
                          <span>camera</span>
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 6 }}>
                      <strong style={{ fontSize: 14 }}>
                        {labelVehicleType(tr.vehicle_type)} · {labelColor(tr.color)}
                      </strong>
                      <span className="plate-chip">{tr.plate_text || "Chưa đọc"}</span>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", width: "100%", fontSize: 12.5, color: "#5b6672" }}>
                      <span>{tr.camera_ids.join(" → ")}</span>
                      <span style={{ color: conf.tone === "ok" ? "#157347" : "#b45309", fontWeight: 700 }}>
                        {conf.text}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <EmptyState
              action={
                <button className="btn btn-sm" onClick={onOpenBatches} type="button">
                  Tạo đợt video đầu tiên
                </button>
              }
              description="Khi các đợt video được xử lý và đối chiếu đa camera xong, hành trình xe sẽ xuất hiện tại đây."
              icon={Search}
              title="Chưa có xe qua nhiều camera"
            />
          )}
        </section>

        <section className="panel">
          <div className="panel-heading">
            <h2>Đợt video gần đây</h2>
            <button className="text-button" onClick={onOpenBatches} type="button">
              Quản lý →
            </button>
          </div>
          {batches.length ? (
            <div style={{ display: "grid", gap: 8 }}>
              <p className="panel-desc">{jobSummary}</p>
              {batches.slice(0, 4).map((b) => {
                const prog = b.uploaded_jobs ? Math.round((b.done_jobs / b.uploaded_jobs) * 100) : 0;
                return (
                  <button className="batch-mini" key={b.batch_id} onClick={() => onOpenBatch(b.batch_id)} type="button">
                    <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                      <strong style={{ display: "block", fontSize: 14 }}>{b.name || b.batch_id}</strong>
                      <span style={{ fontSize: 12.5, color: "#66758c" }}>
                        {b.uploaded_jobs || 0}/{b.total_jobs || 0} video · {formatDate(b.created_at)}
                      </span>
                    </div>
                    <span className={`status-badge status-${b.match_status}`}>{labelStatus(b.match_status)}</span>
                    <span className="mini-progress-track">
                      <i style={{ width: `${prog}%` }} />
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <EmptyState
              description="Chưa có đợt video nào được tạo trong hệ thống."
              icon={FileVideo2}
              title="Chưa có đợt video"
            />
          )}

          {activeHours >= 3 && (
            <div className="hourly-events">
              <div className="hourly-events-heading">
                <strong>Sự kiện theo giờ</strong>
                <span>{formatCount(events.length)} bản ghi gần nhất</span>
              </div>
              <div aria-label={`Biểu đồ theo giờ từ ${validEventCount} sự kiện`} className="hourly-chart" role="img">
                {hourlyCounts.map((count, hour) => (
                  <span
                    className={`hourly-bar ${count ? "" : "hourly-bar-empty"}`}
                    key={hour}
                    style={{ height: `${count ? Math.max(4, (count / maxHourlyCount) * 68) : 0}px` }}
                    title={`${String(hour).padStart(2, "0")}:00 · ${formatCount(count)} sự kiện`}
                  />
                ))}
              </div>
              <div aria-hidden="true" className="hourly-axis">
                <span>00</span><span>06</span><span>12</span><span>18</span><span>23 giờ</span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

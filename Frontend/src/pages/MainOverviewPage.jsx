import { useEffect, useMemo, useState } from "react";
import {
  Camera,
  CheckSquare,
  CloudUpload,
  Database,
  FileVideo2,
  Search,
} from "lucide-react";
import { AuthImage, EmptyState } from "../components/SharedUI.jsx";
import { formatCount, formatDate, formatTodayBanner, vietnamShiftTitle } from "../lib/format.js";
import { labelColor, labelConfidence, labelStatus, labelVehicleType } from "../lib/labels.js";

const RANGE_OPTIONS = [
  ["today", "Hôm nay"],
  ["7d", "7 ngày qua"],
  ["30d", "30 ngày qua"],
  ["all", "Tất cả"],
];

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
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(id);
  }, []);

  const totalCameras = Number(overviewStats?.total_cameras ?? cameras.length);
  const totalEvents = Number(overviewStats?.sightings ?? events.length);
  const pendingCandidates = Number(overviewStats?.pending_candidates ?? 0);
  const totalBatches = Number(overviewStats?.total_batches ?? batches.length);
  const multiCamTracks = tracks;
  const plateTracksCount = overviewStats?.plated ?? 0;

  const totalJobs = Number(overviewStats?.total_jobs ?? batches.reduce((sum, batch) => sum + Number(batch.uploaded_jobs || 0), 0));
  const completedJobs = Number(overviewStats?.done_jobs ?? batches.reduce((sum, batch) => sum + Number(batch.done_jobs || 0), 0));
  const pendingJobs = Number(overviewStats?.pending_jobs ?? 0);
  const processingJobs = Number(overviewStats?.processing_jobs ?? 0);
  const failedJobs = Number(overviewStats?.failed_jobs ?? 0);
  const matchStats = useMemo(() => ({
    done: batches.filter((batch) => batch.match_status === "done").length,
    matching: batches.filter((batch) => batch.match_status === "matching").length,
  }), [batches]);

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
  const workflowStages = [
    {
      title: "Tiếp nhận video",
      detail: totalJobs ? `${formatCount(totalJobs)} video đã ghi nhận` : "Chưa có video",
      state: totalJobs ? "done" : "idle",
      status: totalJobs ? "Đã nhận" : "Chưa có dữ liệu",
      icon: CloudUpload,
    },
    {
      title: "Nhận diện & theo dõi",
      detail: `${formatCount(completedJobs)} hoàn tất · ${formatCount(processingJobs)} đang chạy · ${formatCount(pendingJobs)} chờ${failedJobs ? ` · ${formatCount(failedJobs)} lỗi` : ""}`,
      state: processingJobs || pendingJobs ? "active" : failedJobs && !completedJobs ? "failed" : completedJobs ? "done" : "idle",
      status: processingJobs ? "Đang xử lý" : pendingJobs ? "Đang chờ" : failedJobs && !completedJobs ? "Có lỗi" : completedJobs ? "Hoàn tất" : "Chưa có dữ liệu",
      icon: FileVideo2,
    },
    {
      title: "Ghép đa camera",
      detail: `${formatCount(matchStats.done)} hoàn tất · ${formatCount(matchStats.matching)} đang ghép · ${formatCount(batches.length)} đợt gần nhất`,
      state: matchStats.matching ? "active" : matchStats.done ? "done" : "idle",
      status: matchStats.matching ? "Đang ghép" : matchStats.done ? "Hoàn tất" : "Chưa có dữ liệu",
      icon: Database,
    },
  ];

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{formatTodayBanner()} · QUẢN TRỊ VIÊN</span>
          <h1>{vietnamShiftTitle(now)} · Tổng quan hệ thống</h1>
          <span className="page-sub">
            Theo dõi hoạt động camera, tiến độ đợt video và truy vết phương tiện đa camera.
          </span>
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
          <div className="metric-icon metric-blue"><Camera size={17} /></div>
          <div className="metric-label">Camera hoạt động</div>
          <div className="metric-value">{formatCount(totalCameras)}</div>
          <div className="metric-note">{cameras.filter((c) => c.status === "active").length} trực tuyến · đã đăng ký</div>
        </article>
        <article className="metric-card">
          <div className="metric-icon metric-violet"><Database size={17} /></div>
          <div className="metric-label">Lượt xe &amp; Đợt video</div>
          <div className="metric-value">{formatCount(totalEvents)}</div>
          <div className="metric-note">{formatCount(overviewStats?.journeys)} lộ trình · {formatCount(totalBatches)} đợt</div>
        </article>
        <article className="metric-card">
          <div className="metric-icon metric-amber"><CheckSquare size={17} /></div>
          <div className="metric-label">Cần duyệt ghép</div>
          <div className="metric-value">{formatCount(pendingCandidates)}</div>
          <div className="metric-note">{formatCount(overviewStats?.pending_jobs ?? 0)} video đang chờ máy AI</div>
        </article>
        <article className="metric-card">
          <div className="metric-icon metric-green"><FileVideo2 size={17} /></div>
          <div className="metric-label">Xe qua ≥ 2 camera</div>
          <div className="metric-value">{formatCount(overviewStats?.multi)}</div>
          <div className="metric-note">{formatCount(plateTracksCount)} xe có biển số trong dữ liệu hiện tại</div>
        </article>
      </section>

      <div className="overview-grid">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">QUY TRÌNH 3 BƯỚC</span>
              <h2>Tạo Batch rồi tải video</h2>
            </div>
            <span className="soft-icon"><CloudUpload size={18} /></span>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: "auto" }}>
            <button className="btn pri" onClick={onOpenBatches} style={{ flex: "1 1 180px" }} type="button">
              + Mở quản lý Batch
            </button>
            <button
              className="btn"
              onClick={onOpenReview}
              style={{ borderColor: "#f5c27a", background: "#fffaf2", color: "#9a5b13" }}
              type="button"
            >
              Duyệt {formatCount(pendingCandidates)} cặp chờ
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">TÌM KIẾM NHANH</span>
              <h2>Tìm nhanh biển số</h2>
            </div>
            <span className="soft-icon soft-icon-violet"><Search size={18} /></span>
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
            <div>
              <span className="panel-kicker">CẬP NHẬT MỚI NHẤT</span>
              <h2>Xe đi qua nhiều camera</h2>
            </div>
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
            <div>
              <span className="panel-kicker">TIẾN ĐỘ XỬ LÝ &amp; CAMERA</span>
              <h2>Đợt video gần đây</h2>
            </div>
            <button className="text-button" onClick={onOpenBatches} type="button">
              Quản lý →
            </button>
          </div>
          {batches.length ? (
            <div style={{ display: "grid", gap: 8 }}>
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

          <div className="hourly-events">
            <div className="hourly-events-heading">
              <strong>Sự kiện theo giờ</strong>
              <span>{formatCount(events.length)} bản ghi gần nhất</span>
            </div>
            {validEventCount ? (
              <>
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
              </>
            ) : (
              <div className="hourly-empty">Chưa có sự kiện để thống kê trong dữ liệu hiện tại.</div>
            )}
          </div>
        </section>
      </div>

      <section className="workflow-strip">
        <div className="workflow-heading">
          <div>
            <span className="panel-kicker">TRẠNG THÁI THỰC TẾ</span>
            <h2>Quy trình phân tích video</h2>
          </div>
          <span className="muted-hint">Số liệu từ máy chủ</span>
        </div>
        <div className="workflow-steps">
          {workflowStages.map(({ title, detail, state, status, icon: Icon }, index) => (
            <article className={`workflow-stage workflow-stage-${state}`} key={title}>
              <div className="workflow-stage-top">
                <span className="workflow-stage-number">{String(index + 1).padStart(2, "0")}</span>
                <Icon size={16} />
                <span className="workflow-stage-state">{status}</span>
              </div>
              <strong>{title}</strong>
              <span className="workflow-stage-detail">{detail}</span>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

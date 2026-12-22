import { ArrowRight, CheckCircle2, FileText, MapPin, Search } from "lucide-react";
import { AuthImage, EmptyState } from "../components/SharedUI.jsx";
import { formatCount, formatDate } from "../lib/format.js";
import { labelColor, labelConfidence, labelVehicleType } from "../lib/labels.js";

const RANGE_OPTIONS = [
  ["today", "Hôm nay"],
  ["7d", "7 ngày qua"],
  ["30d", "30 ngày qua"],
  ["all", "Tất cả"],
];

export default function UserHomePage({
  user,
  tracks,
  overviewStats,
  reports,
  rangeKey,
  onChangeRange,
  quickPlate,
  onChangeQuickPlate,
  onGoSearch,
  onOpenJourney,
  onOpenReports,
}) {
  const multiTracks = tracks;
  const plateCount = overviewStats?.plated ?? 0;

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">CỔNG TRA CỨU NGƯỜI DÙNG · TRANG RIÊNG</span>
          <h1>Tra cứu hành trình phương tiện</h1>
          <span className="page-sub">
            Xin chào <b>{user.full_name || user.username}</b>.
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
        </div>
      </div>

      <section className="metric-grid">
        <article className="metric-card">
          <div className="metric-icon metric-blue"><Search size={17} /></div>
          <div className="metric-label">Phương tiện ghi nhận</div>
          <div className="metric-value">{formatCount(overviewStats?.journeys)}</div>
          <div className="metric-note">Trong khoảng thời gian đã chọn</div>
        </article>
        <article className="metric-card">
          <div className="metric-icon metric-green"><MapPin size={17} /></div>
          <div className="metric-label">Xe qua ≥ 2 camera</div>
          <div className="metric-value">{formatCount(overviewStats?.multi)}</div>
          <div className="metric-note">Có lộ trình di chuyển đầy đủ</div>
        </article>
        <article className="metric-card">
          <div className="metric-icon metric-violet"><CheckCircle2 size={17} /></div>
          <div className="metric-label">Đọc rõ biển số</div>
          <div className="metric-value">{formatCount(plateCount)}</div>
          <div className="metric-note">Tìm nhanh không cần gõ dấu chấm</div>
        </article>
        {onOpenReports ? <article className="metric-card">
          <div className="metric-icon metric-amber"><FileText size={17} /></div>
          <div className="metric-label">Báo cáo của tôi</div>
          <div className="metric-value">{formatCount(reports.length)}</div>
          <div className="metric-note">{reports.filter((r) => r.status === "wait").length} đang chờ quản trị xem</div>
        </article> : <article className="metric-card">
          <div className="metric-icon metric-amber"><FileText size={17} /></div>
          <div className="metric-label">Lượt ghi nhận</div>
          <div className="metric-value">{formatCount(overviewStats?.sightings)}</div>
          <div className="metric-note">Trên tất cả camera trong kỳ</div>
        </article>}
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <span className="panel-kicker">TRA CỨU NHANH DÀNH CHO NGƯỜI DÙNG</span>
            <h2>Tìm nhanh biển số</h2>
          </div>
          {onOpenReports && <button className="btn" onClick={onOpenReports} type="button">
            Xem Báo cáo của tôi ({reports.length})
          </button>}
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
          <button className="btn pri" type="submit">Tìm phương tiện</button>
        </form>
      </section>

      <div className={onOpenReports ? "overview-grid" : "page-stack"}>
        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">LỘ TRÌNH ĐÃ GHI NHẬN</span>
              <h2>Phương tiện đi qua nhiều điểm quan sát</h2>
            </div>
            <button className="text-button" onClick={() => onGoSearch("")} type="button">
              Mở trang Tìm kiếm <ArrowRight size={14} />
            </button>
          </div>
          {multiTracks.length ? (
            <div className="vehicle-card-grid">
              {multiTracks.map((tr) => {
                const conf = labelConfidence(tr.score, false);
                const visibleEvents = tr.events.slice(0, 2);
                const extra = Math.max(0, tr.camera_count - 2);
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
                      {extra > 0 && (
                        <div className="vc-more">
                          <b>+{extra}</b>
                          <span>điểm</span>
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
                <button className="btn btn-sm pri" onClick={() => onChangeRange("all")} type="button">
                  Xem toàn bộ thời gian
                </button>
              }
              description="Không có xe qua nhiều camera trong khoảng thời gian này."
              icon={Search}
              title="Chưa có lộ trình phù hợp"
            />
          )}
        </section>

        {onOpenReports && <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">PHẢN HỒI CỦA BẠN</span>
              <h2>Cập nhật Báo cáo của tôi</h2>
            </div>
            <button className="text-button" onClick={onOpenReports} type="button">
              Xem tất cả →
            </button>
          </div>
          {reports.length ? (
            <div style={{ display: "grid", gap: 10 }}>
              {reports.slice(0, 4).map((r) => (
                <button className="batch-mini" key={r.id} onClick={onOpenReports} type="button">
                  <div style={{ flex: 1, textAlign: "left" }}>
                    <strong style={{ display: "block", fontSize: 14 }}>{r.car}</strong>
                    <span style={{ fontSize: 13, color: "#66758c" }}>
                      {r.what} · {formatDate(r.when)}
                    </span>
                  </div>
                  <span className={`status-badge status-${r.status === "wait" ? "pending" : r.status === "fixed" ? "done" : "waiting"}`}>
                    {r.status === "wait" ? "Đang chờ" : r.status === "fixed" ? "Đã sửa" : "Không sai"}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              description="Nếu phát hiện lần xuất hiện nào bị ghép nhầm xe khi xem hành trình, bạn có thể bấm 'Báo ghép sai'."
              icon={FileText}
              title="Bạn chưa gửi báo cáo nào"
            />
          )}
        </section>}
      </div>
    </div>
  );
}

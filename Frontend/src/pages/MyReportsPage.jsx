import { useState } from "react";
import { FileText } from "lucide-react";
import { EmptyState, ErrorState } from "../components/SharedUI.jsx";
import { formatDate } from "../lib/format.js";

const TABS = [
  ["all", "Tất cả"],
  ["wait", "Đang chờ"],
  ["fixed", "Đã sửa"],
  ["ok", "Không sai"],
];

export default function MyReportsPage({ reports, onOpenJourneyByReport, isAdmin, onReview, error, onRetry }) {
  const [tab, setTab] = useState("all");
  const visible = reports.filter((r) => tab === "all" || r.status === tab);

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{isAdmin ? "QUẢN TRỊ" : "CỔNG NGƯỜI DÙNG"}</span>
          <h1>{isAdmin ? "Báo cáo ghép sai" : "Báo cáo của tôi"}</h1>
          <span className="page-sub">{isAdmin
            ? "Xem hành trình và xử lý ghép sai trước khi đánh dấu đã sửa. Đổi trạng thái không tự ghép lại xe."
            : "Những lần bạn báo một xe bị ghép sai trong quá trình tra cứu."}</span>
        </div>
        <div className="seg-group">
          {TABS.map(([k, label]) => (
            <button
              className={`seg-btn ${tab === k ? "on" : ""}`}
              key={k}
              onClick={() => setTab(k)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error ? <ErrorState message={error} onRetry={onRetry} /> : visible.length ? (
        <div style={{ display: "grid", gap: 12 }}>
          {visible.map((r) => (
            <article
              className="card"
              key={r.id}
              style={{ padding: "16px 20px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12 }}
            >
              <div style={{ display: "grid", gap: 4 }}>
                <strong style={{ fontSize: 16 }}>{r.car}</strong>
                <span style={{ fontSize: 14, color: "#5b6672" }}>
                  {isAdmin ? r.username || "Tài khoản đã xóa" : "Bạn"} báo · {r.what} · {formatDate(r.when)}
                </span>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
                <span className={`status-badge status-${r.status === "wait" ? "pending" : r.status === "fixed" ? "done" : "waiting"}`}>
                  {r.status === "wait" ? "Đang chờ quản trị xem" : r.status === "fixed" ? "Đã sửa" : "Không sai"}
                </span>
                {isAdmin && (
                  <select className="in report-state" value={r.status} aria-label={`Trạng thái báo cáo ${r.id}`}
                    onChange={(event) => onReview(r.id, event.target.value)}>
                    {TABS.slice(1).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                )}
                {r.event_id && (
                  <button className="btn btn-sm" onClick={() => onOpenJourneyByReport(r)} type="button">
                    Xem hành trình
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          description={isAdmin ? "Báo cáo của người dùng sẽ xuất hiện tại đây." : "Bấm Báo ghép sai khi xem hành trình xe."}
          icon={FileText}
          title="Chưa có báo cáo nào ở mục này"
        />
      )}
    </div>
  );
}

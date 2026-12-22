import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { listAuditLogs } from "../api.js";
import { formatCount, formatDateTimeSeconds } from "../lib/format.js";
import { EmptyState, ErrorState, LoadingSkeleton } from "./SharedUI.jsx";

const PAGE_SIZE = 50;
const actions = {
  SAVE_MATCH_DECISION: "Duyệt ghép · Lưu quyết định",
  DELETE_MATCH_DECISION: "Duyệt ghép · Hoàn tác",
  MERGE_CANDIDATE: "Duyệt ghép · Chốt cùng xe",
  REJECT_CANDIDATE: "Duyệt ghép · Chốt khác xe",
  MANUAL_MATCH_BATCH: "Chạy ghép lại đợt video",
  SEARCH_EVENTS: "Tra cứu dữ liệu sự kiện",
  LOGIN_SUCCESS: "Đăng nhập thành công",
  LOGIN_FAILED: "Đăng nhập thất bại",
  CHANGE_PASSWORD: "Đổi mật khẩu",
  CREATE_USER: "Tạo tài khoản",
  UPDATE_USER: "Cập nhật tài khoản",
  DELETE_USER: "Xóa tài khoản",
  CREATE_CAMERA: "Thêm camera",
  DELETE_CAMERA: "Xóa camera",
  CREATE_BATCH: "Tạo đợt video",
  SEAL_BATCH: "Khóa đợt video",
  DELETE_BATCH: "Xóa đợt video",
  UPLOAD_VIDEO: "Tải video lên",
};

const filters = {
  batch_id: "Đợt", cam_id: "Camera", plate_text: "Biển số", global_id: "Mã xe",
  vehicle_type: "Loại xe", color: "Màu", match_method: "Cách ghép",
  start_time: "Từ", end_time: "Đến",
};

function describe(log) {
  const { action, detail, target_id: target } = log;
  let title = actions[action] || action;
  if (action === "SAVE_MATCH_DECISION") {
    if (detail?.decision === "same") title = "Duyệt ghép · Cùng xe";
    if (detail?.decision === "different") title = "Duyệt ghép · Khác xe";
  }
  if (action === "SEARCH_EVENTS") {
    const lines = Object.entries(detail?.filters || {}).map(([key, value]) => {
      const text = key === "start_time" || key === "end_time" ? formatDateTimeSeconds(value) : value;
      return (filters[key] || key) + " · " + text;
    });
    if (detail?.total_matched != null) lines.push(formatCount(detail.total_matched) + " kết quả");
    return { title, lines };
  }
  // The team API stores saved and undone pairs in target_id as batch:left:right.
  const parts = log.target_type === "match_decision" ? target?.split(":") : null;
  const [batch, left, right] = parts?.length === 3 ? parts : [];
  const a = detail?.tracklet_a || left;
  const b = detail?.tracklet_b || right;
  const id = detail?.batch_id || batch;
  if (a && b) return { title, lines: [id && "Đợt · " + id, "Xe A · " + a, "Xe B · " + b].filter(Boolean) };
  return { title, lines: [target || "—"] };
}

export default function AuditHistory({ onTotal }) {
  const [action, setAction] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const reload = () => setRefresh((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    setError("");
    listAuditLogs(PAGE_SIZE, { action, offset, signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setResult(data);
        if (!action) onTotal(data.total);
      })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [action, offset, refresh, onTotal]);

  return (
    <section className="card audit-history">
      <div className="feature-toolbar">
        <select className="in" aria-label="Lọc theo hành động" value={action}
          onChange={(e) => { setAction(e.target.value); setOffset(0); }}>
          <option value="">Tất cả hành động</option>
          {Object.entries(actions).map(([code, label]) => <option value={code} key={code}>{label}</option>)}
        </select>
        <button className="btn btn-sm" type="button" onClick={reload}><RefreshCw size={13} /> Tải lại</button>
        {result && <strong>{formatCount(result.total)} thao tác</strong>}
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !result ? <LoadingSkeleton rows={4} /> :
        result.data.length ? result.data.map((log) => {
          const { title, lines } = describe(log);
          return (
            <article key={log.id} className="audit-entry">
              <div>
                <strong>{title}</strong>
                {lines.map((line, i) => <div key={i}>{line}</div>)}
              </div>
              <div>
                <strong>{log.username || "—"}</strong>
                <div>{formatDateTimeSeconds(log.created_at)}</div>
                <span className="table-subtext">{log.ip_address || "—"} · {log.action}</span>
              </div>
            </article>
          );
        }) : <EmptyState title="Không có thao tác phù hợp" />}
      {result && (offset > 0 || result.total > PAGE_SIZE) && (
        <div className="journey-pages">
          <button className="btn btn-sm" disabled={!offset} onClick={() => setOffset(offset - PAGE_SIZE)}>Trước</button>
          <span>Trang {offset / PAGE_SIZE + 1} / {Math.ceil(result.total / PAGE_SIZE)}</span>
          <button className="btn btn-sm" disabled={offset + PAGE_SIZE >= result.total} onClick={() => setOffset(offset + PAGE_SIZE)}>Sau</button>
        </div>
      )}
    </section>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Search, ZoomIn } from "lucide-react";
import { searchEventsApi } from "../api.js";
import { AuthImage, EmptyState, ErrorState, LoadingSkeleton } from "../components/SharedUI.jsx";
import PhotoViewer from "../components/PhotoViewer.jsx";
import { batchLabelById, formatClipLabel, formatCount, formatDate, formatDateTimeSeconds } from "../lib/format.js";
import { VEHICLE_COLORS, labelColor, labelConfidence, labelVehicleType } from "../lib/labels.js";

const PAGE_SIZE = 25;
const MAX_ADMIN_EXPORT_ROWS = 10000;
const MAX_USER_EXPORT_ROWS = 500;

// Split "dd/MM/yyyy HH:mm" into [time, date] so the cell shows two short lines.
function splitDateTime(value) {
  const text = formatDate(value);
  const cut = text.lastIndexOf(" ");
  return cut > 0 ? [text.slice(cut + 1), text.slice(0, cut)] : [text, ""];
}

export default function EventsPage({ cameras, batches, isAdmin, onOpenJourneyByEvent, onNotify }) {
  const [plate, setPlate] = useState("");
  const [gallery, setGallery] = useState(false);
  const [color, setColor] = useState("");
  const [camId, setCamId] = useState("");
  const [vType, setVType] = useState("");
  const [batchId, setBatchId] = useState("");
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lightboxEvent, setLightboxEvent] = useState(null);
  const [exporting, setExporting] = useState(false);

  const activeRequest = useRef(0);
  const fetchPage = useCallback(async (signal) => {
    const id = ++activeRequest.current;
    setLoading(true);
    setError("");
    try {
      const res = await searchEventsApi({
        plate_text: plate,
        cam_id: camId,
        vehicle_type: vType,
        batch_id: batchId, color, has_image: gallery || undefined,
        sort: "desc",
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }, undefined, signal);
      if (id !== activeRequest.current) return;
      setRows(res.data || []);
      setTotal(Number(res.total || 0));
    } catch (err) {
      if (id === activeRequest.current) setError(err.message);
    } finally {
      if (id === activeRequest.current) setLoading(false);
    }
  }, [plate, camId, vType, batchId, color, gallery, page]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => fetchPage(controller.signal), 180);
    return () => {
      activeRequest.current += 1;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [fetchPage]);

  async function handleExportCsv() {
    setExporting(true);
    try {
      const maxRows = isAdmin ? MAX_ADMIN_EXPORT_ROWS : MAX_USER_EXPORT_ROWS;
      const data = [];
      let offset = 0;
      let total = 0;
      while (offset === 0 || (offset < maxRows && offset < total)) {
        const limit = Math.min(200, maxRows - data.length);
        const res = await searchEventsApi({
          plate_text: plate,
          cam_id: camId,
          vehicle_type: vType,
          batch_id: batchId, color, has_image: gallery || undefined,
          sort: "desc",
          limit,
          offset,
        });
        const pageRows = res.data || [];
        total = Number(res.total || 0);
        if (!pageRows.length) break;
        data.push(...pageRows.slice(0, maxRows - data.length));
        offset += pageRows.length;
      }
      const cols = isAdmin
        ? ["event_id", "timestamp", "cam_id", "plate_text", "vehicle_type", "color", "global_id", "batch_id", "confidence_score"]
        : ["timestamp", "cam_id", "plate_text", "vehicle_type", "color"];
      const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
      const csv = [cols.join(","), ...data.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\r\n");
      const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `g310-nhat-ky-su-kien.csv`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 500);
      const capped = isAdmin && total > data.length;
      onNotify(capped
        ? `Đã xuất ${data.length} dòng. Đã chạm trần an toàn ${MAX_ADMIN_EXPORT_ROWS} dòng; hãy thu hẹp bộ lọc để xuất phần còn lại.`
        : isAdmin
          ? `Đã xuất ${data.length} dòng nhật ký sự kiện đang lọc.`
          : `Đã xuất ${data.length} dòng đang lọc (tối đa 500 dòng, không kèm ảnh).`);
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">NHẬT KÝ CHI TIẾT</span>
          <h1>Nhật ký sự kiện</h1>
        </div>
        <button className="btn" disabled={exporting} onClick={handleExportCsv} type="button">
          <Download size={15} /> {isAdmin ? "Xuất dữ liệu đầy đủ (CSV)" : "Xuất tối đa 500 dòng (CSV)"}
        </button>
      </div>

      <section className="card" style={{ padding: 16 }}>
        <form
          className="events-filter"
          onSubmit={(e) => {
            e.preventDefault();
            if (page === 0) fetchPage();
            else setPage(0);
          }}
        >
          <label>
            <span className="lbl">Biển số</span>
            <input className="in" onChange={(e) => { setPlate(e.target.value); setPage(0); }} placeholder="VD: 51A-123" value={plate} />
          </label>
          <label>
            <span className="lbl">Camera</span>
            <select className="in" onChange={(e) => { setCamId(e.target.value); setPage(0); }} value={camId}>
              <option value="">Tất cả camera</option>
              {cameras.map((c) => <option key={c.cam_id} value={c.cam_id}>{c.cam_id}</option>)}
            </select>
          </label>
          <label>
            <span className="lbl">Loại xe</span>
            <select className="in" onChange={(e) => { setVType(e.target.value); setPage(0); }} value={vType}>
              <option value="">Tất cả</option>
              <option value="car">Ô tô</option>
              <option value="motorcycle">Xe máy</option>
              <option value="truck">Xe tải</option>
              <option value="bus">Xe buýt</option>
            </select>
          </label>
          <label>
            <span className="lbl">Màu xe</span>
            <select className="in" value={color} onChange={(e) => { setColor(e.target.value); setPage(0); }}>
              <option value="">Tất cả màu</option>
              {VEHICLE_COLORS.map((key) =>
                <option key={key} value={key}>{labelColor(key)}</option>)}
            </select>
          </label>
          <label>
            <span className="lbl">Đợt video</span>
            <select className="in" onChange={(e) => { setBatchId(e.target.value); setPage(0); }} value={batchId}>
              <option value="">Tất cả đợt</option>
              {batches.map((b) => <option key={b.batch_id} value={b.batch_id}>{formatClipLabel(b, isAdmin)}</option>)}
            </select>
          </label>
          <button className="btn pri" type="submit"><Search size={14} /> Lọc</button>
        </form>
      </section>

      <div className="feature-toolbar">
        <button className={gallery ? "btn" : "btn pri"} aria-pressed={!gallery} onClick={() => { setGallery(false); setPage(0); }}>Danh sách</button>
        <button className={gallery ? "btn pri" : "btn"} aria-pressed={gallery} onClick={() => { setGallery(true); setPage(0); }}>Thư viện ảnh</button>
      </div>

      {error && <ErrorState message={error} onRetry={() => fetchPage()} />}
      {error ? null : loading ? (
        <LoadingSkeleton rows={6} />
      ) : rows.length ? (
        <section className="card table-scroll">
          {gallery ? (
            <div className="photo-grid">
              {rows.map((ev) => (
                <button className="photo-tile" type="button" key={ev.event_id} onClick={() => setLightboxEvent(ev)}>
                  <span className="photo-preview">
                    <AuthImage className="photo-crop" path={ev.image_path} />
                    {ev.image_path && <ZoomIn className="zoom-badge" aria-hidden="true" />}
                  </span>
                  <strong>{ev.plate_text || "Chưa đọc biển"} · {ev.cam_id}</strong>
                  <span>{formatDateTimeSeconds(ev.timestamp)}</span>
                  <span>{labelVehicleType(ev.vehicle_type)} · {labelColor(ev.color)}</span>
                  <span className="photo-tile-batch">Đợt {batchLabelById(batches, ev.batch_id, isAdmin)}</span>
                </button>
              ))}
            </div>
          ) : (
            <table className="data-table stack-table events-table">
              <thead>
                <tr>
                  <th className="nowrap">Ảnh xe</th>
                  <th className="nowrap">Thời gian</th>
                  <th className="nowrap">Camera</th>
                  <th className="nowrap">Đợt video</th>
                  <th className="nowrap">Biển số</th>
                  <th className="nowrap">Loại &amp; Màu</th>
                  <th className="nowrap">Độ tin cậy</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((ev) => {
                  const conf = labelConfidence(ev.confidence_score, isAdmin);
                  const [timeText, dateText] = splitDateTime(ev.timestamp);
                  return (
                    <tr key={ev.event_id}>
                      <td className="stack-title">
                        {ev.image_path ? (
                          <button
                            aria-label={`Phóng to ảnh xe tại ${ev.cam_id}`}
                            className="event-image-button"
                            onClick={() => setLightboxEvent(ev)}
                            type="button"
                          >
                            <AuthImage className="mini-crop" path={ev.image_path} />
                            <ZoomIn className="zoom-badge" aria-hidden="true" />
                          </button>
                        ) : <AuthImage className="mini-crop" path={ev.image_path} />}
                      </td>
                      <td className="ev-time" data-label="Thời gian">
                        <div>
                          <strong className="nowrap">{timeText}</strong>
                          {dateText && <span className="table-subtext nowrap">{dateText}</span>}
                        </div>
                      </td>
                      <td className="ev-cam" data-label="Camera"><strong className="events-cam">{ev.cam_name || ev.cam_id}</strong></td>
                      <td className="ev-batch" data-label="Đợt video"><span className="events-batch">{batchLabelById(batches, ev.batch_id, isAdmin)}</span></td>
                      <td className="ev-plate" data-label="Biển số"><span className="plate-chip nowrap">{ev.plate_text || "Chưa đọc"}</span></td>
                      <td className="ev-type" data-label="Loại & Màu">
                        <div>
                          <strong className="nowrap">{labelVehicleType(ev.vehicle_type)}</strong>
                          <span className="table-subtext nowrap">{labelColor(ev.color)}</span>
                        </div>
                      </td>
                      <td className="ev-conf" data-label="Độ tin cậy">
                        <span className="nowrap" style={{ color: conf.tone === "ok" ? "#157347" : "#b45309", fontWeight: 700 }}>
                          {conf.text}
                        </span>
                      </td>
                      <td className="stack-actions">
                        <button
                          className="btn btn-sm"
                          onClick={() => onOpenJourneyByEvent(ev)}
                          title={isAdmin && (ev.global_id || ev.vehicle_id) ? `Mã xe ${ev.global_id || ev.vehicle_id}` : undefined}
                          type="button"
                        >
                          Hành trình
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="table-footer">
            <span>Tổng <b>{formatCount(total)}</b> sự kiện</span>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)} type="button">
                Trước
              </button>
              <span>Trang {page + 1} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}</span>
              <button
                className="btn btn-sm"
                disabled={(page + 1) * PAGE_SIZE >= total}
                onClick={() => setPage((p) => p + 1)}
                type="button"
              >
                Sau
              </button>
            </div>
          </div>
        </section>
      ) : (
        <EmptyState description="Không có sự kiện nào khớp điều kiện." icon={Search} title="Chưa có sự kiện" />
      )}
      {lightboxEvent && (
        <PhotoViewer events={rows} current={lightboxEvent} onSelect={setLightboxEvent}
          onJourney={onOpenJourneyByEvent} onClose={() => setLightboxEvent(null)} isAdmin={isAdmin} />
      )}
    </div>
  );
}

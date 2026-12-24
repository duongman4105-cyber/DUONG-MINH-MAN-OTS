import { useEffect, useMemo, useState } from "react";
import { searchJourneys } from "../api.js";
import PhotoViewer from "../components/PhotoViewer.jsx";
import { Search, ZoomIn } from "lucide-react";
import { AuthImage, EmptyState, ErrorState, LoadingSkeleton } from "../components/SharedUI.jsx";
import { formatCount, formatTimeOnly, getRangeBounds, toIsoVnOffset } from "../lib/format.js";
import { COLOR_HEX, VEHICLE_COLORS, labelColor, labelConfidence, labelVehicleType, labelView } from "../lib/labels.js";

const TYPES = [
  ["", "Tất cả"],
  ["car", "Ô tô"],
  ["motorcycle", "Xe máy"],
  ["truck", "Xe tải"],
  ["bus", "Xe buýt"],
];

const COLORS = [
  ["", "Tất cả", "transparent"],
  ...VEHICLE_COLORS.map((key) => [key, labelColor(key), COLOR_HEX[labelColor(key)]]),
];

const DEFAULT_ADVANCED = { batch: "", gid: "", method: "", mode: "", period: "all", from: "", to: "" };

export default function SearchPage({
  batches,
  cameras,
  rangeKey,
  refreshKey,
  isAdmin,
  initialPlate,
  onOpenJourney,
}) {
  const [gallery, setGallery] = useState(null);
  const [plate, setPlate] = useState(initialPlate || "");
  const [vType, setVType] = useState("");
  const [color, setColor] = useState("");
  const [camFilter, setCamFilter] = useState("");
  const [pickedCams, setPickedCams] = useState([]);
  const [minCams, setMinCams] = useState(2);
  const [advanced, setAdvanced] = useState({ ...DEFAULT_ADVANCED, period: rangeKey });
  const { batch, gid, method, mode, period, from, to } = advanced;
  const change = (field) => (e) => {
    const value = e.target.value;
    setAdvanced((state) => ({ ...state, [field]: value }));
    if (field === "method" && value === "single_camera") setMinCams(1);
  };
  const [sortBy, setSortBy] = useState("time");

  const [requestPage, setRequestPage] = useState({ key: "", index: 0 });
  const [result, setResult] = useState({ tracks: [], total: 0 });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const limit = 25;
  const key = JSON.stringify([plate, color, vType, minCams, pickedCams, advanced, sortBy]);
  const index = requestPage.key === key ? requestPage.index : 0;
  const filtered = result.tracks;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = window.setTimeout(async () => {
      try {
        if (period === "custom" && from && to && Date.parse(toIsoVnOffset(from)) > Date.parse(toIsoVnOffset(to))) {
          throw new Error("Thời gian bắt đầu phải trước hoặc bằng thời gian kết thúc.");
        }
        const bounds = period === "custom"
          ? { start_time: toIsoVnOffset(from), end_time: toIsoVnOffset(to) }
          : getRangeBounds(period);
        const page = await searchJourneys({
          ...bounds, batch_id: batch, global_id: gid.trim(), mode, match_method: method,
          plate_text: plate.trim(), color, vehicle_type: vType,
          min_cameras: minCams || 1, cameras: pickedCams, sort: sortBy,
          offset: index * limit, limit,
        }, controller.signal);
        if (!controller.signal.aborted) {
          setResult(page);
          if (index && index * limit >= page.total) setRequestPage({ key, index: 0 });
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [plate, color, vType, minCams, pickedCams, sortBy, batch, gid, method, mode, period, from, to, index, key, retry, refreshKey]);

  const visibleCameras = useMemo(() => {
    const q = camFilter.trim().toLowerCase();
    return cameras.filter((c) => !q || c.cam_id.toLowerCase().includes(q) || (c.cam_name || "").toLowerCase().includes(q));
  }, [cameras, camFilter]);

  function toggleCam(id) {
    setPickedCams((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function clearFilters() {
    setPlate("");
    setVType("");
    setColor("");
    setCamFilter("");
    setPickedCams([]);
    setMinCams(1);
    setSortBy("time");
    setAdvanced(DEFAULT_ADVANCED);
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">TRA CỨU ĐA CAMERA</span>
          <h1>Tìm xe</h1>
        </div>
      </div>

      {gallery && (
        <PhotoViewer events={gallery.track.events} current={gallery.current}
          onSelect={(current) => setGallery({ ...gallery, current })}
          onClose={() => setGallery(null)} onJourney={() => onOpenJourney(gallery.track)} />
      )}
      <div className="search-layout">
        <aside className="card filter-sidebar">
          <div className="filter-block">
            <span className="lbl">Biển số</span>
            <input
              className="in"
              onChange={(e) => setPlate(e.target.value)}
              placeholder="Gõ vài số, ví dụ 123"
              value={plate}
            />
            <small className="muted-hint">Không cần gõ dấu chấm, gạch ngang.</small>
          </div>

          <label className="filter-block">
            <span className="lbl">Tìm phương tiện theo đợt (Batch)</span>
            <select className="in" onChange={change("batch")} value={batch}>
              <option value="">Tất cả đợt</option>
              {batches.map((b) => (
                <option key={b.batch_id} value={b.batch_id}>
                  {b.name ? `${b.name} · ` : ""}{b.batch_id}
                </option>
              ))}
            </select>
            <small className="muted-hint">Chọn một đợt để giới hạn kết quả tìm xe.</small>
          </label>

          <label className="filter-block">
            <span className="lbl">Thời gian ghi nhận</span>
            <select className="in" value={period} onChange={change("period")}>
              <option value="all">Tất cả thời gian</option>
              <option value="today">Hôm nay</option>
              <option value="7d">7 ngày gần nhất</option>
              <option value="30d">30 ngày gần nhất</option>
              <option value="custom">Tùy chọn giờ Việt Nam</option>
            </select>
          </label>
          {period === "custom" && (
            <div className="field-stack">
              <label><span className="lbl">Từ lúc (GMT+7)</span>
                <input className="in" type="datetime-local" step="1" value={from} onChange={change("from")} />
              </label>
              <label><span className="lbl">Đến lúc (GMT+7)</span>
                <input className="in" type="datetime-local" step="1" value={to} onChange={change("to")} />
              </label>
            </div>
          )}

          <details className="advanced-search">
            <summary>Bộ lọc nâng cao{(gid || method || mode || minCams > 2) && " · Đang dùng"}</summary>
            <div className="field-stack">
              <label><span className="lbl">Global ID</span>
                <input className="in" value={gid} onChange={change("gid")} placeholder="Nhập mã đầy đủ" />
              </label>
              <label><span className="lbl">Số camera tối thiểu</span>
                <input className="in" type="number" min="1" value={minCams}
                  onChange={(e) => setMinCams(e.target.value ? Math.max(1, Math.trunc(Number(e.target.value))) : "")}
                  onBlur={() => setMinCams(minCams || 1)} />
              </label>
              <label><span className="lbl">Cách ghép</span>
                <select className="in" onChange={change("method")} value={method}>
                  <option value="">Tất cả</option>
                  <option value="vector">Đặc trưng hình ảnh</option>
                  <option value="mutual">Chọn nhau</option>
                  <option value="manual">Người xác nhận</option>
                  <option value="plate">Biển số giống</option>
                  <option value="single_camera">Một camera</option>
                </select>
              </label>
              <label><span className="lbl">Chế độ ghép đang dùng</span>
                <select className="in" onChange={change("mode")} value={mode}>
                  <option value="">Tất cả</option>
                  <option value="hybrid">Hybrid</option>
                  <option value="single">Single</option>
                </select>
              </label>
            </div>
          </details>

          <div className="filter-block">
            <span className="lbl">Loại xe</span>
            <div className="pill-wrap">
              {TYPES.map(([k, label]) => (
                <button
                  className={`pill-btn ${vType === k ? "on" : ""}`}
                  key={k}
                  onClick={() => setVType(k)}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-block">
            <span className="lbl">Màu xe</span>
            <div className="pill-wrap">
              {COLORS.map(([k, label, hex]) => (
                <button
                  className={`pill-btn ${color === k ? "on" : ""}`}
                  key={k}
                  onClick={() => setColor(k)}
                  type="button"
                >
                  {hex !== "transparent" && <span className="color-dot" style={{ background: hex }} />}
                  {label}
                </button>
              ))}
            </div>
            <small style={{ color: "#b45309", fontSize: 12 }}>
              Màu ở camera tối có thể sai. Nếu không ra, thử bỏ chọn màu.
            </small>
          </div>

          <div className="filter-block">
            <span className="lbl">Đi qua camera</span>
            <small className="muted-hint">Xe phải đi qua tất cả camera đã chọn.</small>
            <input
              className="in"
              onChange={(e) => setCamFilter(e.target.value)}
              placeholder="Gõ tên camera để lọc"
              value={camFilter}
            />
            <div className="cam-check-list">
              {visibleCameras.map((c) => (
                <label className="cam-check-item" key={c.cam_id}>
                  <input
                    checked={pickedCams.includes(c.cam_id)}
                    onChange={() => toggleCam(c.cam_id)}
                    type="checkbox"
                  />
                  <span>
                    <b>{c.cam_id}</b> {c.cam_name && c.cam_name !== c.cam_id ? `· ${c.cam_name}` : labelView(c.view)}
                  </span>
                </label>
              ))}
              {!visibleCameras.length && <small className="muted-hint">Chưa có camera phù hợp.</small>}
            </div>
          </div>

          <label className="cam-check-item">
            <input checked={minCams >= 2} onChange={(e) => setMinCams(e.target.checked ? 2 : 1)} type="checkbox" />
            <span>Chỉ xe đi qua từ {Math.max(2, minCams)} camera</span>
          </label>

          <button className="btn" onClick={clearFilters} style={{ width: "100%" }} type="button">
            Xóa bộ lọc
          </button>
        </aside>

        <section className="search-results">
          <div className="results-bar">
            <span><b>{formatCount(result.total)} xe</b> khớp điều kiện</span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14 }}>
              Sắp xếp
              <select className="in" onChange={(e) => setSortBy(e.target.value)} style={{ minHeight: 36 }} value={sortBy}>
                <option value="time">Giờ xuất hiện</option>
                <option value="cams">Số camera đi qua</option>
              </select>
            </label>
          </div>

          {error ? <ErrorState message={error} onRetry={() => setRetry((n) => n + 1)} /> : loading ? (
            <LoadingSkeleton rows={5} />
          ) : filtered.length ? (
            <div className="card table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Ảnh ở từng camera</th>
                    <th>Xe</th>
                    <th>Biển số</th>
                    <th>Đường đi</th>
                    <th>Thời gian</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((tr) => {
                    const conf = labelConfidence(tr.score, isAdmin);
                    const photos = tr.events.filter((ev) => ev.image_path);
                    return (
                      <tr
                        aria-label={`Mở hành trình ${labelVehicleType(tr.vehicle_type)} ${tr.plate_text || "chưa đọc biển"}`}
                        className="row-link"
                        key={tr.key}
                        onClick={() => onOpenJourney(tr)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && e.target === e.currentTarget) onOpenJourney(tr);
                        }}
                        tabIndex={0}
                      >
                        <td>
                          <div className="row-link-cell">
                            <span aria-hidden="true" className="row-link-arrow">›</span>
                            {photos.slice(0, 2).map((ev) => (
                              <button className="event-image-button" key={ev.event_id} type="button"
                                aria-label={"Phóng to ảnh xe tại " + ev.cam_id}
                                onClick={(e) => { e.stopPropagation(); setGallery({ track: tr, current: ev }); }}>
                                <AuthImage className="mini-crop" path={ev.image_path} />
                                <ZoomIn className="zoom-badge" aria-hidden="true" />
                              </button>
                            ))}
                            {!photos.length && <AuthImage className="mini-crop" />}
                            {photos.length > 2 && <span className="more-chip">+{photos.length - 2}</span>}
                          </div>
                        </td>
                        <td>
                          <strong>{labelVehicleType(tr.vehicle_type)}</strong>
                          <span className="table-subtext">{labelColor(tr.color)}</span>
                        </td>
                        <td>
                          <span className="plate-chip">{tr.plate_text || "Chưa đọc"}</span>
                          {tr.global_id && <span className="table-subtext">{tr.global_id}</span>}
                        </td>
                        <td>
                          <strong>{tr.camera_ids.join(" → ")}</strong>
                          <span className="table-subtext">qua {tr.camera_count} camera</span>
                        </td>
                        <td>
                          <span>{formatTimeOnly(tr.start_time)} – {formatTimeOnly(tr.end_time)}</span>
                          <span className="table-subtext" style={{ color: conf.tone === "ok" ? "#157347" : "#b45309", fontWeight: 700 }}>
                            {conf.text}
                          </span>
                        </td>
                        <td>
                          <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onOpenJourney(tr); }} type="button">
                            Hành trình
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              action={
                <button className="btn btn-sm" onClick={clearFilters} type="button">
                  Bỏ bớt điều kiện lọc
                </button>
              }
              description="Thử bỏ chọn màu xe hoặc bỏ bớt ký tự biển số để mở rộng kết quả."
              icon={Search}
              title="Không tìm thấy xe phù hợp"
            />
          )}
          {!loading && !error && result.total > limit && (
            <div className="journey-pages">
              <button className="btn btn-sm" disabled={!index} onClick={() => setRequestPage({ key, index: index - 1 })}>Trước</button>
              <span>Trang {index + 1} / {Math.ceil(result.total / limit)}</span>
              <button className="btn btn-sm" disabled={(index + 1) * limit >= result.total} onClick={() => setRequestPage({ key, index: index + 1 })}>Sau</button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

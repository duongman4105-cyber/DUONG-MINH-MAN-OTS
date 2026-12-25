import { useEffect, useMemo, useRef, useState } from "react";
import { searchJourneys } from "../api.js";
import PhotoViewer from "../components/PhotoViewer.jsx";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { AuthImage, EmptyState, ErrorState, LoadingSkeleton } from "../components/SharedUI.jsx";
import {
  batchLabelById, formatClipLabel, formatCount, formatTimeOnly, getRangeBounds, toIsoVnOffset,
} from "../lib/format.js";
import { COLOR_LABELS, VEHICLE_COLORS, labelColor, labelConfidence, labelVehicleType, labelView } from "../lib/labels.js";

const TYPES = [
  ["car", "Ô tô"],
  ["motorcycle", "Xe máy"],
  ["truck", "Xe tải"],
  ["bus", "Xe buýt"],
];

const PERIODS = [
  ["today", "Hôm nay"],
  ["7d", "7 ngày"],
  ["30d", "30 ngày"],
  ["all", "Tất cả"],
  ["custom", "Tùy chọn"],
];

const METHODS = [
  ["vector", "Đặc trưng hình ảnh"],
  ["mutual", "Chọn nhau"],
  ["manual", "Người xác nhận"],
  ["plate", "Biển số giống"],
  ["single_camera", "Một camera"],
];

const MODES = [
  ["hybrid", "Kết hợp 2 mô hình"],
  ["single", "Chỉ dùng 1 mô hình"],
];

const COLOR_HINT = "Màu ở camera tối có thể sai. Nếu không ra, thử bỏ chọn màu.";

function optionLabel(options, value) {
  return options.find(([key]) => key === value)?.[1] || value;
}

function initialFilters(rangeKey, plate = "") {
  return {
    plate,
    vType: "",
    color: "",
    period: rangeKey || "all",
    from: "",
    to: "",
    pickedCams: [],
    minCams: 2,
    batch: "",
    gid: "",
    method: "",
    mode: "",
  };
}

const dayMonthFormat = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
});

function formatDayMonth(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  // Built from parts: some browsers print vi-VN day/month with a dash.
  const parts = Object.fromEntries(dayMonthFormat.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day}/${parts.month}`;
}

// "13:14:57–13:15:07 · 22/12"
function formatTrackTime(track) {
  const start = track.start_time ? formatTimeOnly(track.start_time) : "";
  const end = track.end_time ? formatTimeOnly(track.end_time) : "";
  if (!start && !end) return "—";
  const span = start && end && start !== end ? `${start}–${end}` : start || end;
  const day = formatDayMonth(track.start_time || track.end_time);
  return day ? `${span} · ${day}` : span;
}

// "Ô tô xám"; an unknown colour leaves only the vehicle type.
function vehicleTitle(track) {
  const type = labelVehicleType(track.vehicle_type);
  const key = String(track.color || "").trim().toLowerCase();
  return COLOR_LABELS[key] ? `${type} ${labelColor(key).toLowerCase()}` : type;
}

export default function SearchPage({
  batches,
  cameras,
  rangeKey,
  refreshKey,
  isAdmin,
  initialPlate,
  onOpenJourney,
}) {
  const [filters, setFilters] = useState(() => initialFilters(rangeKey, initialPlate || ""));
  const { plate, vType, color, period, from, to, pickedCams, minCams, batch, gid, method, mode } = filters;
  const [camFilter, setCamFilter] = useState("");
  const [sortBy, setSortBy] = useState("time");
  const [moreOpen, setMoreOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [gallery, setGallery] = useState(null);

  const filtersRef = useRef(null);
  const moreButtonRef = useRef(null);
  const drawerButtonRef = useRef(null);
  const drawerCloseRef = useRef(null);
  const photoButtons = useRef(new Map());

  const [requestPage, setRequestPage] = useState({ key: "", index: 0 });
  const [result, setResult] = useState({ tracks: [], total: 0 });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const limit = 25;
  const key = JSON.stringify([filters, sortBy]);
  const index = requestPage.key === key ? requestPage.index : 0;
  const tracks = result.tracks;

  function setField(field, value) {
    setFilters((state) => {
      const next = { ...state, [field]: value };
      if (field === "method" && value === "single_camera") next.minCams = 1;
      if (field === "period" && value !== "custom") { next.from = ""; next.to = ""; }
      return next;
    });
  }
  const change = (field) => (e) => setField(field, e.target.value);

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

  // Close the "more filters" box on outside click or Esc.
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e) => {
      if (filtersRef.current && !filtersRef.current.contains(e.target)) setMoreOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { setMoreOpen(false); moreButtonRef.current?.focus(); }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    drawerCloseRef.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") closeDrawer(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  const visibleCameras = useMemo(() => {
    const q = camFilter.trim().toLowerCase();
    return cameras.filter((c) => !q || c.cam_id.toLowerCase().includes(q) || (c.cam_name || "").toLowerCase().includes(q));
  }, [cameras, camFilter]);

  function toggleCam(id) {
    setField("pickedCams", pickedCams.includes(id) ? pickedCams.filter((x) => x !== id) : [...pickedCams, id]);
  }

  function clearFilters() {
    setFilters(initialFilters(rangeKey));
    setCamFilter("");
    setSortBy("time");
  }

  function closeDrawer() {
    setDrawerOpen(false);
    drawerButtonRef.current?.focus();
  }

  function closeGallery() {
    const button = gallery ? photoButtons.current.get(gallery.track.key) : null;
    setGallery(null);
    button?.focus();
  }

  // One chip per filter that differs from the page's opening state.
  const extraChips = [
    ...pickedCams.map((id) => ({ id: `cam-${id}`, text: `Qua ${id}`, clear: () => toggleCam(id) })),
    minCams < 2 && { id: "min", text: "Cả xe qua 1 camera", clear: () => setField("minCams", 2) },
    batch && {
      id: "batch",
      text: `Đợt ${batchLabelById(batches, batch, isAdmin)}`,
      clear: () => setField("batch", ""),
    },
    isAdmin && gid.trim() && { id: "gid", text: `Mã xe ${gid.trim()}`, clear: () => setField("gid", "") },
    isAdmin && method && { id: "method", text: optionLabel(METHODS, method), clear: () => setField("method", "") },
    isAdmin && mode && { id: "mode", text: optionLabel(MODES, mode), clear: () => setField("mode", "") },
  ].filter(Boolean);
  const mainChips = [
    vType && { id: "type", text: optionLabel(TYPES, vType), clear: () => setField("vType", "") },
    color && { id: "color", text: labelColor(color), clear: () => setField("color", "") },
    period !== (rangeKey || "all") && {
      id: "period",
      text: period === "custom" ? "Thời gian tùy chọn" : optionLabel(PERIODS, period),
      clear: () => setFilters((state) => ({ ...state, period: rangeKey || "all", from: "", to: "" })),
    },
  ].filter(Boolean);
  const plateChip = plate.trim() ? [{ id: "plate", text: `Biển ${plate.trim()}`, clear: () => setField("plate", "") }] : [];
  const chips = [...plateChip, ...mainChips, ...extraChips];
  const extraCount = extraChips.length;
  const drawerCount = mainChips.length + extraChips.length;

  const renderMainFilters = (labeled) => (
    <>
      <label className="search-field search-field-type">
        {labeled && <span className="search-field-label">Loại xe</span>}
        <select aria-label="Loại xe" className="in" onChange={change("vType")} value={vType}>
          <option value="">Mọi loại xe</option>
          {TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <label className="search-field search-field-color" title={COLOR_HINT}>
        {labeled && <span className="search-field-label">Màu</span>}
        <span className="search-color">
          {color && <span aria-hidden="true" className={`search-dot search-dot-${color}`} />}
          <select aria-label="Màu" className={`in ${color ? "has-dot" : ""}`} onChange={change("color")} title={COLOR_HINT} value={color}>
            <option value="">Mọi màu</option>
            {VEHICLE_COLORS.map((k) => <option key={k} value={k}>{labelColor(k)}</option>)}
          </select>
        </span>
      </label>
      <label className="search-field search-field-period">
        {labeled && <span className="search-field-label">Thời gian</span>}
        <select aria-label="Thời gian" className="in" onChange={change("period")} value={period}>
          {PERIODS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      {period === "custom" && (
        <>
          <label className="search-field search-field-date">
            {labeled && <span className="search-field-label">Từ lúc</span>}
            <input aria-label="Từ lúc" className="in" onChange={change("from")} step="1" type="datetime-local" value={from} />
          </label>
          <label className="search-field search-field-date">
            {labeled && <span className="search-field-label">Đến lúc</span>}
            <input aria-label="Đến lúc" className="in" onChange={change("to")} step="1" type="datetime-local" value={to} />
          </label>
        </>
      )}
    </>
  );

  const renderExtraFilters = () => (
    <div className="search-extra">
      <div className="search-extra-group">
        <span className="search-field-label">Đi qua camera</span>
        {cameras.length > 6 && (
          <input
            aria-label="Lọc tên camera"
            className="in"
            onChange={(e) => setCamFilter(e.target.value)}
            placeholder="Gõ tên camera"
            value={camFilter}
          />
        )}
        <div className="cam-check-list">
          {visibleCameras.map((c) => (
            <label className="cam-check-item" key={c.cam_id}>
              <input checked={pickedCams.includes(c.cam_id)} onChange={() => toggleCam(c.cam_id)} type="checkbox" />
              <span>
                <b>{c.cam_id}</b> · {c.cam_name && c.cam_name !== c.cam_id ? c.cam_name : labelView(c.view)}
              </span>
            </label>
          ))}
          {!visibleCameras.length && <span className="search-extra-empty">Chưa có camera phù hợp.</span>}
        </div>
      </div>

      <label className="cam-check-item">
        <input checked={minCams >= 2} onChange={(e) => setField("minCams", e.target.checked ? 2 : 1)} type="checkbox" />
        <span>Chỉ xe đi qua từ 2 camera</span>
      </label>

      <label className="search-field">
        <span className="search-field-label">Đợt video</span>
        <select className="in" onChange={change("batch")} value={batch}>
          <option value="">Tất cả đợt</option>
          {batches.map((b) => (
            <option key={b.batch_id} value={b.batch_id}>{formatClipLabel(b, isAdmin)}</option>
          ))}
        </select>
      </label>

      {isAdmin && (
        <div className="search-extra-admin">
          <label className="search-field">
            <span className="search-field-label">Mã xe</span>
            <input className="in" onChange={change("gid")} placeholder="Nhập mã đầy đủ" value={gid} />
          </label>
          <label className="search-field">
            <span className="search-field-label">Cách ghép</span>
            <select className="in" onChange={change("method")} value={method}>
              <option value="">Tất cả</option>
              {METHODS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <label className="search-field">
            <span className="search-field-label">Chế độ</span>
            <select className="in" onChange={change("mode")} value={mode}>
              <option value="">Tất cả</option>
              {MODES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
        </div>
      )}
    </div>
  );

  return (
    <div className="page-stack search-page">
      <div className="page-heading">
        <h1>Tìm xe</h1>
      </div>

      {gallery && (
        <PhotoViewer
          current={gallery.current}
          events={gallery.track.events}
          isAdmin={isAdmin}
          onClose={closeGallery}
          onJourney={() => onOpenJourney(gallery.track)}
          onSelect={(current) => setGallery((state) => ({ ...state, current }))}
        />
      )}

      <div className="search-filters" ref={filtersRef}>
        <div className="search-plate">
          <input
            aria-label="Biển số"
            className="in"
            onChange={(e) => setField("plate", e.target.value)}
            placeholder="Biển số, ví dụ 565"
            value={plate}
          />
          {plate && (
            <button aria-label="Xóa chữ" className="search-plate-clear" onClick={() => setField("plate", "")} type="button">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="search-filter-group">
          {renderMainFilters(false)}
          <button
            aria-expanded={moreOpen}
            className="btn search-more-button"
            onClick={() => setMoreOpen((open) => !open)}
            ref={moreButtonRef}
            type="button"
          >
            <SlidersHorizontal size={15} /> Thêm bộ lọc ({extraCount})
          </button>
        </div>

        <button
          aria-expanded={drawerOpen}
          className="btn search-drawer-button"
          onClick={() => setDrawerOpen(true)}
          ref={drawerButtonRef}
          type="button"
        >
          <SlidersHorizontal size={15} /> Bộ lọc ({drawerCount})
        </button>

        {moreOpen && (
          <div aria-label="Thêm bộ lọc" className="search-more-panel" role="group">
            {renderExtraFilters()}
            <div className="search-more-foot">
              <button className="btn btn-sm" onClick={() => { setMoreOpen(false); moreButtonRef.current?.focus(); }} type="button">
                Xong
              </button>
            </div>
          </div>
        )}
      </div>

      {chips.length > 0 && (
        <div className="search-chips">
          {chips.map((chip) => (
            <button aria-label={`Bỏ lọc ${chip.text}`} className="search-chip" key={chip.id} onClick={chip.clear} type="button">
              {chip.text} <X aria-hidden="true" size={14} />
            </button>
          ))}
          <button className="search-clear-all" onClick={clearFilters} type="button">Xóa hết</button>
        </div>
      )}

      {drawerOpen && (
        <div className="search-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeDrawer(); }}>
          <section aria-label="Bộ lọc" aria-modal="true" className="search-drawer" role="dialog">
            <div className="search-drawer-head">
              <h2>Bộ lọc</h2>
              <button aria-label="Đóng" className="icon-button" onClick={closeDrawer} ref={drawerCloseRef} type="button">
                <X size={18} />
              </button>
            </div>
            <div className="search-drawer-body">
              {renderMainFilters(true)}
              {renderExtraFilters()}
            </div>
            <div className="search-drawer-foot">
              <button className="btn" onClick={clearFilters} type="button">Xóa hết</button>
              <button className="btn pri" onClick={closeDrawer} type="button">
                {loading || error ? "Xem kết quả" : `Xem ${formatCount(result.total)} xe`}
              </button>
            </div>
          </section>
        </div>
      )}

      <section className="search-results">
        <div className="search-results-bar">
          <strong>{loading ? "Đang tìm…" : error ? "—" : `${formatCount(result.total)} xe`}</strong>
          <label className="search-sort">
            <span>Sắp xếp</span>
            <select className="in" onChange={(e) => setSortBy(e.target.value)} value={sortBy}>
              <option value="time">Giờ xuất hiện</option>
              <option value="cams">Số camera đi qua</option>
            </select>
          </label>
        </div>

        {error ? <ErrorState message={error} onRetry={() => setRetry((n) => n + 1)} /> : loading ? (
          <LoadingSkeleton rows={5} />
        ) : tracks.length ? (
          <div className="search-cards">
            {tracks.map((tr) => {
              const conf = labelConfidence(tr.score);
              const photos = tr.events.filter((ev) => ev.image_path);
              const first = photos[0];
              const morePhotos = photos.length - 1;
              const title = vehicleTitle(tr);
              return (
                <article
                  className="search-card"
                  key={tr.key}
                  onClick={() => onOpenJourney(tr)}
                  title={isAdmin && tr.global_id ? `Mã xe ${tr.global_id}` : undefined}
                >
                  {first ? (
                    <button
                      aria-label={`Xem ảnh xe tại ${first.cam_id}`}
                      className="search-card-photo"
                      onClick={(e) => { e.stopPropagation(); setGallery({ track: tr, current: first }); }}
                      ref={(node) => {
                        if (node) photoButtons.current.set(tr.key, node);
                        else photoButtons.current.delete(tr.key);
                      }}
                      type="button"
                    >
                      <AuthImage className="search-card-img" path={first.image_path} />
                      {morePhotos > 0 && <span className="search-card-more">+{morePhotos} ảnh</span>}
                    </button>
                  ) : (
                    <span className="search-card-photo is-empty">
                      <AuthImage className="search-card-img" />
                    </span>
                  )}
                  <button
                    aria-label={`Mở hành trình ${title} ${tr.plate_text || "chưa đọc biển"}`}
                    className="search-card-main"
                    type="button"
                  >
                    <span className="search-card-title">
                      {title} · {tr.plate_text
                        ? <span className="search-card-plate">{tr.plate_text}</span>
                        : <span className="search-card-noplate">chưa đọc biển</span>}
                    </span>
                    <span className="search-card-route">{tr.camera_ids.length ? tr.camera_ids.join(" → ") : "—"}</span>
                    <span className="search-card-batch">Đợt video: {batchLabelById(batches, tr.batch_id, isAdmin)}</span>
                    <span className="search-card-meta">
                      <span>{formatTrackTime(tr)}</span>
                      <span className={`search-conf is-${conf.tone}`}>{conf.text}</span>
                    </span>
                  </button>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState
            action={chips.length ? (
              <button className="btn btn-sm" onClick={clearFilters} type="button">Xóa hết bộ lọc</button>
            ) : null}
            description="Thử bỏ chọn màu xe hoặc bớt ký tự biển số."
            icon={Search}
            title="Không tìm thấy xe phù hợp"
          />
        )}
        {!loading && !error && result.total > limit && (
          <div className="journey-pages">
            <button className="btn btn-sm" disabled={!index} onClick={() => setRequestPage({ key, index: index - 1 })} type="button">Trước</button>
            <span>Trang {index + 1} / {Math.ceil(result.total / limit)}</span>
            <button className="btn btn-sm" disabled={(index + 1) * limit >= result.total} onClick={() => setRequestPage({ key, index: index + 1 })} type="button">Sau</button>
          </div>
        )}
      </section>
    </div>
  );
}

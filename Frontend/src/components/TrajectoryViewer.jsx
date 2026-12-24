import { useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Minus, Pause, Play, Plus } from "lucide-react";
import { cameraGapSeconds, formatDateTimeSeconds, formatTimeOnly } from "../lib/format.js";

function coordinates(camera, event) {
  const raw = (camera?.location || event.location || "").trim();
  const pair = raw.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  const lat = Number(camera?.latitude ?? camera?.lat ?? pair?.[1]);
  const lon = Number(camera?.longitude ?? camera?.lng ?? pair?.[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

function layout(events, cameras, map) {
  const columns = Math.min(4, events.length);
  const width = Math.max(200, columns * 158);
  const height = Math.max(map ? 270 : 160, Math.ceil(events.length / columns) * 148);
  const coords = events.map((ev) => coordinates(cameras.find((c) => c.cam_id === ev.cam_id), ev));
  if (map && coords.every(Boolean)) {
    const x = coords.map((pos) => pos.lon);
    const y = coords.map((pos) => pos.lat);
    const left = Math.min(...x), top = Math.max(...y);
    const dx = Math.max(...x) - left, dy = top - Math.min(...y);
    const points = coords.map(({ lat, lon }) => ({
      x: dx ? 86 + (lon - left) * (width - 172) / dx : width / 2,
      y: dy ? 60 + (top - lat) * (height - 120) / dy : height / 2,
    }));
    const clash = points.some((p, i) => points.slice(0, i).some((q) =>
      Math.abs(p.x - q.x) < 148 && Math.abs(p.y - q.y) < 95));
    if (!clash) return { points, width, height, geographic: true };
  }
  const points = events.map((_, i) => {
    const row = Math.floor(i / columns);
    const col = row % 2 ? columns - 1 - (i % columns) : i % columns;
    return {
      x: (col + 0.5) * width / columns,
      y: (row + 0.5) * height / Math.ceil(events.length / columns) + (map ? (col % 2 ? 31 : -31) : 0),
    };
  });
  return { points, width, height, geographic: false };
}

function segmentInfo(previous, current, topology, seenTogether) {
  if (!previous) return "Điểm đầu hành trình";
  if (previous.cam_id !== current.cam_id && seenTogether?.has(current.cam_id)) {
    return "Thấy cùng lúc ở " + previous.cam_id + " và " + current.cam_id + " · Hai camera có vùng nhìn chung";
  }
  const gap = cameraGapSeconds(previous, current);
  if (gap === null) return "Chưa có đủ mốc thời gian";
  const time = gap < 0 ? "Ghi hình trùng " + (-gap).toFixed(1) + " giây" : "Từ lúc rời " + previous.cam_id + " đến lúc vào " + current.cam_id + " mất " + gap.toFixed(1) + " giây";
  const route = topology?.routes?.find((r) => (r.from || r.source) === previous.cam_id && (r.to || r.target) === current.cam_id);
  const overlap = topology?.overlap?.some((pair) => pair.includes(previous.cam_id) && pair.includes(current.cam_id));
  const range = route ? " · Khoảng cấu hình " + route.min_s + " đến " + route.max_s + " giây" : "";
  const warning = route && (gap < route.min_s || gap > route.max_s) ? " · Ngoài khoảng cấu hình" : "";
  return time + range + warning + (overlap ? " · Hai camera có vùng nhìn chung" : "");
}

export default function TrajectoryViewer({ events, cameras, topology, seenTogether, index, onSelect }) {
  const [map, setMap] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [playing, setPlaying] = useState(false);
  const viewport = useRef(null);
  const { points, width, height, geographic } = useMemo(() => layout(events, cameras, map), [events, cameras, map]);
  const current = events[index];
  useEffect(() => {
    if (!playing) return;
    if (index >= events.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => onSelect(index + 1), 2200);
    return () => window.clearTimeout(timer);
  }, [index, playing, events.length, onSelect]);

  useEffect(() => {
    const area = viewport.current;
    const target = area?.querySelector('[aria-pressed="true"]');
    if (target) area.scrollTo({
      left: target.offsetLeft - area.clientWidth / 2,
      top: target.offsetTop - area.clientHeight / 2,
    });
  }, [index, zoom, map]);

  if (!current) return null;
  return (
    <div className="field-stack">
      <div className="feature-toolbar">
        <div role="tablist" aria-label="Kiểu sơ đồ" className="feature-toolbar">
          <button className={!map ? "btn pri btn-sm" : "btn btn-sm"} role="tab" aria-selected={!map} onClick={() => setMap(false)}>Sơ đồ camera</button>
          <button className={map ? "btn pri btn-sm" : "btn btn-sm"} role="tab" aria-selected={map} onClick={() => setMap(true)}>Bản đồ khu vực</button>
        </div>
        <div className="feature-toolbar zoom-controls">
          <button className="btn btn-sm" aria-label="Thu nhỏ sơ đồ" disabled={zoom <= 80} onClick={() => setZoom(zoom - 20)}><Minus size={14} /></button>
          <button className="btn btn-sm" title="Đặt lại kích thước" onClick={() => setZoom(100)}>{zoom}%</button>
          <button className="btn btn-sm" aria-label="Phóng to sơ đồ" disabled={zoom >= 200} onClick={() => setZoom(zoom + 20)}><Plus size={14} /></button>
          <button className="btn btn-sm" disabled={events.length < 2} onClick={() => {
            if (!playing && index === events.length - 1) onSelect(0);
            setPlaying(!playing);
          }}>
            {playing ? <Pause size={14} /> : <Play size={14} />}{playing ? "Tạm dừng" : "Phát lại lộ trình"}
          </button>
        </div>
      </div>
      <div ref={viewport} className={map ? "path-viewport area-mode" : "path-viewport"} role="tabpanel">
        <div className="path-plane" style={{ width: zoom + "%", minWidth: width * zoom / 100, height: height * zoom / 100 }}>
          <svg width="100%" height="100%" aria-hidden="true">
            <defs><marker id="path-tip" markerWidth="5" markerHeight="5" refX="2" refY="2.5" orient="auto">
              <path d="M0 0 L5 2.5 L0 5 Z" fill="#2874e8" />
            </marker></defs>
            {points.slice(1).map((b, i) => {
              const a = points[i];
              return <g key={events[i].event_id} strokeWidth="3" stroke="#2874e8" opacity={i < index ? 1 : 0.55}>
                <line x1={a.x / width * 100 + "%"} y1={a.y / height * 100 + "%"}
                  x2={(a.x + b.x) / width * 50 + "%"} y2={(a.y + b.y) / height * 50 + "%"} markerEnd="url(#path-tip)" />
                <line x1={(a.x + b.x) / width * 50 + "%"} y1={(a.y + b.y) / height * 50 + "%"}
                  x2={b.x / width * 100 + "%"} y2={b.y / height * 100 + "%"} />
              </g>;
            })}
          </svg>
          {events.map((ev, i) => (
            <button key={ev.event_id} className={map ? "map-pin" : "trajectory-node"}
              aria-pressed={i === index} title={ev.cam_name || ev.cam_id}
              style={{ left: points[i].x / width * 100 + "%", top: points[i].y / height * 100 + "%", transform: "translate(-50%, -50%) scale(" + zoom / 100 + ")" }}
              onClick={() => { setPlaying(false); onSelect(i); }}>
              {map && <MapPin size={17} />}
              <b>{i + 1} · {ev.cam_id}</b>
              <span>{formatTimeOnly(ev.timestamp)}</span>
            </button>
          ))}
        </div>
      </div>
      {map && <small className="muted-hint">{geographic
        ? "Vị trí tương đối theo tọa độ camera. Đường nối thể hiện thứ tự ghi nhận."
        : "Thiếu tọa độ hoặc các điểm quá gần nhau. Vị trí minh họa theo thứ tự ghi nhận."}</small>}
      <div className="path-summary" aria-live="polite">
        <strong>{current.cam_name || current.cam_id} · {formatDateTimeSeconds(current.timestamp)}</strong>
        {current.location && <span> · {current.location}</span>}
        <span className="table-subtext">{segmentInfo(events[index - 1], current, topology, seenTogether)}
          {topology && " · Phiên bản đường đi v" + topology.version}</span>
      </div>
    </div>
  );
}

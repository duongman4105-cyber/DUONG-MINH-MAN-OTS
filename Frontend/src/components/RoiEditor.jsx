import { useEffect, useRef, useState } from "react";
import { AlertCircle, LoaderCircle, RefreshCw } from "lucide-react";
import { Modal } from "./SharedUI.jsx";
import { insertIndex, scaleConfigPoints } from "../lib/roi.js";

// Display pixels around a point that grab it for dragging.
const HANDLE_RADIUS = 12;
// Clicks this close outside the picture still land on its edge, so corners are easy to hit.
const EDGE_SLACK = 10;
// Display pixels from an edge that snap onto it: the corner pixel of the picture gives exactly (0,0) or (width,height).
const EDGE_SNAP = 3;

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

// A still frame with the region drawn over it. Points are in the frame's own pixels.
// A click adds a point on the nearest side and can be dragged at once; dragging a point moves it;
// right-click (or a click in removing mode) removes the point under the cursor.
export function RoiCanvas({ src, alt = "Khung hình đầu", points, onChange, onDims, disabled = false, removing = false }) {
  const imgRef = useRef(null);
  const drag = useRef(null);
  const [dims, setDims] = useState(null);

  // Where the picture sits inside the <img> box (object-fit: contain leaves bars on short screens).
  function pictureRect() {
    const img = imgRef.current;
    if (!img || !dims) return null;
    const box = img.getBoundingClientRect();
    const scale = Math.min(box.width / dims.width, box.height / dims.height);
    const width = dims.width * scale;
    const height = dims.height * scale;
    return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height, scale };
  }

  function toFramePoint(event, rect, slack) {
    const dx = event.clientX - rect.left;
    const dy = event.clientY - rect.top;
    if (dx < -slack || dy < -slack || dx > rect.width + slack || dy > rect.height + slack) return null;
    const snap = (value, size, natural) => {
      if (value <= EDGE_SNAP) return 0;
      if (value >= size - EDGE_SNAP) return natural;
      return Math.round(clamp(value / rect.scale, 0, natural));
    };
    return [snap(dx, rect.width, dims.width), snap(dy, rect.height, dims.height)];
  }

  function nearestPoint(event, rect) {
    let best = -1;
    let bestDistance = HANDLE_RADIUS;
    points.forEach(([x, y], index) => {
      const distance = Math.hypot(rect.left + x * rect.scale - event.clientX, rect.top + y * rect.scale - event.clientY);
      if (distance <= bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  }

  function handlePointerDown(event) {
    if (disabled || event.button !== 0) return;
    const rect = pictureRect();
    if (!rect) return;
    event.preventDefault();
    const index = nearestPoint(event, rect);
    if (removing) {
      if (index >= 0) onChange(points.filter((_, position) => position !== index));
      return;
    }
    if (index >= 0) {
      drag.current = { index, pointerId: event.pointerId };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    const point = toFramePoint(event, rect, EDGE_SLACK);
    if (!point) return;
    const at = insertIndex(points, point);
    onChange([...points.slice(0, at), point, ...points.slice(at)]);
    drag.current = { index: at, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handlePointerMove(event) {
    const rect = pictureRect();
    if (!rect) return;
    if (drag.current && drag.current.pointerId === event.pointerId) {
      const point = toFramePoint(event, rect, Infinity);
      const { index } = drag.current;
      if (point) onChange(points.map((current, position) => (position === index ? point : current)));
      return;
    }
    if (disabled) return;
    const overPoint = nearestPoint(event, rect) >= 0;
    event.currentTarget.style.cursor = removing ? (overPoint ? "pointer" : "not-allowed") : (overPoint ? "move" : "crosshair");
  }

  function endDrag(event) {
    if (!drag.current) return;
    event.currentTarget.releasePointerCapture?.(drag.current.pointerId);
    drag.current = null;
  }

  function handleContextMenu(event) {
    event.preventDefault();
    if (disabled || !points.length) return;
    const rect = pictureRect();
    const index = rect ? nearestPoint(event, rect) : -1;
    if (index >= 0) onChange(points.filter((_, position) => position !== index));
  }

  const radius = dims ? Math.max(6, dims.width / 150) : 6;

  return (
    <div
      className={`roi-canvas ${disabled ? "disabled" : ""} ${removing ? "removing" : ""}`}
      onContextMenu={handleContextMenu}
      onLostPointerCapture={() => { drag.current = null; }}
      onPointerCancel={endDrag}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
    >
      <img
        alt={alt}
        draggable={false}
        onLoad={(event) => {
          const next = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight };
          setDims(next);
          onDims?.(next);
        }}
        ref={imgRef}
        src={src}
      />
      {dims && points.length > 0 && (
        <svg aria-hidden="true" className="roi-canvas-svg" viewBox={`0 0 ${dims.width} ${dims.height}`}>
          {points.length >= 3
            ? <polygon points={points.map((point) => point.join(",")).join(" ")} />
            : <polyline points={points.map((point) => point.join(",")).join(" ")} />}
          {points.map(([x, y], index) => <circle cx={x} cy={y} key={index} r={radius} />)}
        </svg>
      )}
    </div>
  );
}

// Dialog for drawing a camera's tracking region on the first frame of a video.
// loadFrame(registerCancel) resolves to a Blob of the frame; initialConfig is the camera's active setup.
// extraAction is shown at the start of the footer, e.g. to take the frame from another video.
export default function RoiEditor({ title, subtitle, loadFrame, initialConfig, saving = false, onSave, onCancel, extraAction = null }) {
  const [frame, setFrame] = useState({ status: "loading", url: "", error: "" });
  const [attempt, setAttempt] = useState(0);
  const [dims, setDims] = useState(null);
  const [points, setPoints] = useState([]);
  const [view, setView] = useState(initialConfig?.view || "unknown");
  const [removing, setRemoving] = useState(false);
  const loadFrameRef = useRef(loadFrame);
  loadFrameRef.current = loadFrame;
  const configRef = useRef(initialConfig);
  configRef.current = initialConfig;

  useEffect(() => {
    let active = true;
    let url = "";
    let cancel = null;
    setFrame({ status: "loading", url: "", error: "" });
    setDims(null);
    Promise.resolve()
      .then(() => loadFrameRef.current((next) => { cancel = next; }))
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setFrame({ status: "ready", url, error: "" });
      })
      .catch((error) => {
        if (active && error?.name !== "AbortError") {
          setFrame({ status: "error", url: "", error: error?.message || "Không lấy được khung hình đầu." });
        }
      });
    return () => {
      active = false;
      cancel?.();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt]);

  // Esc leaves removing mode first instead of closing the dialog.
  useEffect(() => {
    if (!removing) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setRemoving(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [removing]);

  useEffect(() => {
    if (!points.length) setRemoving(false);
  }, [points.length]);

  function handleDims(next) {
    setDims(next);
    setPoints(scaleConfigPoints(configRef.current, next));
  }

  const tooFew = points.length > 0 && points.length < 3;

  return (
    <Modal className="roi-editor-modal" onClose={onCancel} title={title} wide>
      {subtitle && <p className="roi-editor-subtitle">{subtitle}</p>}
      <div className="roi-editor-stage">
        {frame.status === "loading" && (
          <div className="roi-editor-placeholder"><LoaderCircle className="spin" size={18} /> Đang lấy khung hình đầu…</div>
        )}
        {frame.status === "error" && (
          <div className="roi-editor-placeholder error">
            <span><AlertCircle size={16} /> {frame.error}</span>
            <button className="btn btn-sm" onClick={() => setAttempt((value) => value + 1)} type="button">
              <RefreshCw size={13} /> Thử lại
            </button>
          </div>
        )}
        {frame.status === "ready" && (
          <RoiCanvas disabled={saving} onChange={setPoints} onDims={handleDims} points={points} removing={removing} src={frame.url} />
        )}
      </div>
      <div className="roi-editor-toolbar">
        <label className="roi-editor-view">
          <span className="lbl">Hướng nhìn</span>
          <select className="in" disabled={saving} onChange={(event) => setView(event.target.value)} value={view}>
            <option value="front">Đầu xe</option>
            <option value="rear">Đuôi xe</option>
            <option value="unknown">Chưa rõ</option>
          </select>
        </label>
        <span aria-live="polite" className={`roi-editor-count ${tooFew ? "warn" : ""}`}>
          {points.length ? `${points.length} điểm` : "Cả khung hình"}
          {tooFew ? " · cần ít nhất 3 điểm" : ""}
        </span>
        <div className="roi-editor-tools">
          <button
            aria-pressed={removing}
            className={`btn btn-sm ${removing ? "roi-remove-on" : ""}`}
            disabled={saving || !points.length}
            onClick={() => setRemoving((value) => !value)}
            type="button"
          >
            Xóa điểm
          </button>
          <button className="btn btn-sm" disabled={saving || !points.length} onClick={() => setPoints([])} type="button">Xóa hết</button>
        </div>
      </div>
      <p className="roi-editor-hint">
        {removing
          ? "Bấm vào điểm cần xóa · bấm lại Xóa điểm hoặc Esc để thôi."
          : "Bấm để thêm điểm, kéo để sửa, chuột phải để xóa. Không có điểm nào là cả khung hình."}
      </p>
      <div className="modal-actions">
        {extraAction && <div className="roi-editor-extra">{extraAction}</div>}
        <button className="btn" disabled={saving} onClick={onCancel} type="button">Hủy</button>
        <button
          className="btn pri"
          disabled={saving || !dims || tooFew}
          onClick={() => onSave({
            view,
            frame_width: dims.width,
            frame_height: dims.height,
            roi: points.length ? points : null,
          })}
          type="button"
        >
          {saving ? "Đang lưu…" : "Lưu vùng"}
        </button>
      </div>
    </Modal>
  );
}

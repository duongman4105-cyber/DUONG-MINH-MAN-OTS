import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, Car, LoaderCircle, RefreshCw, ShieldAlert, X, ZoomIn, ZoomOut } from "lucide-react";
import { getAuthenticatedBlobUrl, resolveApiUrl } from "../api.js";
import { labelStatus } from "../lib/labels.js";
import TrackVideoOverlay from "./TrackVideoOverlay.jsx";

export function StatusBadge({ status }) {
  return <span className={`status-badge status-${status || "pending"}`}>{labelStatus(status)}</span>;
}

export function EmptyState({ icon: Icon = Car, title, description, action = null }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={22} />
      </div>
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="error-state">
      <AlertCircle size={18} />
      <span>{message || "Không thể tải dữ liệu từ máy chủ."}</span>
      {onRetry && (
        <button className="btn btn-sm" onClick={onRetry} type="button">
          <RefreshCw size={13} /> Thử lại
        </button>
      )}
    </div>
  );
}

export function LoadingSkeleton({ rows = 3 }) {
  return (
    <div className="skeleton-list" aria-busy="true">
      {Array.from({ length: rows }).map((_, idx) => (
        <div className="skeleton-row" key={idx} />
      ))}
    </div>
  );
}

export function RoleGate({ allow, onGoHome, children }) {
  if (allow) return children;
  return (
    <section className="card" style={{ padding: 32, maxWidth: 560, display: "grid", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, color: "#b42318" }}>
        <ShieldAlert size={22} />
        <h2 style={{ margin: 0 }}>Trang này chỉ dành cho quản trị</h2>
      </div>
      <p style={{ margin: 0, color: "#5b6672" }}>
        Tài khoản Người dùng chỉ có quyền tra cứu hành trình, xem video và theo dõi báo cáo ghép sai.
      </p>
      {onGoHome && (
        <div>
          <button className="btn pri" onClick={onGoHome} type="button">
            Về Tổng quan tra cứu
          </button>
        </div>
      )}
    </section>
  );
}

export function ConfirmDialog({ open, title, body, okLabel = "Xác nhận", danger = false, onCancel, onConfirm }) {
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel?.(); }}>
      <section aria-modal="true" className="modal" role="dialog">
        <div className="modal-heading">
          <h2>{title}</h2>
          <button aria-label="Đóng" className="icon-button" onClick={onCancel} type="button">
            <X size={18} />
          </button>
        </div>
        <p style={{ margin: "0 0 18px", color: "#526074", lineHeight: 1.55 }}>{body}</p>
        <div className="modal-actions">
          <button className="btn" onClick={onCancel} type="button">Hủy</button>
          <button className={`btn ${danger ? "btn-danger" : "pri"}`} onClick={onConfirm} type="button">
            {okLabel}
          </button>
        </div>
      </section>
    </div>
  );
}

export function Toast({ toast, onUndo, onClose }) {
  if (!toast?.msg) return null;
  return (
    <div className={`toast ${toast.error ? "toast-error" : ""}`} role="status">
      <span>{toast.msg}</span>
      {toast.undo && (
        <button className="toast-undo" onClick={() => { toast.undo(); onUndo?.(); }} type="button">
          Hoàn tác
        </button>
      )}
      <button aria-label="Đóng thông báo" className="toast-close" onClick={onClose} type="button">
        <X size={14} />
      </button>
    </div>
  );
}

export function Modal({ title, onClose, wide = false, className = "", children }) {
  const dialog = useRef(null);
  // Element that had focus when the dialog opened; focus goes back to it on close.
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const box = dialog.current;
    if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
    return () => {
      if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === "function") {
        opener.focus({ preventScroll: true });
      }
    };
  }, [opener]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <section aria-modal="true" className={["modal", wide && "modal-wide", className].filter(Boolean).join(" ")}
        ref={dialog} role="dialog" tabIndex={-1} aria-label={typeof title === "string" ? title : undefined}>
        <div className="modal-heading">
          <h2>{title}</h2>
          <button aria-label="Đóng" className="icon-button" onClick={onClose} type="button">
            <X size={18} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

function ZoomPhoto({ src, alt, download }) {
  const [scale, setScale] = useState(1);
  const viewport = useRef(null);
  const drag = useRef(null);

  useLayoutEffect(() => {
    const box = viewport.current;
    box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
  }, [scale]);

  function startPan(e) {
    if (scale === 1 || e.pointerType !== "mouse" || e.button !== 0) return;
    const box = e.currentTarget;
    box.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX + box.scrollLeft, y: e.clientY + box.scrollTop };
  }

  return (
    <div className="zoom-photo" role="group" aria-label={alt}>
      <div className="photo-viewport" ref={viewport} tabIndex={scale > 1 ? 0 : -1}
        onPointerDown={startPan} onLostPointerCapture={() => { drag.current = null; }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          e.currentTarget.scrollLeft = drag.current.x - e.clientX;
          e.currentTarget.scrollTop = drag.current.y - e.clientY;
        }}>
        <img alt={alt} src={src} draggable={false} style={{ width: scale * 100 + "%", height: scale * 100 + "%" }} />
      </div>
      <div className="feature-toolbar">
        <button type="button" className="btn btn-sm" disabled={scale === 4} onClick={() => setScale(scale + 0.5)}>
          <ZoomIn size={16} /> Phóng to
        </button>
        <button type="button" className="btn btn-sm" aria-label="Thu nhỏ" title="Thu nhỏ"
          disabled={scale === 1} onClick={() => setScale(scale - 0.5)}><ZoomOut size={16} /></button>
        <button type="button" className="btn btn-sm" title="Vừa khung" aria-label="Vừa khung"
          disabled={scale === 1} onClick={() => setScale(1)}>{scale * 100}%</button>
        {download && <a className="btn btn-sm" href={src} download={download}>Tải ảnh</a>}
      </div>
    </div>
  );
}

// Loads a crop through the authenticated API and returns a temporary blob URL.
export function useAuthImageUrl(path) {
  const [state, setState] = useState({ src: "", failed: !path });

  useEffect(() => {
    if (!path) {
      setState({ src: "", failed: true });
      return undefined;
    }
    const cleanName = String(path).replace(/^\/+/, "").replace(/^api\/v1\/crops\//, "");
    const apiPath = `/api/v1/crops/${cleanName.split("/").map(encodeURIComponent).join("/")}`;
    let active = true;
    let blobUrl = "";
    setState({ src: "", failed: false });
    getAuthenticatedBlobUrl(apiPath)
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        blobUrl = url;
        setState({ src: url, failed: false });
      })
      .catch(() => {
        if (active) setState({ src: "", failed: true });
      });
    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [path]);

  return state;
}

export function AuthImage({ path, alt = "Ảnh phương tiện", className = "event-thumb", download, zoomable = false }) {
  const { src, failed } = useAuthImageUrl(path);

  if (failed || !src) {
    return (
      <span className={`${className} event-thumb-placeholder`} aria-label={alt}>
        {zoomable ? (failed ? "Không thể tải ảnh." : "Đang tải ảnh…") : <Car size={16} />}
      </span>
    );
  }
  if (zoomable) return <ZoomPhoto key={src} src={src} alt={alt} download={download} />;
  return <img alt={alt} className={className} src={src} />;
}

// track (optional): { batchId, cameraId, trackletId, label } draws that vehicle's box over the video.
export function VideoModal({ videoId, startAt = 0, sourceUrl, error, isAdmin, track = null, onRetry, onClose }) {
  const videoRef = useRef(null);
  if (!videoId && !sourceUrl && !error) return null;
  const fullSrc = resolveApiUrl(sourceUrl);
  return (
    <Modal onClose={onClose} title={`Video ${videoId || ""}`} wide>
      <div className="video-modal-bar">
        {error ? (
          <div className="inline-error" style={{ flex: 1 }}>
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        ) : (
          <span style={{ color: "#5b6672", fontSize: 13 }}>
            {startAt > 0 ? `Tua tới giây ${Math.floor(startAt)} trước khi xe xuất hiện` : "Phát từ đầu video"}
          </span>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-sm" onClick={() => onRetry?.(videoId, startAt)} type="button">
            <RefreshCw size={13} /> Làm mới link phát
          </button>
          {isAdmin && sourceUrl && (
            <a className="btn btn-sm" download={`${videoId || "video"}.mp4`} href={fullSrc}>
              Tải video
            </a>
          )}
        </div>
      </div>
      {sourceUrl ? (
        <div className="video-modal-stage">
          <video
            autoPlay
            className="video-player"
            controls
            key={fullSrc}
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration) && startAt > 0) {
                e.currentTarget.currentTime = Math.min(startAt, e.currentTarget.duration);
              }
            }}
            playsInline
            ref={videoRef}
            src={fullSrc}
          >
            Trình duyệt không hỗ trợ phát video.
          </video>
          {track && <TrackVideoOverlay src={fullSrc} track={track} videoRef={videoRef} />}
        </div>
      ) : (
        <div style={{ display: "flex", minHeight: 200, alignItems: "center", justifyContent: "center" }}>
          {!error && <LoaderCircle className="spin" size={24} />}
        </div>
      )}
    </Modal>
  );
}

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { AuthImage, Modal, useAuthImageUrl } from "./SharedUI.jsx";
import { formatDateTimeSeconds, formatTimeOnly } from "../lib/format.js";
import { labelColor, labelVehicleType } from "../lib/labels.js";

function vehicleTitle(ev) {
  const kind = `${labelVehicleType(ev.vehicle_type)} ${labelColor(ev.color).toLowerCase()}`;
  return `${ev.plate_text || "Chưa đọc biển"} · ${kind}`;
}

function photoCaption(ev) {
  const camera = ev.cam_name || ev.cam_id || "—";
  if (!ev.timestamp) return `${camera} · —`;
  const day = formatDateTimeSeconds(ev.timestamp).split(" ")[0];
  return `${camera} · ${formatTimeOnly(ev.timestamp)} · ${day}`;
}

export default function PhotoViewer({ events, current, onSelect, onClose, onJourney, isAdmin = false }) {
  const photos = (events || []).filter((ev) => ev.image_path);
  const index = photos.findIndex((ev) => ev.event_id === current?.event_id);
  const previous = photos[index - 1];
  const next = photos[index + 1];
  const { src, failed } = useAuthImageUrl(index >= 0 ? current.image_path : "");
  const [size, setSize] = useState(null);
  const strip = useRef(null);

  useEffect(() => {
    const move = (e) => {
      if (e.key === "ArrowLeft" && previous) onSelect(previous);
      if (e.key === "ArrowRight" && next) onSelect(next);
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, [previous, next, onSelect]);

  useEffect(() => {
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index]);

  if (index < 0) return null;
  const file = current.image_path.split("/").pop();
  const alt = "Ảnh xe tại " + (current.cam_name || current.cam_id || "camera");
  // Natural size of the loaded crop; the image is never drawn larger than twice this.
  const natural = size && size.src === src ? size : null;

  return (
    <Modal onClose={onClose} title={vehicleTitle(current)} wide className="photo-box">
      <div className="photo-body">
        <div className="photo-stage">
          {src ? (
            <img alt={alt} className={natural ? "photo-main is-sized" : "photo-main"} src={src} draggable={false}
              style={natural ? { "--photo-nw": natural.w, "--photo-nh": natural.h } : undefined}
              onLoad={(e) => setSize({ src, w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })} />
          ) : (
            <span className="photo-main photo-main-empty">{failed ? "Không thể tải ảnh." : "Đang tải ảnh…"}</span>
          )}
        </div>
        <p className="photo-caption">{photoCaption(current)}</p>
        {photos.length > 1 && (
          <div className="photo-strip" ref={strip} role="group" aria-label="Các ảnh của xe">
            {photos.map((ev, i) => {
              const active = i === index;
              return (
                <button key={ev.event_id} type="button"
                  className={active ? "photo-thumb is-active" : "photo-thumb"}
                  aria-current={active ? "true" : undefined}
                  aria-label={`Ảnh ${i + 1}: ${photoCaption(ev)}`} title={photoCaption(ev)}
                  onClick={() => onSelect(ev)}>
                  <AuthImage className="photo-thumb-img" path={ev.image_path} alt="" />
                  <span className="photo-thumb-label">{ev.cam_id || ev.cam_name || "—"}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="photo-actions">
          <span className="photo-count">{index + 1} / {photos.length}</span>
          <div className="photo-actions-end">
            {isAdmin && (src ? (
              <a className="btn btn-sm photo-download" href={src} download={file}>
                <Download size={15} /> Tải ảnh
              </a>
            ) : (
              <button className="btn btn-sm photo-download" type="button" disabled>
                <Download size={15} /> Tải ảnh
              </button>
            ))}
            {onJourney && (
              <button className="btn pri btn-sm" type="button" onClick={() => { onClose(); onJourney(current); }}>
                Xem hành trình
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

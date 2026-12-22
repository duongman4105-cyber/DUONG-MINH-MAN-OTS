import { useEffect } from "react";
import { AuthImage, Modal } from "./SharedUI.jsx";
import { formatDateTimeSeconds } from "../lib/format.js";
import { labelColor, labelVehicleType } from "../lib/labels.js";

export default function PhotoViewer({ events, current, onSelect, onClose, onJourney }) {
  const photos = events.filter((ev) => ev.image_path);
  const index = photos.findIndex((ev) => ev.event_id === current?.event_id);
  const previous = photos[index - 1];
  const next = photos[index + 1];

  useEffect(() => {
    const move = (e) => {
      if (e.key === "ArrowLeft" && previous) onSelect(previous);
      if (e.key === "ArrowRight" && next) onSelect(next);
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, [previous, next, onSelect]);

  if (index < 0) return null;
  const file = current.image_path.split("/").pop();
  return (
    <Modal onClose={onClose} title={"Ảnh phương tiện · " + current.cam_id} wide>
      <div className="field-stack photo-viewer">
        <AuthImage key={current.event_id} path={current.image_path} className="event-lightbox-image"
          alt={"Ảnh phương tiện tại " + current.cam_id} download={file} />
        <div>
          <strong>{current.plate_text || "Chưa đọc biển"} · {labelVehicleType(current.vehicle_type)} · {labelColor(current.color)}</strong>
          <span className="table-subtext">{formatDateTimeSeconds(current.timestamp)} · {current.location || current.cam_name || current.cam_id}</span>
        </div>
        <div className="feature-toolbar">
          <button className="btn btn-sm" disabled={!previous} onClick={() => onSelect(previous)}>← Ảnh trước</button>
          <span>{index + 1} / {photos.length}</span>
          <button className="btn btn-sm" disabled={!next} onClick={() => onSelect(next)}>Ảnh sau →</button>
          {onJourney && <button className="btn pri btn-sm" onClick={() => { onClose(); onJourney(current); }}>Xem hành trình</button>}
        </div>
      </div>
    </Modal>
  );
}

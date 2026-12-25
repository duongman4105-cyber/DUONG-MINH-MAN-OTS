import { useEffect, useMemo, useRef, useState } from "react";
import { getBatchVideoOverlaysCached } from "../api.js";
import {
  SELECTED_BOX_COLOR, buildBoxIndex, drawTrackBox, prepareOverlayCanvas, resolveTrackBox, videoFrameAt,
  watchPresentedFrames,
} from "../lib/trackOverlay.js";

// Draws one vehicle's box over a <video> of its camera, frame by frame, from the batch's overlay data.
// track: { batchId, cameraId, trackletId, label }. Renders the canvas and a short note when there is no box.
export default function TrackVideoOverlay({ videoRef, track, src }) {
  const canvasRef = useRef(null);
  const [overlay, setOverlay] = useState(null);

  useEffect(() => {
    let active = true;
    setOverlay(null);
    getBatchVideoOverlaysCached(track.batchId)
      .then((res) => { if (active) setOverlay(res); })
      .catch(() => { if (active) setOverlay({ jobs: [] }); });
    return () => { active = false; };
  }, [track.batchId]);

  const overlayJob = overlay?.jobs?.find((job) => job.camera_id === track.cameraId) || null;
  const boxIndex = useMemo(() => {
    const tracklets = Array.isArray(overlayJob?.tracklets) ? overlayJob.tracklets : [];
    const tracklet = tracklets.find((item) => item.vehicle_id === track.trackletId);
    return tracklet ? buildBoxIndex(tracklet) : null;
  }, [overlayJob, track.trackletId]);
  const fps = Number(overlayJob?.video?.fps) || 0;
  const hasBoxes = Boolean(boxIndex?.boxes.length && fps);

  const draw = () => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;
    const prepared = prepareOverlayCanvas(
      canvas,
      video.videoWidth || overlayJob?.video?.width,
      video.videoHeight || overlayJob?.video?.height,
    );
    if (!prepared?.frame || !hasBoxes) return;
    const item = resolveTrackBox(boxIndex, videoFrameAt(video, fps));
    if (!item) return;
    drawTrackBox(prepared.context, prepared.rect, prepared.frame, item.box, {
      color: SELECTED_BOX_COLOR,
      selected: true,
      label: track.label || "",
    });
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return undefined;
    const redraw = () => drawRef.current();
    const stopFrames = watchPresentedFrames(video, redraw);
    const events = ["loadedmetadata", "seeked", "timeupdate", "pause", "play"];
    events.forEach((name) => video.addEventListener(name, redraw));
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(redraw);
    observer?.observe(canvas);
    redraw();
    return () => {
      stopFrames();
      events.forEach((name) => video.removeEventListener(name, redraw));
      observer?.disconnect();
    };
  }, [videoRef, src]);

  useEffect(() => { drawRef.current(); }, [hasBoxes, boxIndex]);

  const note = !overlay ? "" : !overlayJob?.has_boxes ? "Đợt này không có khung xe" : !hasBoxes ? "Không có khung cho xe này" : "";
  return (
    <>
      <canvas aria-hidden="true" className="journey-video-canvas" ref={canvasRef} />
      {note && <span className="track-video-note">{note}</span>}
    </>
  );
}

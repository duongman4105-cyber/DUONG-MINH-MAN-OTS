// Shared helpers for drawing vehicle boxes over a <video>: used by the video page and the journey page.

export const BOX_COLORS = ["#ec4899", "#22d3ee", "#4ade80", "#fb923c", "#a78bfa", "#f43f5e", "#2dd4bf"];
export const SELECTED_BOX_COLOR = "#facc15";

export function localTrackKey(track) {
  if (!track) return "";
  return track?.global_id || `tracklet:${track?.tracklet_id ?? "unknown"}`;
}

export function trackColor(track) {
  if (!track) return BOX_COLORS[0];
  const key = localTrackKey(track);
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0;
  }
  return BOX_COLORS[Math.abs(hash) % BOX_COLORS.length];
}

export function parseKeyframeBox(value, fallbackFrame) {
  if (!Array.isArray(value) || value.length < 4) return null;
  const carriesFrame = value.length >= 5 && Number.isFinite(Number(value[0]));
  const frame = carriesFrame ? Number(value[0]) : Number(fallbackFrame);
  const box = (carriesFrame ? value.slice(1, 5) : value.slice(0, 4)).map(Number);
  if (!Number.isFinite(frame) || !box.every(Number.isFinite)) return null;
  return { frame: Math.round(frame), box };
}

// Per-frame boxes when the batch has them ([frame, x1, y1, x2, y2]); otherwise the keyframe boxes.
export function buildBoxIndex(track) {
  const frameBoxes = Array.isArray(track?.boxes) && track.boxes.length
    ? track.boxes
      .filter((box) => Array.isArray(box) && box.length >= 5)
      .map((box) => ({
        frame: Math.round(Number(box[0])),
        box: box.slice(1, 5).map(Number),
      }))
      .filter((item) => Number.isFinite(item.frame) && item.box.every(Number.isFinite))
    : [track?.first_box, track?.last_box, track?.best_box]
      .map((box) => parseKeyframeBox(box, track?.best_frame))
      .filter(Boolean);
  const boxes = frameBoxes.sort((left, right) => left.frame - right.frame);
  return {
    track,
    boxes,
    byFrame: new Map(boxes.map((item) => [item.frame, item])),
  };
}

export function resolveTrackBox(index, frame) {
  if (!index?.track || !Array.isArray(index.boxes) || !index.boxes.length) return null;
  const exact = index.byFrame?.get(frame);
  if (exact) return { track: index.track, box: exact.box };

  let low = 0;
  let high = index.boxes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (index.boxes[middle].frame < frame) low = middle + 1;
    else high = middle;
  }

  const previous = index.boxes[low - 1];
  const next = index.boxes[low];
  if (previous && next && previous.frame < frame && frame < next.frame
    && next.frame - previous.frame <= 5) {
    const ratio = (frame - previous.frame) / (next.frame - previous.frame);
    return {
      track: index.track,
      box: previous.box.map((value, coordinate) =>
        value + (next.box[coordinate] - value) * ratio),
    };
  }

  const nearest = [previous, next]
    .filter(Boolean)
    .sort((left, right) => Math.abs(left.frame - frame) - Math.abs(right.frame - frame))[0];
  return nearest && Math.abs(nearest.frame - frame) <= 2
    ? { track: index.track, box: nearest.box }
    : null;
}

// Sizes the canvas to its CSS box and returns where the video picture sits inside it (object-fit: contain).
export function prepareOverlayCanvas(canvas, naturalW, naturalH) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const canvasWidth = Math.max(1, Math.round(rect.width * dpr));
  const canvasHeight = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, rect.width, rect.height);
  if (!naturalW || !naturalH) return { context, rect, frame: null };
  const containScale = Math.min(rect.width / naturalW, rect.height / naturalH);
  const renderW = naturalW * containScale;
  const renderH = naturalH * containScale;
  return {
    context,
    rect,
    frame: {
      x: (rect.width - renderW) / 2,
      y: (rect.height - renderH) / 2,
      width: renderW,
      height: renderH,
      sx: renderW / naturalW,
      sy: renderH / naturalH,
    },
  };
}

// Draws one box (video pixel coordinates) with its label; returns the on-screen rectangle or null.
export function drawTrackBox(context, rect, frame, box, { color, selected, label }) {
  const [x1, y1, x2, y2] = box;
  const x = frame.x + x1 * frame.sx;
  const y = frame.y + y1 * frame.sy;
  const boxWidth = (x2 - x1) * frame.sx;
  const boxHeight = (y2 - y1) * frame.sy;
  if (boxWidth <= 0 || boxHeight <= 0) return null;

  if (selected) {
    context.fillStyle = "rgba(250, 204, 21, 0.10)";
    context.fillRect(x, y, boxWidth, boxHeight);
    context.save();
    context.strokeStyle = color;
    context.lineWidth = 3.5;
    context.shadowColor = "rgba(0,0,0,0.65)";
    context.shadowBlur = 4;
    context.strokeRect(x, y, boxWidth, boxHeight);
    context.restore();

    const corner = Math.min(12, boxWidth * 0.22, boxHeight * 0.22);
    context.beginPath();
    context.moveTo(x, y + corner);
    context.lineTo(x, y);
    context.lineTo(x + corner, y);
    context.moveTo(x + boxWidth - corner, y);
    context.lineTo(x + boxWidth, y);
    context.lineTo(x + boxWidth, y + corner);
    context.moveTo(x, y + boxHeight - corner);
    context.lineTo(x, y + boxHeight);
    context.lineTo(x + corner, y + boxHeight);
    context.moveTo(x + boxWidth - corner, y + boxHeight);
    context.lineTo(x + boxWidth, y + boxHeight);
    context.lineTo(x + boxWidth, y + boxHeight - corner);
    context.strokeStyle = color;
    context.lineWidth = 3.5;
    context.stroke();
  } else {
    context.strokeStyle = color;
    context.lineWidth = 1.8;
    context.strokeRect(x, y, boxWidth, boxHeight);
  }

  if (label) {
    context.font = `700 ${selected ? 11 : 10}px "Be Vietnam Pro", sans-serif`;
    const labelHeight = selected ? 17 : 15;
    const labelWidth = Math.min(rect.width - 8, context.measureText(label).width + 10);
    const labelX = Math.max(frame.x + 2, Math.min(x, frame.x + frame.width - labelWidth - 2));
    const labelY = y < frame.y + labelHeight + 4
      ? Math.min(y + 3, frame.y + frame.height - labelHeight - 2)
      : y - labelHeight - 2;
    context.fillStyle = color;
    context.fillRect(labelX, labelY, labelWidth, labelHeight);
    context.fillStyle = "#101725";
    context.fillText(label, labelX + 5, labelY + labelHeight - 4, labelWidth - 8);
  }
  return { x, y, width: boxWidth, height: boxHeight };
}

// Draws every box of the current video frame; returns the on-screen rectangles for hit testing.
export function drawFrameOverlay(canvas, video, {
  boxIndexes, fps, width, height, selectedKey, showAll, label, visible = true,
}) {
  const prepared = prepareOverlayCanvas(canvas, video.videoWidth || width, video.videoHeight || height);
  const hitboxes = [];
  if (!prepared?.frame || !visible || !boxIndexes.length) return hitboxes;
  const { context, rect, frame } = prepared;
  const currentFrame = Math.round(video.currentTime * fps);
  boxIndexes
    .map((index) => resolveTrackBox(index, currentFrame))
    .filter((item) => item?.track && Array.isArray(item.box) && item.box.length >= 4)
    .map((item) => ({ ...item, selected: Boolean(selectedKey && localTrackKey(item.track) === selectedKey) }))
    .sort((left, right) => Number(left.selected) - Number(right.selected))
    .forEach(({ track, box, selected }) => {
      if (!selected && !showAll) return;
      const drawn = drawTrackBox(context, rect, frame, box, {
        color: selected ? SELECTED_BOX_COLOR : trackColor(track),
        selected,
        label: label(track),
      });
      if (drawn) hitboxes.push({ track, ...drawn });
    });
  return hitboxes;
}

// Clicks count a little outside each box (6 px a side, at least 24×24 px) so small, far vehicles are easy to pick.
// Where boxes overlap, the smallest one wins.
const HIT_PADDING = 6;
const HIT_MIN_SIZE = 24;

export function hitTestBoxes(hitboxes, x, y) {
  return hitboxes
    .filter((item) => {
      const padX = Math.max(HIT_PADDING, (HIT_MIN_SIZE - item.width) / 2);
      const padY = Math.max(HIT_PADDING, (HIT_MIN_SIZE - item.height) / 2);
      return x >= item.x - padX && x <= item.x + item.width + padX
        && y >= item.y - padY && y <= item.y + item.height + padY;
    })
    .sort((left, right) => left.width * left.height - right.width * right.height)[0] || null;
}

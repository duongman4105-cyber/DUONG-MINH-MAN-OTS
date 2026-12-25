// Shared helpers for drawing vehicle boxes over a <video>: used by the video page and the journey page.

// Colours of the engine's result video (g310/vis.py), without its yellow: yellow marks the selected vehicle.
export const BOX_COLORS = [
  "#e6194b", "#3cb44b", "#0082c8", "#f58230", "#911eb4", "#46f0f0", "#f032e6",
  "#d2f53c", "#fabed4", "#008080", "#dcbeff", "#aa6e28", "#800000",
];
export const SELECTED_BOX_COLOR = "#facc15";
const DARK_TAG_COLORS = new Set(["#e6194b", "#0082c8", "#911eb4", "#008080", "#aa6e28", "#800000"]);

// Frame shown by the video: the presented frame from requestVideoFrameCallback when it is current,
// otherwise the frame that contains currentTime.
const presentedMediaTime = new WeakMap();

export function watchPresentedFrames(video, onFrame) {
  if (!video || typeof video.requestVideoFrameCallback !== "function") return () => {};
  let stopped = false;
  let callbackId = 0;
  const onVideoFrame = (_now, meta) => {
    if (stopped) return;
    presentedMediaTime.set(video, meta.mediaTime);
    onFrame();
    callbackId = video.requestVideoFrameCallback(onVideoFrame);
  };
  callbackId = video.requestVideoFrameCallback(onVideoFrame);
  return () => {
    stopped = true;
    video.cancelVideoFrameCallback?.(callbackId);
  };
}

export function videoFrameAt(video, fps) {
  const seconds = video?.currentTime || 0;
  const mediaTime = presentedMediaTime.get(video);
  if (mediaTime != null && Math.abs(seconds - mediaTime) < 1.5 / fps) {
    return Math.max(0, Math.round(mediaTime * fps));
  }
  return Math.max(0, Math.floor(seconds * fps + 1e-6));
}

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

function screenRect(frame, box) {
  const [x1, y1, x2, y2] = box;
  const width = (x2 - x1) * frame.sx;
  const height = (y2 - y1) * frame.sy;
  if (width <= 0 || height <= 0) return null;
  return { x: frame.x + x1 * frame.sx, y: frame.y + y1 * frame.sy, width, height };
}

// Draws one box (video pixel coordinates) like the engine's result video: a 2 px box in the vehicle's colour
// with a filled tag above it, and a small square of the vehicle's colour. The selected vehicle gets a thick
// yellow box. Returns the on-screen rectangle or null.
export function drawTrackBox(context, rect, frame, box, { color, selected, label, swatch }) {
  const drawn = screenRect(frame, box);
  if (!drawn) return null;
  const { x, y, width: boxWidth, height: boxHeight } = drawn;

  if (selected) {
    context.lineWidth = 5;
    context.strokeStyle = "rgba(15, 23, 42, 0.7)";
    context.strokeRect(x, y, boxWidth, boxHeight);
    context.lineWidth = 3;
    context.strokeStyle = SELECTED_BOX_COLOR;
    context.strokeRect(x, y, boxWidth, boxHeight);
  } else {
    context.lineWidth = 2;
    context.strokeStyle = color;
    context.strokeRect(x, y, boxWidth, boxHeight);
  }

  if (label) {
    const tagColor = selected ? SELECTED_BOX_COLOR : color;
    context.font = '600 11px "Be Vietnam Pro", sans-serif';
    const tagHeight = 16;
    const swatchSpace = swatch ? 13 : 0;
    const tagWidth = Math.min(rect.width - 4, context.measureText(label).width + 8 + swatchSpace);
    const tagX = Math.max(frame.x, Math.min(x - 1, frame.x + frame.width - tagWidth));
    const tagY = y - tagHeight >= frame.y ? y - tagHeight : Math.min(y, frame.y + frame.height - tagHeight);
    context.fillStyle = tagColor;
    context.fillRect(tagX, tagY, tagWidth, tagHeight);
    context.fillStyle = DARK_TAG_COLORS.has(tagColor) ? "#ffffff" : "#000000";
    context.fillText(label, tagX + 4, tagY + 12, tagWidth - 8 - swatchSpace);
    if (swatch) {
      const size = 9;
      const swatchX = tagX + tagWidth - size - 4;
      const swatchY = tagY + (tagHeight - size) / 2;
      context.fillStyle = swatch;
      context.fillRect(swatchX, swatchY, size, size);
      context.lineWidth = 1;
      context.strokeStyle = "rgba(0, 0, 0, 0.55)";
      context.strokeRect(swatchX, swatchY, size, size);
    }
  }
  return drawn;
}

// Every vehicle in the frame can be clicked; only the selected one is drawn when showAll is off.
export function drawFrameOverlay(canvas, video, {
  boxIndexes, fps, width, height, selectedKey, showAll, label, swatch, visible = true,
}) {
  const prepared = prepareOverlayCanvas(canvas, video.videoWidth || width, video.videoHeight || height);
  const hitboxes = [];
  if (!prepared?.frame || !visible || !boxIndexes.length) return hitboxes;
  const { context, rect, frame } = prepared;
  const currentFrame = videoFrameAt(video, fps);
  boxIndexes
    .map((index) => resolveTrackBox(index, currentFrame))
    .filter((item) => item?.track && Array.isArray(item.box) && item.box.length >= 4)
    .map((item) => ({ ...item, selected: Boolean(selectedKey && localTrackKey(item.track) === selectedKey) }))
    .sort((left, right) => Number(left.selected) - Number(right.selected))
    .forEach(({ track, box, selected }) => {
      const drawn = selected || showAll
        ? drawTrackBox(context, rect, frame, box, {
          color: trackColor(track),
          selected,
          label: label(track),
          swatch: swatch?.(track),
        })
        : screenRect(frame, box);
      if (drawn) hitboxes.push({ track, ...drawn });
    });
  return hitboxes;
}

// Clicks count a little outside each box so small, far vehicles are easy to pick: 6 px a side and at least
// 24×24 px for a mouse, 14 px a side and at least 44×44 px for a finger.
// A box that contains the point beats one that is only near it; among those, the smallest wins,
// and among near ones, the closest.
const HIT_AREA = {
  mouse: { padding: 6, minSize: 24 },
  touch: { padding: 14, minSize: 44 },
};

export function hitTestBoxes(hitboxes, x, y, { touch = false } = {}) {
  const { padding, minSize } = touch ? HIT_AREA.touch : HIT_AREA.mouse;
  let best = null;
  for (const item of hitboxes) {
    const padX = Math.max(padding, (minSize - item.width) / 2);
    const padY = Math.max(padding, (minSize - item.height) / 2);
    const dx = Math.max(item.x - x, 0, x - item.x - item.width);
    const dy = Math.max(item.y - y, 0, y - item.y - item.height);
    if (dx > padX || dy > padY) continue;
    const distance = Math.hypot(dx, dy);
    const area = item.width * item.height;
    if (!best || distance < best.distance || (distance === best.distance && area < best.area)) {
      best = { item, distance, area };
    }
  }
  return best?.item || null;
}

// True when a click or pointer event came from a finger (or the device only has a coarse pointer).
export function isTouchEvent(event) {
  const pointerType = event?.nativeEvent?.pointerType ?? event?.pointerType;
  if (pointerType) return pointerType === "touch";
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches);
}

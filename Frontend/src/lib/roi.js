// Tracking-region helpers shared by the region editor and the camera page.

// Saved points are in the pixels of the frame they were drawn on; rescale them to another frame size.
export function scaleConfigPoints(config, dimensions) {
  if (!config || !Array.isArray(config.roi) || !config.roi.length) return [];
  const sourceWidth = Number(config.frame_width);
  const sourceHeight = Number(config.frame_height);
  if (!dimensions || !(sourceWidth > 0) || !(sourceHeight > 0)) {
    return config.roi.map(([x, y]) => [Math.round(Number(x) || 0), Math.round(Number(y) || 0)]);
  }
  return config.roi.map(([x, y]) => [
    Math.round(Math.max(0, Math.min(dimensions.width, (Number(x) / sourceWidth) * dimensions.width))),
    Math.round(Math.max(0, Math.min(dimensions.height, (Number(y) / sourceHeight) * dimensions.height))),
  ]);
}

export function pointsMatch(left, right) {
  return left.length === right.length
    && left.every((point, index) => Math.abs(point[0] - right[index][0]) <= 1 && Math.abs(point[1] - right[index][1]) <= 1);
}

export function roiPointCount(config) {
  return Array.isArray(config?.roi) && config.roi.length >= 3 ? config.roi.length : 0;
}

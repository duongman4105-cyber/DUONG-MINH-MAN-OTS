// Typing help for the HH:MM:SS start-time box of a video.

// While typing: digits only get colons put in for them ("130935" → "13:09:35"); typed colons are kept
// ("13:9:5" stays as it is until the box loses focus). No colon is added at the end, so backspace works.
export function formatTimeTyping(value) {
  const text = String(value || "").replace(/[^0-9:]/g, "").replace(/:+/g, ":");
  const parts = text.split(":");
  if (parts.length === 1 || parts.some((part) => part.length > 2)) {
    const digits = text.replace(/\D/g, "").slice(0, 6);
    return digits.match(/.{1,2}/g)?.join(":") || "";
  }
  return parts.slice(0, 3).join(":");
}

// When the box loses focus: fill in missing zeros ("13:9:5" → "13:09:05", "1309" → "13:09:00", "7" → "07:00:00").
// Text that is not a time of day is returned unchanged, so the box keeps showing what was typed.
export function normalizeTime(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  let parts;
  if (/^\d+$/.test(text)) {
    if (text.length > 6 || text.length === 3 || text.length === 5) return text;
    parts = text.match(/.{1,2}/g);
  } else if (/^\d{1,2}(:\d{1,2}){0,2}:?$/.test(text)) {
    parts = text.split(":").filter(Boolean);
  } else {
    return text;
  }
  const [hours, minutes = 0, seconds = 0] = parts.map(Number);
  if (hours > 23 || minutes > 59 || seconds > 59) return text;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

// Arrow keys: move a valid time by `delta` seconds, wrapping round midnight. Anything else is left alone.
export function stepTime(value, delta) {
  const time = normalizeTime(value);
  const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(time);
  if (!match) return value;
  const total = (((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + delta) % 86400) + 86400) % 86400;
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

// Date and time in names like CAM1_20261126_130935.mp4, as the desktop app reads them. Null when absent or impossible.
export function startFromFileName(name) {
  const stem = String(name || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
  const match = /[_-](\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/.exec(stem);
  if (!match) return null;
  const [, year, month, day, hours, minutes, seconds] = match;
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const dateOk = parsed.getUTCFullYear() === Number(year) && parsed.getUTCMonth() === Number(month) - 1 && parsed.getUTCDate() === Number(day);
  if (!dateOk || Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  return { date: `${year}-${month}-${day}`, time: `${hours}:${minutes}:${seconds}` };
}

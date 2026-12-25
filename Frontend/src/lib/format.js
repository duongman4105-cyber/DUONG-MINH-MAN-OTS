export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  const datePart = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
  const timePart = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return `${datePart} ${timePart}`;
}

export function formatDateOnly(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value || "—";
}

export function parseDateInputVn(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value || "").trim());
  if (!match) return "";
  const [, dayText, monthText, yearText] = match;
  const day = Number(dayText);
  const month = Number(monthText);
  const year = Number(yearText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
  return `${yearText}-${monthText}-${dayText}`;
}

export function formatDateTimeSeconds(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  const datePart = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
  const timePart = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
  return `${datePart} ${timePart}`;
}

export function formatTimeOnly(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

export function formatCount(value) {
  return new Intl.NumberFormat("vi-VN").format(Number(value) || 0);
}

export function cameraGapSeconds(previous, current) {
  if (!previous || !current) return null;
  const gap = (Date.parse(current.timestamp) - Date.parse(previous.t_end || previous.timestamp)) / 1000;
  return Number.isFinite(gap) ? gap : null;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} giờ ${m} phút`;
  if (m) return `${m} phút ${s} giây`;
  return `${s} giây`;
}

export function formatTodayBanner() {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  })
    .format(new Date())
    .toLocaleUpperCase("vi-VN");
}

export function vietnamShiftTitle(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Ho_Chi_Minh",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now),
  );
  if (hour >= 5 && hour < 12) return "Ca sáng";
  if (hour >= 12 && hour < 18) return "Ca chiều";
  return "Ca tối";
}

export function getVietnamDateAndTime(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
  };
}

export function getVietnamDatetimeLocal(now = new Date()) {
  const { date, time } = getVietnamDateAndTime(now);
  return `${date}T${time}`;
}

export function isValidHmsTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(String(value || "").trim());
}

export function combineDateAndTimeToIsoVn(dateStr, timeStr) {
  const date = String(dateStr || "").trim();
  const time = String(timeStr || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isValidHmsTime(time)) return "";
  const [year, month, day] = date.split("-").map(Number);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    parsedDate.getUTCFullYear() !== year
    || parsedDate.getUTCMonth() !== month - 1
    || parsedDate.getUTCDate() !== day
  ) return "";
  return `${date}T${time}+07:00`;
}

export function toIsoVnOffset(datetimeLocalValue) {
  if (!datetimeLocalValue) return "";
  const clean = String(datetimeLocalValue).trim();
  if (clean.includes("+") || clean.endsWith("Z")) return clean;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(clean);
  if (match) return `${match[1]}:${match[2] || "00"}+07:00`;
  return `${clean}+07:00`;
}

export function getRangeBounds(rangeKey) {
  const now = new Date();
  if (rangeKey === "all") return { start_time: "", end_time: "" };
  const start = new Date(now);
  if (rangeKey === "today") {
    start.setTime(Date.parse(getVietnamDateAndTime(now).date + "T00:00:00+07:00"));
  } else if (rangeKey === "7d") {
    start.setDate(now.getDate() - 7);
  } else if (rangeKey === "30d") {
    start.setDate(now.getDate() - 30);
  } else {
    return { start_time: "", end_time: "" };
  }
  return {
    start_time: start.toISOString(),
    end_time: now.toISOString(),
  };
}

function vnParts(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.valueOf())) return null;
  return Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
}

// "26/11 13:09–13:16 · 3 camera"; admins also see the batch name.
export function formatClipLabel(batch, isAdmin = false) {
  const start = vnParts(batch?.video_start);
  const end = vnParts(batch?.video_end);
  const cameras = Number(batch?.camera_count ?? batch?.uploaded_jobs ?? 0);
  let when;
  if (start) {
    const day = `${start.day}/${start.month}`;
    const sameDay = end && end.day === start.day && end.month === start.month;
    const sameMinute = sameDay && end.hour === start.hour && end.minute === start.minute;
    const endText = !end || sameMinute ? ""
      : sameDay ? `${end.hour}:${end.minute}`
        : `${end.day}/${end.month} ${end.hour}:${end.minute}`;
    when = `${day} ${start.hour}:${start.minute}${endText ? `–${endText}` : ""}`;
  } else {
    const created = vnParts(batch?.created_at);
    when = created ? `Tạo ${created.day}/${created.month} ${created.hour}:${created.minute}` : "Chưa rõ giờ";
  }
  const parts = [when, cameras ? `${cameras} camera` : "chưa có video"];
  if (isAdmin) parts.push(batch?.name || batch?.batch_id || "");
  return parts.filter(Boolean).join(" · ");
}

// The batch a result came from, named as on the video page; a batch missing from the list shows its id to admins.
export function batchLabelById(batches, batchId, isAdmin = false) {
  const batch = (batches || []).find((item) => item.batch_id === batchId);
  if (batch) return formatClipLabel(batch, isAdmin);
  return isAdmin && batchId ? batchId : "—";
}

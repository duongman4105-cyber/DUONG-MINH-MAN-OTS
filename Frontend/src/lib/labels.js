export const ROLE_LABELS = {
  admin: "Quản trị viên",
  user: "Người dùng",
};

export const VIEW_LABELS = {
  front: "Nhìn đầu xe",
  rear: "Nhìn đuôi xe",
  unknown: "Chưa rõ hướng nhìn",
};

export const VEHICLE_TYPE_LABELS = {
  car: "Ô tô",
  motorcycle: "Xe máy",
  truck: "Xe tải",
  bus: "Xe buýt",
  other: "Phương tiện khác",
};

export const COLOR_LABELS = {
  white: "Trắng",
  black: "Đen",
  silver: "Bạc",
  gray: "Xám",
  grey: "Xám",
  red: "Đỏ",
  blue: "Xanh dương",
  green: "Xanh lá",
  yellow: "Vàng",
  orange: "Cam",
  brown: "Nâu",
  purple: "Tím",
  pink: "Hồng",
  trắng: "Trắng",
  đen: "Đen",
  bạc: "Bạc",
  xám: "Xám",
  đỏ: "Đỏ",
  "xanh dương": "Xanh dương",
  "xanh lá": "Xanh lá",
  vàng: "Vàng",
};

export const VEHICLE_COLORS = [
  "white", "black", "silver", "gray", "red", "blue", "green", "yellow", "orange", "brown", "purple", "pink",
];

export const COLOR_HEX = {
  Trắng: "#f8fafc",
  Đen: "#1f2937",
  Bạc: "#b8c0ca",
  Xám: "#9ca3af",
  Đỏ: "#d92d20",
  "Xanh dương": "#2563eb",
  "Xanh lá": "#16a34a",
  Vàng: "#eab308",
  Cam: "#ea580c",
  Nâu: "#854d0e",
  Tím: "#7c3aed",
  Hồng: "#f472b6",
};

export const STATUS_LABELS = {
  pending: "Đang chờ",
  waiting: "Chờ xử lý",
  processing: "Đang xử lý",
  matching: "Đang ghép",
  done: "Xong",
  active: "Hoạt động",
  inactive: "Tạm dừng",
  failed: "Lỗi",
  same: "Cùng xe",
  different: "Khác xe",
};

export function labelVehicleType(v) {
  if (!v) return "Phương tiện";
  return VEHICLE_TYPE_LABELS[String(v).toLowerCase()] || v;
}

export function labelColor(v) {
  if (!v) return "Chưa rõ màu";
  return COLOR_LABELS[String(v).toLowerCase()] || v;
}

export function labelView(v) {
  return VIEW_LABELS[v] || VIEW_LABELS.unknown;
}

export function labelStatus(v) {
  return STATUS_LABELS[v] || v || "—";
}

// Same wording for every role; callers may still pass a role flag.
export function labelConfidence(score) {
  if (score == null || !Number.isFinite(Number(score))) {
    return { text: "Chưa đánh giá", tone: "neutral" };
  }
  if (Number(score) >= 0.7) {
    return { text: "Chắc chắn", tone: "ok" };
  }
  return { text: "Cần xem lại", tone: "warn" };
}

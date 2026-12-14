import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowRight,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  CloudUpload,
  Database,
  Eye,
  EyeOff,
  FileVideo2,
  Filter,
  Gauge,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Menu,
  MoreHorizontal,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Upload,
  UserPlus,
  Video,
  X,
} from "lucide-react";
import Logo from "./components/Logo.jsx";
import TrajectoryViewer from "./TrajectoryViewer.jsx";
import {
  API_BASE,
  activateCameraConfig,
  apiFetch,
  createCameraConfig,
  getWorkerStatus,
  getVideoFirstFrame,
  listCameraConfigs,
  listTopologies,
  request,
  runBatchMatch as runBatchMatchRequest,
  saveTopology,
  sealBatch as sealBatchRequest,
  triggerKaggle as triggerKaggleRequest,
  TOKEN_KEY,
  uploadVideo as uploadVideoRequest,
  USER_KEY,
} from "./api.js";

const navigation = [
  { id: "overview", label: "Tổng quan", icon: LayoutDashboard },
  { id: "batches", label: "Quản lý video", icon: FileVideo2 },
  { id: "events", label: "Truy vết phương tiện", icon: Search },
  { id: "cameras", label: "Camera", icon: Camera },
];
const adminNavigation = [
  { id: "camera-config", label: "Cấu hình Camera & Topology", icon: SlidersHorizontal },
  { id: "users", label: "Quản lý người dùng", icon: UserPlus },
  { id: "audit", label: "Audit Logs", icon: ClipboardList },
];

const initialFilters = { plate_text: "", cam_id: "", vehicle_type: "", color: "" };
const WORKER_COOLDOWN_KEY = "mtmct_kaggle_cooldown_until";
const WORKER_COOLDOWN_MS = 180000;
const VIDEO_TTL_MESSAGE = "Video gốc đã quá hạn lưu trữ 7 ngày hoặc không còn trên máy chủ";

function readWorkerCooldownUntil() {
  const saved = Number(localStorage.getItem(WORKER_COOLDOWN_KEY));
  if (Number.isFinite(saved) && saved > Date.now()) return saved;
  localStorage.removeItem(WORKER_COOLDOWN_KEY);
  return 0;
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat("vi-VN", {
        dateStyle: "short",
        timeStyle: "short",
      }).format(date);
}

function formatCount(value) {
  return new Intl.NumberFormat("vi-VN").format(value || 0);
}

function formatToday() {
  return new Intl.DateTimeFormat("vi-VN", {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date()).toLocaleUpperCase("vi-VN");
}

function getVietnamDatetimeLocal() {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date());
  return parts.replace(" ", "T");
}

function toVietnamIso(datetimeLocal) {
  if (!datetimeLocal) return "";
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(datetimeLocal);
  return match ? `${match[1]}:${match[2] || "00"}+07:00` : "";
}

function isBatchSealed(batch) {
  return batch?.is_sealed === true
    || batch?.is_sealed === 1
    || batch?.is_sealed === "1";
}

function statusLabel(status) {
  const labels = {
    active: "Đang hoạt động",
    done: "Hoàn tất",
    pending: "Đang chờ",
    processing: "Đang xử lý",
    failed: "Thất bại",
    matching: "Đang đối chiếu",
    waiting: "Chưa đối chiếu",
  };
  return labels[status] || status || "Không xác định";
}

function StatusBadge({ status }) {
  return <span className={`status-badge status-${status || "unknown"}`}>{statusLabel(status)}</span>;
}

function EventImage({ path, token }) {
  const [src, setSrc] = useState("");

  useEffect(() => {
    if (!path) return undefined;
    let objectUrl;
    let active = true;

    apiFetch(path, { token })
      .then((response) => {
        if (!response.ok) throw new Error("Không tải được ảnh");
        return response.blob();
      })
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob);
        if (active) setSrc(objectUrl);
      })
      .catch(() => {
        if (active) setSrc("");
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, token]);

  return src ? (
    <img className="event-thumb" src={src} alt="Ảnh phương tiện được ghi nhận" />
  ) : (
    <div className="event-thumb event-thumb-placeholder">
      <Video size={18} />
    </div>
  );
}

function Login({ message, onLogin }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      await onLogin(username.trim(), password);
    } catch (loginError) {
      setError(loginError.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <div className="login-shell">
        <header className="login-command-banner">
          <span className="login-banner-emblem"><Radio size={18} /></span>
          <div>
            <strong>TRUNG TÂM GIÁM SÁT &amp; ĐIỀU HÀNH GIAO THÔNG THÔNG MINH</strong>
            <span>HỆ THỐNG G3.10 MTMCT • GTEL OTS × UTH</span>
          </div>
        </header>
        <section className="login-card">
          <Logo variant="login" />
          <h1>HỆ THỐNG TRUY VẾT PHƯƠNG TIỆN ĐA CAMERA</h1>
          <span className="login-version">Phiên bản v2.2.0</span>
          <div className="login-security-warning">
            <ShieldCheck size={16} />
            <span>HỆ THỐNG NỘI BỘ • CHỈ DÀNH CHO TÀI KHOẢN ĐƯỢC CẤP QUYỀN</span>
          </div>
          <form className="login-form" onSubmit={submit}>
            <label>
              Tên đăng nhập
              <input
                autoComplete="username"
                onChange={(event) => setUsername(event.target.value)}
                placeholder="Nhập tên đăng nhập"
                required
                value={username}
              />
            </label>
            <label>
              Mật khẩu
              <span className="password-input-wrap">
                <input
                  autoComplete="current-password"
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Nhập mật khẩu"
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                />
                <button
                  aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  aria-pressed={showPassword}
                  className="password-visibility-button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  type="button"
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>
            {(message || error) && <div className="inline-error"><AlertCircle size={16} />{message || error}</div>}
            <button className="button button-wide login-submit" disabled={loading} type="submit">
              {loading ? <LoaderCircle className="spin" size={17} /> : <Star size={16} fill="currentColor" />}
              {loading ? "Đang xác thực…" : "Đăng nhập"}
            </button>
          </form>
          <div className="login-note"><ShieldCheck size={15} /> Kết nối bảo mật với máy chủ API</div>
        </section>
        <footer className="login-footer">© 2026 G3.10 MTMCT • Vận hành trên hạ tầng HTTPS bảo mật</footer>
      </div>
    </main>
  );
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY) || "");
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(Boolean(localStorage.getItem(TOKEN_KEY)));
  const [page, setPage] = useState("overview");
  const [batches, setBatches] = useState([]);
  const [cameras, setCameras] = useState([]);
  const [events, setEvents] = useState([]);
  const [eventTotal, setEventTotal] = useState(0);
  const [activeBatch, setActiveBatch] = useState(null);
  const [globalError, setGlobalError] = useState("");
  const [apiConnected, setApiConnected] = useState(null);
  const [notice, setNotice] = useState("");
  const [noticeError, setNoticeError] = useState(false);
  const [authNotice, setAuthNotice] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [filters, setFilters] = useState(initialFilters);
  const [searchText, setSearchText] = useState("");
  const [matchRuns, setMatchRuns] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [videoSource, setVideoSource] = useState("");
  const [videoTitle, setVideoTitle] = useState("");
  const [videoStartAt, setVideoStartAt] = useState(0);
  const [videoError, setVideoError] = useState("");
  const [workerStatus, setWorkerStatus] = useState(null);
  const [workerStatusError, setWorkerStatusError] = useState("");
  const [workerTriggering, setWorkerTriggering] = useState(false);
  const [workerCooldownUntil, setWorkerCooldownUntil] = useState(readWorkerCooldownUntil);
  const [workerCooldownSeconds, setWorkerCooldownSeconds] = useState(0);

  const loadData = useCallback(async (authToken) => {
    setRefreshing(true);
    setGlobalError("");
    try {
      const [batchResult, cameraResult, eventResult] = await Promise.all([
        request("/api/v1/batches?limit=50", { token: authToken }),
        request("/api/v1/cameras", { token: authToken }),
        request("/api/v1/events/search?limit=50", { token: authToken }),
      ]);
      setBatches(batchResult.data || []);
      setCameras(cameraResult.data || []);
      setEvents(eventResult.data || []);
      setEventTotal(eventResult.total || 0);
      setApiConnected(true);
    } catch (error) {
      setApiConnected(false);
      setGlobalError(error.message);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    function handleAuthExpired() {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      setToken("");
      setUser(null);
      setBatches([]);
      setCameras([]);
      setEvents([]);
      setActiveBatch(null);
      setMatchRuns([]);
      setCandidates([]);
      setVideoSource("");
      setVideoError("");
      setAuthNotice("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      window.history.replaceState({}, "", "/login");
    }

    function handleForbidden() {
      setNoticeError(true);
      setNotice("Bạn không có đủ quyền để thực hiện thao tác này.");
      window.setTimeout(() => setNotice(""), 3800);
    }

    window.addEventListener("auth:expired", handleAuthExpired);
    window.addEventListener("api:forbidden", handleForbidden);
    return () => {
      window.removeEventListener("auth:expired", handleAuthExpired);
      window.removeEventListener("api:forbidden", handleForbidden);
    };
  }, []);

  useEffect(() => {
    if (!token || !user) {
      setWorkerStatus(null);
      setWorkerStatusError("");
      return undefined;
    }

    let active = true;
    async function pollWorkerStatus() {
      try {
        const status = await getWorkerStatus();
        if (!active) return;
        setWorkerStatus(status);
        setWorkerStatusError("");
        if (status.triggered_at) {
          const triggeredAt = Date.parse(status.triggered_at);
          if (Number.isFinite(triggeredAt)) {
            const deadline = triggeredAt + WORKER_COOLDOWN_MS;
            if (deadline > Date.now()) {
              localStorage.setItem(WORKER_COOLDOWN_KEY, String(deadline));
              setWorkerCooldownUntil(deadline);
            } else {
              localStorage.removeItem(WORKER_COOLDOWN_KEY);
              setWorkerCooldownUntil(0);
            }
          }
        }
      } catch (error) {
        if (active) setWorkerStatusError(error.message);
      }
    }

    pollWorkerStatus();
    const intervalId = window.setInterval(pollWorkerStatus, 12000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [token, user]);

  useEffect(() => {
    if (!token || !user || !workerCooldownUntil) {
      setWorkerCooldownSeconds(0);
      return undefined;
    }
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil((workerCooldownUntil - Date.now()) / 1000));
      setWorkerCooldownSeconds(remaining);
      if (remaining === 0) {
        localStorage.removeItem(WORKER_COOLDOWN_KEY);
        setWorkerCooldownUntil(0);
      }
    };
    updateCountdown();
    const intervalId = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(intervalId);
  }, [workerCooldownUntil, token, user]);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return;
    }
    let mounted = true;
    request("/api/v1/auth/me", { token })
      .then((currentUser) => {
        if (!mounted) return;
        setUser(currentUser);
        localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
        loadData(token);
      })
      .catch((error) => {
        if (!mounted) return;
        if (error.status !== 401) setGlobalError(error.message);
      })
      .finally(() => {
        if (mounted) setBooting(false);
      });
    return () => {
      mounted = false;
    };
  }, [token, loadData]);

  const counts = useMemo(() => ({
    finishedJobs: batches.reduce((total, batch) => total + (batch.done_jobs || 0), 0),
    uploadedJobs: batches.reduce((total, batch) => total + (batch.uploaded_jobs || 0), 0),
    runningJobs: batches.reduce(
      (total, batch) => total + Math.max((batch.uploaded_jobs || 0) - (batch.done_jobs || 0) - (batch.failed_jobs || 0), 0),
      0,
    ),
    activeCameras: cameras.filter((camera) => camera.status === "active").length,
  }), [batches, cameras]);

  async function login(username, password) {
    const result = await request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    localStorage.setItem(TOKEN_KEY, result.access_token);
    try {
      const currentUser = await request("/api/v1/auth/me");
      localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
      setUser(currentUser);
    } catch (error) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      throw error;
    }
    setAuthNotice("");
    window.history.replaceState({}, "", "/");
    setToken(result.access_token);
  }

  function logout() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    setToken("");
    setUser(null);
    setBatches([]);
    setCameras([]);
    setEvents([]);
    setActiveBatch(null);
    setMatchRuns([]);
    setCandidates([]);
    setVideoSource("");
    setVideoError("");
    window.history.replaceState({}, "", "/login");
  }

  async function refresh() {
    if (token) {
      await loadData(token);
      if (activeBatch && typeof activeBatch === "object") {
        await selectBatch(activeBatch.batch_id);
      }
    }
  }

  async function searchEvents(event, values = filters) {
    event?.preventDefault();
    const query = new URLSearchParams({ limit: "50" });
    Object.entries(values).forEach(([key, value]) => {
      if (value.trim()) query.set(key, value.trim());
    });
    setRefreshing(true);
    setGlobalError("");
    try {
      const result = await request(`/api/v1/events/search?${query.toString()}`, { token });
      setEvents(result.data || []);
      setEventTotal(result.total || 0);
      setPage("events");
    } catch (error) {
      setGlobalError(error.message);
    } finally {
      setRefreshing(false);
    }
  }

  function notify(message) {
    setNoticeError(false);
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3800);
  }

  async function uploadVideo(formData, onProgress, signal) {
    const batchId = formData.get("batch_id");
    const result = await uploadVideoRequest("/api/v1/jobs/upload", formData, onProgress, { signal });
    notify("Video đã được thêm vào hàng chờ xử lý.");
    await loadData(token);
    await selectBatch(batchId);
    setPage("batches");
    return result;
  }

  async function createBatch(payload) {
    const result = await request("/api/v1/batches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      token,
    });
    notify("Đợt video mới đã được tạo.");
    await loadData(token);
    await selectBatch(result.batch_id);
    setPage("batches");
    return result;
  }

  async function sealBatch(batchId) {
    await sealBatchRequest(batchId, { token });
    notify("Đã hoàn tất tiếp nhận video cho đợt.");
    await refresh();
  }

  async function createCamera(payload) {
    await request("/api/v1/cameras", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      token,
    });
    notify("Camera đã được thêm vào hệ thống.");
    await refresh();
  }

  async function selectBatch(batchId) {
    if (!batchId) {
      setActiveBatch(null);
      setMatchRuns([]);
      setCandidates([]);
      return;
    }
    setActiveBatch(batchId);
    setGlobalError("");
    try {
      const encodedBatchId = encodeURIComponent(batchId);
      const [result, runs, candidateResult] = await Promise.all([
        request(`/api/v1/batches/${encodedBatchId}`),
        request(`/api/v1/batches/${encodedBatchId}/match-runs`),
        request(`/api/v1/batches/${encodedBatchId}/candidates`),
      ]);
      setActiveBatch(result);
      setMatchRuns(runs.data || []);
      setCandidates(candidateResult.data || []);
    } catch (error) {
      setGlobalError(error.message);
    }
  }

  async function deleteBatch(batchId) {
    await request(`/api/v1/batches/${encodeURIComponent(batchId)}`, { method: "DELETE" });
    setActiveBatch(null);
    setMatchRuns([]);
    setCandidates([]);
    notify("Đợt video đã được xóa.");
    await loadData(token);
  }

  async function decideCandidate(candidateId, decision, batchId) {
    await request(`/api/v1/candidates/${candidateId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    notify("Đã lưu quyết định duyệt cặp; hệ thống đang chạy đối chiếu lại.");
    await selectBatch(batchId);
  }

  async function executeBatchMatch(batchId, mode) {
    const result = await runBatchMatchRequest(batchId, mode);
    notify(`Đã chạy ghép Batch ở chế độ ${mode}.`);
    await loadData(token);
    await selectBatch(batchId);
    setPage("batches");
    return result;
  }

  async function triggerWorkerKaggle() {
    if (
      user?.role !== "admin"
      || !workerStatus
      || workerStatusError
      || workerTriggering
      || workerStatus?.online
      || workerCooldownSeconds > 0
      || workerStatus?.kaggle_state === "waiting_kaggle"
    ) return;
    setWorkerTriggering(true);
    setWorkerStatusError("");
    try {
      const result = await triggerKaggleRequest();
      const triggeredAt = Date.parse(result.triggered_at);
      const deadline = (Number.isFinite(triggeredAt) ? triggeredAt : Date.now()) + WORKER_COOLDOWN_MS;
      localStorage.setItem(WORKER_COOLDOWN_KEY, String(deadline));
      setWorkerCooldownUntil(deadline);
      setWorkerStatus((current) => ({
        ...current,
        online: false,
        kaggle_state: "waiting_kaggle",
        triggered_at: result.triggered_at,
      }));
      notify("Đã gửi yêu cầu khởi động Kaggle.");
    } catch (error) {
      setWorkerStatusError(error.message);
      if (error.status === 409) {
        try {
          setWorkerStatus(await getWorkerStatus());
        } catch (statusError) {
          setWorkerStatusError(`${error.message} ${statusError.message}`);
        }
      }
    } finally {
      setWorkerTriggering(false);
    }
  }

  async function openVideo(videoId, startAt = 0) {
    setVideoSource("");
    setVideoError("");
    try {
      const result = await request(`/api/v1/videos/${encodeURIComponent(videoId)}/stream-url`);
      setVideoTitle(videoId);
      setVideoStartAt(Math.max(0, Number(startAt) || 0));
      setVideoSource(`${API_BASE}${result.stream_url}`);
      return true;
    } catch (error) {
      const message = error.status === 404 ? VIDEO_TTL_MESSAGE : error.message;
      setVideoError(message);
      setGlobalError(message);
      return { ok: false, status: error.status, message };
    }
  }

  function navigate(pageId) {
    if (["camera-config", "users", "audit"].includes(pageId) && user.role !== "admin") {
      setPage("overview");
      setNoticeError(true);
      setNotice("Bạn không có đủ quyền truy cập trang này.");
      window.setTimeout(() => setNotice(""), 3800);
      return;
    }
    setPage(pageId);
    setMobileNavOpen(false);
  }

  const redirectFromAdmin = useCallback(() => {
    setPage("overview");
    setNoticeError(true);
    setNotice("Trang này chỉ dành cho quản trị viên.");
    window.setTimeout(() => setNotice(""), 3800);
  }, []);

  async function openEventSearch() {
    const values = { ...initialFilters, plate_text: searchText };
    setFilters(values);
    await searchEvents(null, values);
  }

  if (booting) {
    return <main className="boot-screen"><LoaderCircle className="spin" size={28} /> Đang kiểm tra phiên đăng nhập…</main>;
  }
  if (!user || !token) return <Login message={authNotice} onLogin={login} />;
  const visibleNavigation = user.role === "admin"
    ? [...navigation, ...adminNavigation]
    : navigation;
  const onlineWorker = workerStatus?.workers?.find((worker) => worker.online);
  const workerStateLabel = workerStatusError
    ? "Không thể kiểm tra"
    : workerStatus?.online
      ? "Online"
      : workerStatus?.kaggle_state === "waiting_kaggle"
        ? "Đang khởi động Kaggle"
        : workerStatus
          ? "Offline"
          : "Đang kiểm tra";
  const workerStateClass = workerStatusError
    ? "worker-offline"
    : workerStatus?.online
      ? "worker-online"
      : workerStatus?.kaggle_state === "waiting_kaggle"
        ? "worker-starting"
        : "worker-offline";
  const workerTriggerDisabled = !workerStatus
    || Boolean(workerStatusError)
    || workerTriggering
    || Boolean(workerStatus.online)
    || workerCooldownSeconds > 0
    || workerStatus.kaggle_state === "waiting_kaggle";

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <Logo variant="sidebar" />
          <button aria-label="Đóng menu" className="icon-button mobile-close" onClick={() => setMobileNavOpen(false)}><X size={18} /></button>
        </div>
        <div className="sidebar-scroll-area">
          <div className="sidebar-label">KHÔNG GIAN LÀM VIỆC</div>
          <nav className="side-nav">
            {visibleNavigation.map(({ id, label, icon: Icon }) => (
              <button
                className={`nav-item ${page === id ? "nav-item-active" : ""}`}
                key={id}
                onClick={() => navigate(id)}
              >
                <Icon size={18} strokeWidth={1.8} />
                <span>{label}</span>
                {id === "events" && eventTotal > 0 && <span className="nav-count">{formatCount(eventTotal)}</span>}
              </button>
            ))}
          </nav>
          <div className="system-card">
            <div className="system-card-top"><span className={`live-dot ${apiConnected === false ? "live-dot-error" : ""}`} />{apiConnected === false ? "Không kết nối máy chủ" : apiConnected ? "Hệ thống hoạt động" : "Đang kết nối máy chủ"}</div>
            <div className="system-card-caption">API · {API_BASE.replace(/^https?:\/\//, "")}</div>
            <button className="system-refresh" onClick={refresh}><RefreshCw size={13} /> Làm mới dữ liệu</button>
          </div>
          <section className="worker-monitor-card" aria-label="Giám sát AI Worker">
            <div className="worker-monitor-heading">
              <div><strong>AI Worker</strong><span className={`worker-state ${workerStateClass}`}><i />{workerStateLabel}</span></div>
              <Activity size={15} />
            </div>
            <div className="worker-monitor-detail">
              {onlineWorker
                ? `${onlineWorker.worker_id}${onlineWorker.current_job_id ? ` · Job ${onlineWorker.current_job_id}` : ""}${onlineWorker.progress == null ? "" : ` · ${onlineWorker.progress}%`}`
                : workerStatusError || (workerStatus?.kaggle_error || "Giám sát mỗi 12 giây")}
            </div>
            {workerCooldownSeconds > 0 && <div className="worker-cooldown">Có thể kích hoạt lại sau {workerCooldownSeconds}s</div>}
            {workerStatusError && <div className="worker-monitor-error">{workerStatusError}</div>}
            {user.role === "admin" ? (
              <button className="worker-trigger-button" disabled={workerTriggerDisabled} onClick={triggerWorkerKaggle} type="button">
                {workerTriggering ? <LoaderCircle className="spin" size={13} /> : <RefreshCw size={13} />}
                {workerTriggering
                  ? "Đang gửi yêu cầu…"
                  : workerStatusError
                    ? "Không thể kiểm tra Worker"
                    : workerStatus?.online
                    ? "Worker đang online"
                    : workerCooldownSeconds > 0
                      ? `Chờ ${workerCooldownSeconds}s`
                      : workerStatus?.kaggle_state === "waiting_kaggle"
                        ? "Đang khởi động…"
                        : "Kích hoạt Kaggle"}
              </button>
            ) : <div className="worker-admin-note">Chỉ admin được kích hoạt Kaggle</div>}
          </section>
        </div>
        <div className="sidebar-footer">
          <div className="avatar">{(user.full_name || user.username || "U").slice(0, 1).toUpperCase()}</div>
          <div className="profile-copy"><strong>{user.full_name || user.username}</strong><span>{user.role === "admin" ? "Quản trị viên" : "Người dùng"}</span></div>
          <button aria-label="Đăng xuất" className="icon-button logout-button" onClick={logout} title="Đăng xuất"><LogOut size={17} /></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button aria-label="Mở menu" className="icon-button mobile-menu" onClick={() => setMobileNavOpen(true)}><Menu size={20} /></button>
          <div className="breadcrumb"><span>G3.10</span><ArrowRight size={14} /><strong>{visibleNavigation.find((item) => item.id === page)?.label || "Tổng quan"}</strong></div>
          <div className="topbar-actions">
            <span className="server-state"><span className={`live-dot ${apiConnected === false ? "live-dot-error" : ""}`} />{apiConnected === false ? "Không kết nối máy chủ" : apiConnected ? "Máy chủ trực tuyến" : "Đang kết nối"}</span>
            <button aria-label="Làm mới dữ liệu" className={`icon-button ${refreshing ? "spin" : ""}`} onClick={refresh}><RefreshCw size={17} /></button>
            <button aria-label="Thông báo" className="icon-button notification-button"><Bell size={18} /><i /></button>
            <div className="topbar-avatar">{(user.full_name || user.username || "U").slice(0, 1).toUpperCase()}</div>
          </div>
        </header>

        <div className="page-content">
          {globalError && (
            <div className="global-error">
              <AlertCircle size={17} /><span>{globalError}</span>
              <button aria-label="Đóng thông báo lỗi" className="icon-button" onClick={() => setGlobalError("")}><X size={16} /></button>
            </div>
          )}
          {page === "overview" && (
            <Overview
              batches={batches}
              cameras={cameras}
              counts={counts}
              eventTotal={eventTotal}
              events={events.slice(0, 6)}
              onOpenBatch={(batchId) => { selectBatch(batchId); setPage("batches"); }}
              onOpenBatches={() => setPage("batches")}
              onOpenEvents={() => { setFilters(initialFilters); setPage("events"); }}
              onSearch={openEventSearch}
              searchText={searchText}
              setSearchText={setSearchText}
              token={token}
            />
          )}
          {page === "batches" && (
            <BatchesPage
              activeBatch={activeBatch}
              batches={batches}
              cameras={cameras}
              onCreate={createBatch}
              onOpenBatch={selectBatch}
              onClearBatch={() => setActiveBatch(null)}
              onRunMatch={executeBatchMatch}
              onRefresh={refresh}
              onSeal={sealBatch}
              onUpload={uploadVideo}
              onViewVideo={openVideo}
              matchRuns={matchRuns}
              candidates={candidates}
              onDeleteBatch={deleteBatch}
              onDecideCandidate={decideCandidate}
              token={token}
              refreshing={refreshing}
              user={user}
            />
          )}
          {page === "events" && (
            <TrajectoryViewer batches={batches} cameras={cameras} initialPlateText={filters.plate_text} onViewVideo={openVideo} />
          )}
          {page === "cameras" && (
            <CamerasPage cameras={cameras} onCreate={createCamera} user={user} />
          )}
          {page === "camera-config" && (
            <AdminRoute user={user} onRedirect={redirectFromAdmin}>
              <CameraConfigurationPage batches={batches} cameras={cameras} />
            </AdminRoute>
          )}
          {page === "users" && (
            <AdminRoute user={user} onRedirect={redirectFromAdmin}>
              <UsersPage onNotify={notify} />
            </AdminRoute>
          )}
          {page === "audit" && (
            <AdminRoute user={user} onRedirect={redirectFromAdmin}>
              <AuditPage />
            </AdminRoute>
          )}
        </div>
      </main>
      {notice && <div className={`toast ${noticeError ? "toast-error" : ""}`}>{noticeError ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}{notice}</div>}
      {mobileNavOpen && <button aria-label="Đóng menu" className="mobile-backdrop" onClick={() => setMobileNavOpen(false)} />}
      {videoSource && <Modal title={`Video ${videoTitle}`} onClose={() => setVideoSource("")}>
        <div className="video-player-actions">
          {videoError && <div className="video-player-error"><AlertCircle size={15} />{videoError}</div>}
          <button className="button button-secondary button-small" disabled={!videoTitle} onClick={() => openVideo(videoTitle, videoStartAt)} type="button">
            <RefreshCw size={13} /> Làm mới link phát
          </button>
        </div>
        <video className="video-player" controls autoPlay key={videoSource} onError={() => {
          const message = "Không thể phát video (link phát 300s có thể đã hết hạn, lỗi kết nối hoặc trình duyệt không hỗ trợ định dạng). Vui lòng bấm 'Làm mới link phát' để thử lại.";
          setVideoError(message);
          setGlobalError(message);
        }} onLoadedMetadata={(event) => {
          if (Number.isFinite(event.currentTarget.duration)) {
            event.currentTarget.currentTime = Math.min(videoStartAt, event.currentTarget.duration);
          }
        }} src={videoSource}>Trình duyệt không hỗ trợ phát video.</video>
      </Modal>}
    </div>
  );
}

function PageHeading({ eyebrow, title, description, actions }) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {description && <p className="muted">{description}</p>}
      </div>
      {actions && <div className="heading-actions">{actions}</div>}
    </div>
  );
}

function MetricCard({ label, value, note, icon: Icon, tone }) {
  return (
    <article className="metric-card">
      <div className={`metric-icon metric-${tone}`}><Icon size={18} /></div>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{formatCount(value)}</div>
      <div className="metric-note">{note}</div>
      <div className={`metric-spark metric-${tone}`}><Activity size={26} /></div>
    </article>
  );
}

function Overview({ batches, cameras, counts, eventTotal, events, onOpenBatch, onOpenBatches, onOpenEvents, onSearch, searchText, setSearchText, token }) {
  return (
    <>
      <PageHeading
        eyebrow={formatToday()}
        title="Ca sáng"
        description="Theo dõi hoạt động camera và các sự kiện phương tiện trong hệ thống."
        actions={<button className="button button-secondary" onClick={() => window.print()}><ArrowDown size={16} /> Xuất báo cáo</button>}
      />
      <section className="metric-grid">
        <MetricCard icon={Camera} label="Camera hoạt động" note={`${cameras.length} camera đã đăng ký`} tone="blue" value={counts.activeCameras} />
        <MetricCard icon={FileVideo2} label="Video đã tiếp nhận" note="Tổng video trong các đợt" tone="violet" value={counts.uploadedJobs} />
        <MetricCard icon={Gauge} label="Đang xử lý" note="Đang chờ AI phân tích" tone="amber" value={counts.runningJobs} />
        <MetricCard icon={Database} label="Sự kiện phương tiện" note="Tổng sự kiện đã ghi nhận" tone="green" value={eventTotal} />
      </section>

      <div className="overview-grid">
        <section className="panel upload-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">QUY TRÌNH 2 BƯỚC</span><h2>Tạo Batch rồi tải video</h2></div>
            <span className="soft-icon"><CloudUpload size={19} /></span>
          </div>
          <p className="panel-description">Tạo hoặc chọn một Batch còn chỗ, sau đó tải lần lượt video từ các camera chưa được nạp.</p>
          <div className="batch-workflow-note"><span>1</span> Tạo hoặc chọn Batch <ArrowRight size={14} /><span>2</span> Tải video từng camera</div>
          <button className="button button-primary button-wide" onClick={onOpenBatches} type="button"><FileVideo2 size={16} /> Mở quản lý Batch</button>
        </section>

        <section className="panel search-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">TÌM KIẾM NHANH</span><h2>Truy vết phương tiện</h2></div>
            <span className="soft-icon soft-icon-violet"><Search size={18} /></span>
          </div>
          <p className="panel-description">Nhập biển số để tìm các lần xuất hiện trên toàn mạng lưới camera.</p>
          <form className="quick-search" onSubmit={(event) => { event.preventDefault(); onSearch(); }}>
            <Search size={17} />
            <input onChange={(event) => setSearchText(event.target.value)} placeholder="Ví dụ: 51A-123.45" value={searchText} />
            <button className="button button-primary" type="submit">Tìm kiếm</button>
          </form>
          <div className="search-hints"><span><span className="hint-dot" /> Theo biển số</span><span><span className="hint-dot hint-blue" /> Theo camera</span><span><span className="hint-dot hint-violet" /> Theo thời gian</span></div>
        </section>

        <section className="panel recent-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">CẬP NHẬT MỚI NHẤT</span><h2>Sự kiện phương tiện</h2></div>
            <button className="text-button" onClick={onOpenEvents}>Xem tất cả <ArrowRight size={14} /></button>
          </div>
          {events.length ? (
            <div className="event-list">
              {events.map((event) => <EventRow event={event} key={event.event_id} token={token} />)}
            </div>
          ) : (
            <EmptyState icon={Search} title="Chưa có sự kiện" description="Sự kiện sẽ xuất hiện khi video được xử lý." />
          )}
        </section>

        <section className="panel batch-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">TIẾN ĐỘ XỬ LÝ</span><h2>Đợt video gần đây</h2></div>
            <button className="text-button" onClick={() => onOpenBatch(batches[0]?.batch_id || "")}>Quản lý <ArrowRight size={14} /></button>
          </div>
          {batches.length ? (
            <div className="batch-mini-list">
              {batches.slice(0, 4).map((batch) => {
                const progress = batch.uploaded_jobs ? Math.round((batch.done_jobs / batch.uploaded_jobs) * 100) : 0;
                return (
                  <button className="batch-mini" key={batch.batch_id} onClick={() => onOpenBatch(batch.batch_id)}>
                    <span className="batch-mini-icon"><FileVideo2 size={16} /></span>
                    <span className="batch-mini-copy"><strong>{batch.name || batch.batch_id}</strong><small>{batch.uploaded_jobs} video · {formatDate(batch.created_at)}</small></span>
                    <span className="mini-progress">{progress}%</span>
                    <span className="mini-progress-track"><i style={{ width: `${progress}%` }} /></span>
                  </button>
                );
              })}
            </div>
          ) : (
            <EmptyState icon={FileVideo2} title="Chưa có đợt video" description="Tải video để bắt đầu xử lý." />
          )}
        </section>
      </div>

      <section className="workflow-strip">
        <div className="workflow-intro"><span className="workflow-icon"><Sparkles size={18} /></span><div><strong>Quy trình phân tích AI</strong><span>Giám sát trạng thái từng bước xử lý</span></div></div>
        {["Tiếp nhận video", "Phát hiện phương tiện", "Đối chiếu đa camera"].map((item, index) => (
          <div className="workflow-step" key={item}><span className={`step-number ${index === 2 ? "step-number-last" : ""}`}>{index < 2 ? <Check size={13} /> : "3"}</span><span>{item}</span>{index < 2 && <ArrowRight size={14} className="step-arrow" />}</div>
        ))}
      </section>
    </>
  );
}

function VideoUploadForm({ activeBatch, cameras, onSubmit }) {
  const [file, setFile] = useState(null);
  const [cameraId, setCameraId] = useState("");
  const [startTime, setStartTime] = useState(getVietnamDatetimeLocal);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(null);
  const fileInput = useRef(null);
  const abortController = useRef(null);
  const jobs = activeBatch?.jobs || [];
  const uploadedCameraIds = new Set(jobs.map((job) => job.camera_id).filter(Boolean));
  const uploadedJobs = jobs.length;
  const totalJobs = Number(activeBatch?.total_jobs || 0);
  const batchIsSealed = isBatchSealed(activeBatch);
  const batchIsFull = totalJobs > 0 && uploadedJobs >= totalJobs;
  const batchDetailsLoaded = Array.isArray(activeBatch?.jobs);
  const canUpload = Boolean(activeBatch?.batch_id && batchDetailsLoaded && !batchIsSealed && !batchIsFull);

  useEffect(() => {
    if (!submitting) return undefined;
    function warnBeforeUnload(event) {
      event.preventDefault();
      event.returnValue = "Video đang tải lên. Bạn có chắc muốn rời khỏi trang?";
      return event.returnValue;
    }
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [submitting]);

  useEffect(() => () => abortController.current?.abort(), []);

  function chooseFile(event) {
    const selectedFile = event.target.files?.[0] || null;
    setError("");
    setProgress(null);
    if (selectedFile && !selectedFile.name.toLowerCase().endsWith(".mp4")) {
      setFile(null);
      event.target.value = "";
      setError("Chỉ chấp nhận tệp video định dạng .mp4.");
      return;
    }
    if (selectedFile && selectedFile.size > 2560 * 1024 * 1024) {
      setFile(null);
      event.target.value = "";
      setError("Tệp video vượt quá giới hạn tối đa 2.5 GB.");
      return;
    }
    setFile(selectedFile);
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    if (!canUpload) {
      setError("Batch hiện tại không thể nhận thêm video.");
      return;
    }
    if (!file) {
      setError("Vui lòng chọn video định dạng MP4.");
      return;
    }
    const cameraIdClean = cameraId.trim();
    if (!cameraIdClean) {
      setError("Vui lòng chọn hoặc nhập mã camera.");
      return;
    }
    if (uploadedCameraIds.has(cameraIdClean)) {
      setError("Camera này đã được nạp trong Batch. Vui lòng chọn camera khác.");
      return;
    }
    if (!startTime) {
      setError("Vui lòng nhập thời gian ghi hình.");
      return;
    }
    const startTimeIso = toVietnamIso(startTime);
    if (!startTimeIso) {
      setError("Thời gian ghi hình không hợp lệ.");
      return;
    }
    const body = new FormData();
    body.append("batch_id", activeBatch.batch_id);
    body.append("camera_id", cameraIdClean);
    body.append("start_time", startTimeIso);
    body.append("video_file", file);
    const controller = new AbortController();
    abortController.current = controller;
    setSubmitting(true);
    setProgress({ percent: 0, loadedMB: 0, totalMB: file.size / (1024 * 1024) });
    try {
      await onSubmit(body, (percent, loadedMB, totalMB) => {
        setProgress({ percent, loadedMB, totalMB });
      }, controller.signal);
      setFile(null);
      setProgress(null);
      if (fileInput.current) fileInput.current.value = "";
    } catch (uploadError) {
      setError(controller.signal.aborted ? "Đã hủy tải video." : uploadError.message);
      if (controller.signal.aborted) setProgress(null);
    } finally {
      abortController.current = null;
      setSubmitting(false);
    }
  }

  function cancelUpload() {
    abortController.current?.abort();
  }

  const uploadLockedMessage = !activeBatch?.batch_id
    ? "Vui lòng tạo mới hoặc chọn một Batch ở Bước 1 trước khi tải video lên"
    : batchIsSealed
      ? "Batch đã được chốt. Hãy chọn hoặc tạo một Batch khác trước khi tải video lên."
      : batchIsFull
        ? "Batch đã đủ số video dự kiến. Hãy chọn hoặc tạo một Batch khác."
        : !batchDetailsLoaded
          ? "Đang tải thông tin Batch, vui lòng chờ."
          : "";

  return (
    <form className="video-upload-form" onSubmit={submit}>
      {uploadLockedMessage && <div className="upload-lock-message"><AlertCircle size={16} />{uploadLockedMessage}</div>}
      <fieldset className="upload-fields" disabled={!canUpload || submitting}>
        <label className="upload-dropzone">
          <input accept=".mp4,video/mp4" onChange={chooseFile} ref={fileInput} type="file" />
          <span className="dropzone-icon"><Upload size={20} /></span>
          <strong>{file ? file.name : "Chọn video để tải lên"}</strong>
          <span>{file ? `${(file.size / (1024 * 1024)).toFixed(1)} MB · MP4` : "Kéo thả hoặc nhấn để chọn · MP4 · tối đa 2.5 GB"}</span>
        </label>
        <div className="form-grid">
          <label>Mã camera
            <input list="camera-options" onChange={(event) => setCameraId(event.target.value)} placeholder="Chọn hoặc nhập mã camera" required value={cameraId} />
            <datalist id="camera-options">{cameras.filter((camera) => !uploadedCameraIds.has(camera.cam_id)).map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name}</option>)}</datalist>
          </label>
          <label>Thời gian ghi hình (giờ Việt Nam)
            <input onChange={(event) => setStartTime(event.target.value)} required type="datetime-local" value={startTime} />
          </label>
        </div>
        {jobs.length > 0 && <div className="uploaded-camera-list">
          <strong>Camera đã nạp:</strong>
          {jobs.map((job) => <span className="uploaded-camera-badge" key={job.job_id}><CheckCircle2 size={12} />{job.camera_id} · Đã nạp</span>)}
        </div>}
      </fieldset>
      {progress && submitting && <div className="upload-progress">
        <div><strong>Đang tải lên: {progress.percent}%</strong><span>{progress.loadedMB.toFixed(1)} / {progress.totalMB.toFixed(1)} MB</span></div>
        <progress max="100" value={progress.percent} />
      </div>}
      {error && <div className="inline-error"><AlertCircle size={15} />{error}</div>}
      {submitting ? (
        <button className="button button-secondary button-wide" onClick={cancelUpload} type="button"><X size={16} /> Hủy tải lên</button>
      ) : (
        <button className="button button-primary button-wide" disabled={!canUpload} type="submit"><CloudUpload size={16} /> Tải video lên Batch</button>
      )}
      <div className="form-footnote"><ShieldCheck size={13} /> Thời gian gửi lên máy chủ theo múi giờ Việt Nam (+07:00).</div>
    </form>
  );
}

function BatchesPage({ activeBatch, batches, cameras, candidates, matchRuns, onClearBatch, onCreate, onDeleteBatch, onDecideCandidate, onOpenBatch, onRefresh, onRunMatch, onSeal, onUpload, onViewVideo, refreshing, token, user }) {
  const [batchName, setBatchName] = useState("");
  const [totalJobs, setTotalJobs] = useState(3);
  const [requestedBatchId, setRequestedBatchId] = useState("");
  const [formError, setFormError] = useState("");
  const [batchActionError, setBatchActionError] = useState("");
  const [creating, setCreating] = useState(false);
  const [sealing, setSealing] = useState(false);
  const [matchMode, setMatchMode] = useState("single");
  const [runningMatch, setRunningMatch] = useState(false);
  const [selectedMatchRunId, setSelectedMatchRunId] = useState(null);
  const [decidingCandidateId, setDecidingCandidateId] = useState(null);
  const currentBatchId = typeof activeBatch === "object" && activeBatch
    ? activeBatch.batch_id
    : activeBatch || "";
  const currentBatch = (typeof activeBatch === "object" && activeBatch)
    || batches.find((batch) => batch.batch_id === currentBatchId)
    || null;
  const availableBatches = batches.filter((batch) => (
    !isBatchSealed(batch) && Number(batch.uploaded_jobs || 0) < Number(batch.total_jobs || 0)
  ));
  const uploadedJobs = currentBatch?.jobs?.length ?? currentBatch?.uploaded_jobs ?? 0;
  const totalJobCount = Number(currentBatch?.total_jobs || 0);
  const batchIsSealed = isBatchSealed(currentBatch);
  const batchIsFull = currentBatch && uploadedJobs >= Number(currentBatch.total_jobs || 0);
  const canSealBatch = !batchIsSealed && totalJobCount > 0 && Number(uploadedJobs) === totalJobCount;
  const completedJobCount = currentBatch?.jobs?.filter((job) => job.status === "done").length || 0;
  const selectedMatchRun = matchRuns.find((run) => run.id === selectedMatchRunId)
    || matchRuns.find((run) => run.is_active)
    || matchRuns[0]
    || null;
  const canRunMatch = currentBatch
    && Number(currentBatch.total_jobs) > 0
    && currentBatch.jobs?.length === Number(currentBatch.total_jobs)
    && completedJobCount === Number(currentBatch.total_jobs)
    && currentBatch.match_status !== "matching";

  useEffect(() => {
    const defaultRun = matchRuns.find((run) => run.is_active) || matchRuns[0];
    setSelectedMatchRunId(defaultRun?.id ?? null);
  }, [currentBatchId, matchRuns]);

  async function runMatch() {
    if (!currentBatch || !canRunMatch) return;
    setRunningMatch(true);
    setBatchActionError("");
    try {
      await onRunMatch(currentBatch.batch_id, matchMode);
    } catch (error) {
      setBatchActionError(error.message);
    } finally {
      setRunningMatch(false);
    }
  }

  async function create(event) {
    event.preventDefault();
    setCreating(true);
    setFormError("");
    try {
      await onCreate({
        name: batchName.trim(),
        total_jobs: Number(totalJobs),
        ...(requestedBatchId.trim() ? { batch_id: requestedBatchId.trim() } : {}),
      });
      setBatchName("");
      setRequestedBatchId("");
    } catch (error) {
      setFormError(error.message);
    } finally {
      setCreating(false);
    }
  }

  async function sealSelectedBatch() {
    if (!currentBatch || !canSealBatch) return;
    const confirmed = window.confirm(
      `Chốt Batch "${currentBatch.name || currentBatch.batch_id}"? Sau khi chốt sẽ không thể nạp thêm video.`,
    );
    if (!confirmed) return;
    setSealing(true);
    setBatchActionError("");
    try {
      await onSeal(currentBatch.batch_id);
    } catch (error) {
      setBatchActionError(error.status === 409
        ? (error.message || "Backend từ chối chốt Batch; hãy kiểm tra điều kiện và thử lại.")
        : error.message);
    } finally {
      setSealing(false);
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="TIẾP NHẬN & PHÂN TÍCH"
        title="Quản lý đợt video"
        description="Tạo hoặc chọn Batch trước, sau đó tải video lần lượt từ từng camera."
      />
      {batchActionError && <div className="inline-error"><AlertCircle size={15} />{batchActionError}</div>}
      <div className="batch-layout">
        <section className="panel batch-step-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">BƯỚC 1</span><h2>Tạo hoặc chọn Batch</h2></div>
            <span className="soft-icon"><FileVideo2 size={17} /></span>
          </div>
          <form className="batch-create-form" onSubmit={create}>
            <label>Tên đợt
              <input autoComplete="off" onChange={(event) => setBatchName(event.target.value)} placeholder="VD: Ca sáng - ngày 15/12" required value={batchName} />
            </label>
            <div className="form-grid">
              <label>Số camera/video dự kiến
                <input min="1" onChange={(event) => setTotalJobs(event.target.value)} required step="1" type="number" value={totalJobs} />
              </label>
              <label>Mã Batch (tùy chọn)
                <input onChange={(event) => setRequestedBatchId(event.target.value)} placeholder="Tự sinh nếu để trống" value={requestedBatchId} />
              </label>
            </div>
            {formError && <div className="inline-error"><AlertCircle size={15} />{formError}</div>}
            <button className="button button-primary button-wide" disabled={creating || !batchName.trim() || Number(totalJobs) < 1 || !Number.isInteger(Number(totalJobs))} type="submit">
              {creating ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}
              {creating ? "Đang tạo Batch…" : "Tạo Batch mới"}
            </button>
          </form>
          <label className="batch-select-label">Hoặc tiếp tục Batch chưa đóng
            <select value={currentBatchId} onChange={(event) => {
              if (event.target.value) onOpenBatch(event.target.value);
              else onClearBatch();
            }}>
              <option value="">Chọn Batch còn chỗ…</option>
              {availableBatches.map((batch) => (
                <option key={batch.batch_id} value={batch.batch_id}>
                  {batch.name || batch.batch_id} · {batch.uploaded_jobs}/{batch.total_jobs} video
                </option>
              ))}
            </select>
          </label>
          {currentBatch && <div className="batch-summary">
            <div className="batch-summary-heading">
              <strong>{currentBatch.name || currentBatch.batch_id}</strong>
              <div className="batch-summary-actions">
                <StatusBadge status={currentBatch.match_status} />
                {!batchIsSealed && Array.isArray(currentBatch.jobs) && (
                  <>
                    <button className="button button-secondary button-small" disabled={sealing || !canSealBatch} onClick={sealSelectedBatch} type="button">
                      {sealing ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
                      Chốt đợt (Seal Batch)
                    </button>
                    {Number(uploadedJobs) < totalJobCount && (
                      <small className="batch-seal-hint">Cần nạp đủ {uploadedJobs}/{totalJobCount} video mới có thể chốt đợt</small>
                    )}
                  </>
                )}
              </div>
            </div>
            <dl>
              <div><dt>Mã Batch</dt><dd>{currentBatch.batch_id}</dd></div>
              <div><dt>Tiến độ nạp</dt><dd>{uploadedJobs} / {currentBatch.total_jobs}</dd></div>
              <div><dt>Trạng thái</dt><dd>{batchIsSealed ? "Đã chốt" : "Đang nhận video"}</dd></div>
              <div><dt>Đối chiếu</dt><dd>{statusLabel(currentBatch.match_status)}</dd></div>
            </dl>
          </div>}
        </section>

        <section className="panel batch-step-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">BƯỚC 2</span><h2>Tải video vào Batch</h2></div>
            <span className="soft-icon"><Upload size={17} /></span>
          </div>
          <VideoUploadForm activeBatch={currentBatch} cameras={cameras} onSubmit={onUpload} />
        </section>

        <section className="panel batch-table-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">DANH SÁCH ĐỢT</span><h2>Tất cả đợt video <span className="count-chip">{batches.length}</span></h2></div>
            <button className="icon-button" onClick={onRefresh} title="Tải lại"><RefreshCw size={16} /></button>
          </div>
          {batches.length ? (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Tên đợt / Mã đợt</th><th>Video</th><th>Tiến độ</th><th>Đối chiếu</th><th>Ngày tạo</th><th /></tr></thead>
                <tbody>
                  {batches.map((batch) => {
                    const progress = batch.uploaded_jobs ? Math.round((batch.done_jobs / batch.uploaded_jobs) * 100) : 0;
                    return (
                      <tr className={activeBatch?.batch_id === batch.batch_id ? "row-selected" : ""} key={batch.batch_id}>
                        <td><button className="table-link" onClick={() => onOpenBatch(batch.batch_id)}>{batch.name || batch.batch_id}</button><span className="table-subtext">{batch.batch_id}</span></td>
                        <td>{batch.uploaded_jobs} / {batch.total_jobs}</td>
                        <td><div className="table-progress"><span><i style={{ width: `${progress}%` }} /></span><small>{progress}%</small></div></td>
                        <td><StatusBadge status={batch.match_status} /></td>
                        <td className="muted-cell">{formatDate(batch.created_at)}</td>
                        <td>
                          <button aria-label="Xem đợt" className="icon-button tiny-icon" onClick={() => onOpenBatch(batch.batch_id)}><MoreHorizontal size={17} /></button>
                          {user.role === "admin" && <button aria-label={`Xóa đợt ${batch.batch_id}`} className="icon-button tiny-icon danger-icon" onClick={async () => {
                            if (!window.confirm(`Xóa đợt "${batch.name || batch.batch_id}" và dữ liệu liên quan?`)) return;
                            setBatchActionError("");
                            try { await onDeleteBatch(batch.batch_id); } catch (error) { setBatchActionError(error.message); }
                          }}><Trash2 size={15} /></button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState icon={FileVideo2} title="Chưa có đợt video" description="Tạo một đợt và tải video để bắt đầu." />
          )}
        </section>

        {activeBatch && typeof activeBatch === "object" && (
          <section className="panel batch-detail-panel">
            <div className="panel-heading">
              <div><span className="panel-kicker">CHI TIẾT ĐỢT</span><h2>{activeBatch.name || activeBatch.batch_id}</h2></div>
              <div className="detail-actions">
                <button aria-label="Đóng chi tiết đợt" className="icon-button" onClick={onClearBatch}><X size={17} /></button>
              </div>
            </div>
            {formError && <div className="inline-error"><AlertCircle size={15} />{formError}</div>}
            <div className="detail-meta"><span>Mã đợt <strong>{activeBatch.batch_id}</strong></span><StatusBadge status={activeBatch.match_status} /><span>{activeBatch.jobs?.length || 0} video</span></div>
            {activeBatch.jobs?.length ? (
              <div className="table-scroll">
                <table><thead><tr><th>Video</th><th>camera_id</th><th>start_time</th><th>status</th><th>Tiến độ</th><th>retry_count</th><th>error_message</th></tr></thead>
                  <tbody>{activeBatch.jobs.map((job) => <tr key={job.job_id}><td><button className="table-link" onClick={() => onViewVideo(job.video_id)}>{job.video_id}</button><span className="table-subtext">{job.job_id}</span></td><td>{job.camera_id}</td><td>{formatDate(job.start_time)}</td><td><StatusBadge status={job.status} /></td><td>{job.progress == null ? "—" : `${job.progress}%`}</td><td>{job.retry_count ?? 0}</td><td className="job-error-cell">{job.error_message || "—"}</td></tr>)}</tbody>
                </table>
              </div>
            ) : <EmptyState icon={Video} title="Chưa có video trong đợt" description="Tải video lên và nhập đúng mã đợt để thêm vào đây." />}
            <section className="match-review-section">
              <div className="panel-heading">
                <div><span className="panel-kicker">GHÉP ĐA CAMERA</span><h2>Chạy ghép phương tiện</h2></div>
                <span className="soft-icon soft-icon-violet"><Activity size={17} /></span>
              </div>
              {user.role === "admin" ? (
                <div className="match-run-controls">
                  <label>Chế độ ghép
                    <select onChange={(event) => setMatchMode(event.target.value)} value={matchMode}>
                      <option value="single">Single</option>
                      <option value="hybrid">Hybrid</option>
                    </select>
                  </label>
                  <button className="button button-primary" disabled={!canRunMatch || runningMatch} onClick={runMatch} type="button">
                    {runningMatch ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}
                    {runningMatch ? "Đang chạy ghép…" : "Chạy ghép Batch"}
                  </button>
                  {!canRunMatch && <span className="match-run-hint">Cần đủ total_jobs và tất cả Job ở trạng thái done; không thể chạy khi Batch đang ghép.</span>}
                </div>
              ) : <div className="match-run-hint">Chỉ admin được khởi chạy match-run; bạn vẫn có thể xem lịch sử và duyệt cặp ứng viên.</div>}
            </section>
            <section className="match-review-section">
              <div className="panel-heading">
                <div><span className="panel-kicker">LỊCH SỬ ĐỐI CHIẾU</span><h2>Match runs</h2></div>
                <span className="count-chip">{matchRuns.length}</span>
              </div>
              {matchRuns.length ? <div className="match-run-list">
                {matchRuns.map((run) => (
                  <button
                    aria-pressed={selectedMatchRun?.id === run.id}
                    className={`match-run match-run-selectable ${selectedMatchRun?.id === run.id ? "match-run-selected" : ""}`}
                    key={run.id}
                    onClick={() => setSelectedMatchRunId(run.id)}
                    type="button"
                  >
                    <span className="match-run-heading">
                      <strong>Run v{run.run_version}{run.is_active ? " · Đang hoạt động" : ""}</strong>
                      <span>{formatDate(run.created_at)} · {run.assignments?.length || 0} tracklet</span>
                    </span>
                    <span className="match-run-badges">
                      <span className="match-mode-badge">{run.params?.mode || "single"}</span>
                      <StatusBadge status={run.is_active ? "active" : "done"} />
                    </span>
                  </button>
                ))}
              </div> : <EmptyState icon={Activity} title="Chưa có lịch sử đối chiếu" description="Match run sẽ xuất hiện sau khi batch được đối chiếu." />}
              {selectedMatchRun && <div className="match-run-results">
                <div className="match-run-result-heading">
                  <div><strong>Kết quả Run v{selectedMatchRun.run_version}</strong><span>Chế độ {selectedMatchRun.params?.mode || "single"} · {formatDate(selectedMatchRun.created_at)}</span></div>
                  <StatusBadge status={selectedMatchRun.is_active ? "active" : "done"} />
                </div>
                {!selectedMatchRun.is_active && (
                  <small className="match-run-trajectory-note">Trajectory Viewer luôn hiển thị lộ trình theo match-run đang active</small>
                )}
                <div className="match-run-summary">
                  <span>{selectedMatchRun.summary?.tracklets ?? 0} tracklet</span>
                  <span>{selectedMatchRun.summary?.xe ?? selectedMatchRun.assignments?.length ?? 0} phương tiện</span>
                  <span>{selectedMatchRun.summary?.ung_vien ?? 0} cặp ứng viên</span>
                </div>
                {selectedMatchRun.assignments?.length ? <div className="table-scroll">
                  <table className="match-assignment-table">
                    <thead><tr><th>Tracklet</th><th>Global ID</th><th>Loại xe</th><th>Biển số</th><th>Điểm ghép</th><th>Phương thức</th></tr></thead>
                    <tbody>{selectedMatchRun.assignments.map((assignment) => (
                      <tr key={assignment.tracklet_id}>
                        <td>{assignment.tracklet_id}</td>
                        <td>{assignment.global_id || "—"}</td>
                        <td>{assignment.vehicle_type || "—"}</td>
                        <td>{assignment.plate_text || "Chưa nhận diện"}</td>
                        <td>{assignment.min_score == null ? "—" : Number(assignment.min_score).toFixed(2)}</td>
                        <td>{assignment.method || "—"}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div> : <div className="match-run-hint">Run này không có assignment để hiển thị.</div>}
              </div>}
            </section>
            <section className="match-review-section">
              <div className="panel-heading">
                <div><span className="panel-kicker">HUMAN-IN-THE-LOOP</span><h2>Cặp ứng viên cần duyệt</h2></div>
                <span className="count-chip">{candidates.length}</span>
              </div>
              {candidates.length ? <div className="table-scroll">
                <table className="candidate-review-table">
                  <thead><tr><th>Cặp tracklet</th><th>Crop</th><th>Điểm similarity</th><th>Khoảng cách thời gian</th><th>Trạng thái</th><th>Quyết định</th></tr></thead>
                  <tbody>{candidates.map((candidate) => (
                    <tr key={candidate.id}>
                      <td><strong>{candidate.tracklet_a}</strong><span className="table-subtext">{candidate.camera_a || "Camera A"}</span><strong>{candidate.tracklet_b}</strong><span className="table-subtext">{candidate.camera_b || "Camera B"}</span></td>
                      <td><div className="candidate-crops">
                        <div><EventImage path={candidate.crop_a} token={token} /><small>{candidate.global_id_a || "—"}</small></div>
                        <div><EventImage path={candidate.crop_b} token={token} /><small>{candidate.global_id_b || "—"}</small></div>
                      </div></td>
                      <td className="candidate-score">{candidate.score == null ? "—" : Number(candidate.score).toFixed(2)}</td>
                      <td>{candidate.gap_s == null ? "—" : `${Number(candidate.gap_s).toFixed(1)} giây`}</td>
                      <td><StatusBadge status={candidate.status} /><span className="table-subtext">{candidate.kind || ""}</span></td>
                      <td><div className="candidate-actions">
                        <button className="button button-primary button-small" disabled={decidingCandidateId !== null} onClick={async () => {
                          setDecidingCandidateId(candidate.id);
                          setBatchActionError("");
                          try { await onDecideCandidate(candidate.id, "same", activeBatch.batch_id); } catch (error) { setBatchActionError(error.message); } finally { setDecidingCandidateId(null); }
                        }} type="button">same</button>
                        <button className="button button-secondary button-small" disabled={decidingCandidateId !== null} onClick={async () => {
                          setDecidingCandidateId(candidate.id);
                          setBatchActionError("");
                          try { await onDecideCandidate(candidate.id, "different", activeBatch.batch_id); } catch (error) { setBatchActionError(error.message); } finally { setDecidingCandidateId(null); }
                        }} type="button">different</button>
                      </div></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div> : <EmptyState icon={CheckCircle2} title="Không còn cặp chờ duyệt" description="Các cặp ứng viên đang chờ xử lý sẽ hiển thị tại đây." />}
            </section>
          </section>
        )}
      </div>

    </>
  );
}

function EventsPage({ events, filters, onChangeFilters, onOpenBatch, onSearch, total, token }) {
  const cameraIds = useMemo(() => Array.from(new Set(events.map((event) => event.cam_id).filter(Boolean))), [events]);
  return (
    <>
      <PageHeading eyebrow="TÌM KIẾM & ĐỐI CHIẾU" title="Truy vết phương tiện" description="Tra cứu lịch sử xuất hiện theo biển số, camera, loại xe hoặc màu sắc." />
      <section className="panel filter-panel">
        <div className="panel-heading"><div><span className="panel-kicker">ĐIỀU KIỆN TÌM KIẾM</span><h2>Lọc sự kiện</h2></div><span className="soft-icon soft-icon-violet"><SlidersHorizontal size={17} /></span></div>
        <form className="filter-form" onSubmit={onSearch}>
          <label>Biển số<input onChange={(event) => onChangeFilters({ ...filters, plate_text: event.target.value })} placeholder="VD: 51A-123.45" value={filters.plate_text} /></label>
          <label>Mã camera<input list="event-camera-options" onChange={(event) => onChangeFilters({ ...filters, cam_id: event.target.value })} placeholder="Tất cả camera" value={filters.cam_id} /><datalist id="event-camera-options">{cameraIds.map((id) => <option key={id} value={id} />)}</datalist></label>
          <label>Loại phương tiện<select onChange={(event) => onChangeFilters({ ...filters, vehicle_type: event.target.value })} value={filters.vehicle_type}><option value="">Tất cả loại xe</option><option value="car">Ô tô</option><option value="motorcycle">Xe máy</option><option value="truck">Xe tải</option><option value="bus">Xe buýt</option></select></label>
          <label>Màu sắc<input onChange={(event) => onChangeFilters({ ...filters, color: event.target.value })} placeholder="VD: trắng" value={filters.color} /></label>
          <button className="button button-primary filter-submit" type="submit"><Search size={16} /> Tìm kiếm</button>
        </form>
      </section>

      <section className="panel results-panel">
        <div className="panel-heading">
          <div><span className="panel-kicker">KẾT QUẢ TRUY VẾT</span><h2>{formatCount(total)} sự kiện</h2></div>
          <button className="button button-secondary button-small" onClick={() => { onChangeFilters(initialFilters); onSearch(null, initialFilters); }}><Filter size={14} /> Xóa bộ lọc</button>
        </div>
        {events.length ? (
          <div className="table-scroll">
            <table className="event-table">
              <thead><tr><th>Phương tiện</th><th>Thông tin nhận diện</th><th>Camera / Vị trí</th><th>Thời gian ghi nhận</th><th>Độ tin cậy</th><th /></tr></thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.event_id}>
                    <td><div className="vehicle-cell"><EventImage path={event.image_path} token={token} /><span><strong>{event.plate_text || "Chưa nhận diện"}</strong><small>ID: {event.global_id || event.vehicle_id || "—"}</small></span></div></td>
                    <td><span className="type-label">{event.vehicle_type || "Phương tiện"}</span><span className="table-subtext">{event.color || "Chưa rõ màu"}</span></td>
                    <td><strong>{event.cam_name || event.cam_id || "—"}</strong><span className="table-subtext">{event.location || "Chưa cập nhật vị trí"}</span></td>
                    <td>{formatDate(event.timestamp)}</td>
                    <td><div className="confidence"><span>{event.confidence_score == null ? "—" : `${Math.round(event.confidence_score * 100)}%`}</span><i><b style={{ width: `${Math.min((event.confidence_score || 0) * 100, 100)}%` }} /></i></div></td>
                    <td><button className="icon-button tiny-icon" aria-label="Mở đợt video chứa sự kiện" disabled={!event.batch_id} onClick={() => onOpenBatch(event.batch_id)} title="Mở đợt để xem video"><MoreHorizontal size={17} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState icon={Search} title="Không tìm thấy sự kiện" description="Thử thay đổi điều kiện tìm kiếm hoặc xử lý thêm video." />}
      </section>
    </>
  );
}

function CamerasPage({ cameras, onCreate, user }) {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ cam_id: "", cam_name: "", location: "" });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await onCreate({ ...form, location: form.location || "Chưa cập nhật" });
      setForm({ cam_id: "", cam_name: "", location: "" });
      setShowForm(false);
    } catch (createError) {
      setError(createError.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="THIẾT BỊ & MẠNG LƯỚI"
        title="Quản lý camera"
        description="Danh sách camera ghi nhận phương tiện trong hệ thống."
        actions={<button className="button button-primary" disabled={user.role !== "admin"} onClick={() => setShowForm(true)}><Plus size={16} /> Thêm camera</button>}
      />
      <section className="panel camera-panel">
        <div className="panel-heading"><div><span className="panel-kicker">MẠNG LƯỚI CAMERA</span><h2>{cameras.length} camera</h2></div><span className="soft-icon"><Radio size={17} /></span></div>
        {cameras.length ? <div className="camera-grid">
          {cameras.map((camera) => (
            <article className="camera-card" key={camera.cam_id}>
              <div className="camera-preview"><div className="preview-grid" /><span className="camera-live"><i /> {camera.status === "active" ? "TRỰC TUYẾN" : "NGOẠI TUYẾN"}</span><Camera size={30} /></div>
              <div className="camera-card-body"><div className="camera-card-title"><div><strong>{camera.cam_name}</strong><span>{camera.cam_id}</span></div><StatusBadge status={camera.status} /></div><div className="camera-location"><Radio size={14} />{camera.location || "Chưa cập nhật vị trí"}</div></div>
            </article>
          ))}
        </div> : <EmptyState icon={Camera} title="Chưa có camera" description="Thêm camera để bắt đầu quản lý dữ liệu ghi nhận." />}
      </section>

      {showForm && (
        <Modal title="Thêm camera mới" onClose={() => setShowForm(false)}>
          <form className="modal-form" onSubmit={submit}>
            <p className="muted">Đăng ký camera để gắn dữ liệu video và sự kiện với vị trí thực tế.</p>
            <label>Mã camera<input autoFocus onChange={(event) => setForm({ ...form, cam_id: event.target.value })} placeholder="VD: CAM_01" required value={form.cam_id} /></label>
            <label>Tên camera<input onChange={(event) => setForm({ ...form, cam_name: event.target.value })} placeholder="VD: Cổng chính" required value={form.cam_name} /></label>
            <label>Vị trí<input onChange={(event) => setForm({ ...form, location: event.target.value })} placeholder="VD: Đường Nguyễn Huệ" value={form.location} /></label>
            {error && <div className="inline-error"><AlertCircle size={15} />{error}</div>}
            <div className="modal-actions"><button className="button button-secondary" onClick={() => setShowForm(false)} type="button">Hủy</button><button className="button button-primary" disabled={submitting} type="submit">{submitting ? "Đang lưu…" : "Thêm camera"}</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

function cameraPairKey(cameraA, cameraB) {
  return [cameraA, cameraB].sort().join("\u0000");
}

function draftTopologyRoutes(topology) {
  const overlappingPairs = new Set(
    (topology?.overlap || []).map(([cameraA, cameraB]) => cameraPairKey(cameraA, cameraB)),
  );
  return (topology?.routes || []).map((route) => ({
    from: route.from,
    to: route.to,
    min_s: route.min_s,
    max_s: route.max_s,
    allow_overlap: overlappingPairs.has(cameraPairKey(route.from, route.to)),
  }));
}

function CameraConfigurationPage({ batches, cameras }) {
  const [cameraId, setCameraId] = useState(cameras[0]?.cam_id || "");
  const [configs, setConfigs] = useState([]);
  const [configsLoading, setConfigsLoading] = useState(false);
  const [configError, setConfigError] = useState("");
  const [configNotice, setConfigNotice] = useState("");
  const [view, setView] = useState("unknown");
  const [savingConfig, setSavingConfig] = useState(false);
  const [activatingConfigId, setActivatingConfigId] = useState(null);
  const [sampleBatchId, setSampleBatchId] = useState("");
  const [sampleJobs, setSampleJobs] = useState([]);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState("");
  const [videoId, setVideoId] = useState("");
  const [frameUrl, setFrameUrl] = useState("");
  const [frameLoading, setFrameLoading] = useState(false);
  const [frameError, setFrameError] = useState("");
  const [frameDimensions, setFrameDimensions] = useState(null);
  const [roiPoints, setRoiPoints] = useState([]);
  const imageRef = useRef(null);
  const [siteId, setSiteId] = useState(
    () => cameras.find((camera) => camera.site_id)?.site_id || "",
  );
  const [topologies, setTopologies] = useState([]);
  const [topologyId, setTopologyId] = useState("");
  const [routes, setRoutes] = useState([]);
  const [topologyLoadedSiteId, setTopologyLoadedSiteId] = useState("");
  const [topologyLoading, setTopologyLoading] = useState(false);
  const [topologySaving, setTopologySaving] = useState(false);
  const [topologyError, setTopologyError] = useState("");
  const [topologyNotice, setTopologyNotice] = useState("");

  const sampleBatches = useMemo(
    () => batches.filter((batch) => Number(batch.uploaded_jobs || 0) > 0),
    [batches],
  );
  const cameraVideos = sampleJobs.filter((job) => job.camera_id === cameraId);

  useEffect(() => {
    if (!cameraId) {
      setConfigs([]);
      setConfigsLoading(false);
      return undefined;
    }
    let active = true;
    setConfigsLoading(true);
    setConfigError("");
    listCameraConfigs(cameraId)
      .then((result) => {
        if (active) setConfigs(result.data || []);
      })
      .catch((error) => {
        if (active) setConfigError(error.message);
      })
      .finally(() => {
        if (active) setConfigsLoading(false);
      });
    return () => { active = false; };
  }, [cameraId]);

  useEffect(() => {
    if (!sampleBatches.length) {
      setSampleBatchId("");
      setSampleJobs([]);
      setSampleLoading(false);
      return;
    }
    if (!sampleBatches.some((batch) => batch.batch_id === sampleBatchId)) {
      setSampleBatchId(sampleBatches[0].batch_id);
    }
  }, [sampleBatches, sampleBatchId]);

  useEffect(() => {
    if (!sampleBatchId) {
      setSampleJobs([]);
      setVideoId("");
      setSampleLoading(false);
      return undefined;
    }
    let active = true;
    setSampleLoading(true);
    setSampleError("");
    setVideoId("");
    request(`/api/v1/batches/${encodeURIComponent(sampleBatchId)}`)
      .then((batch) => {
        if (active) setSampleJobs(batch.jobs || []);
      })
      .catch((error) => {
        if (active) setSampleError(error.message);
      })
      .finally(() => {
        if (active) setSampleLoading(false);
      });
    return () => { active = false; };
  }, [sampleBatchId]);

  useEffect(() => {
    if (!videoId) {
      setFrameUrl("");
      setFrameDimensions(null);
      setRoiPoints([]);
      setFrameError("");
      setFrameLoading(false);
      return undefined;
    }
    let active = true;
    setFrameLoading(true);
    setFrameError("");
    setFrameUrl("");
    setFrameDimensions(null);
    setRoiPoints([]);
    getVideoFirstFrame(videoId)
      .then((url) => {
        if (active) setFrameUrl(url);
        else URL.revokeObjectURL(url);
      })
      .catch((error) => {
        if (!active) return;
        setFrameError(error.status === 404
          ? "Video gốc đã quá hạn lưu trữ 7 ngày hoặc không còn trên máy chủ. Hãy chọn video mẫu khác."
          : error.message);
      })
      .finally(() => {
        if (active) setFrameLoading(false);
      });
    return () => { active = false; };
  }, [videoId]);

  useEffect(() => {
    if (!frameUrl) return undefined;
    return () => URL.revokeObjectURL(frameUrl);
  }, [frameUrl]);

  const loadTopologies = useCallback(async (targetSiteId) => {
    const cleanSiteId = targetSiteId.trim();
    if (!cleanSiteId) {
      setTopologyError("Vui lòng nhập hoặc chọn site_id.");
      return;
    }
    setTopologyLoading(true);
    setTopologyError("");
    setTopologyNotice("");
    setTopologyLoadedSiteId("");
    try {
      const result = await listTopologies(cleanSiteId);
      const items = result.data || [];
      setTopologies(items);
      setTopologyLoadedSiteId(cleanSiteId);
      const selected = items.find((item) => item.is_active) || items[0] || null;
      setTopologyId(selected ? String(selected.id) : "");
      setRoutes(draftTopologyRoutes(selected));
      setTopologyNotice(items.length ? "Đã tải các phiên bản Topology." : "Site chưa có phiên bản Topology.");
    } catch (error) {
      setTopologyError(error.message);
    } finally {
      setTopologyLoading(false);
    }
  }, []);

  useEffect(() => {
    if (siteId) loadTopologies(siteId);
  }, []);

  const activeConfig = configs.find((config) => config.is_active);

  function addRoiPoint(event) {
    if (event.button !== 0 || !imageRef.current || !frameDimensions) return;
    const bounds = imageRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(
      frameDimensions.width,
      ((event.clientX - bounds.left) / bounds.width) * frameDimensions.width,
    ));
    const y = Math.max(0, Math.min(
      frameDimensions.height,
      ((event.clientY - bounds.top) / bounds.height) * frameDimensions.height,
    ));
    setRoiPoints((points) => [...points, [x, y]]);
  }

  async function saveRoiConfig() {
    if (!cameraId || !frameDimensions) {
      setConfigError("Chọn camera và tải ảnh khung hình mẫu trước khi lưu.");
      return;
    }
    if (roiPoints.length < 3) {
      setConfigError("ROI cần ít nhất 3 đỉnh.");
      return;
    }
    setSavingConfig(true);
    setConfigError("");
    setConfigNotice("");
    try {
      const result = await createCameraConfig(cameraId, {
        view,
        frame_width: frameDimensions.width,
        frame_height: frameDimensions.height,
        roi: roiPoints,
      });
      const refreshed = await listCameraConfigs(cameraId);
      setConfigs(refreshed.data || []);
      setConfigNotice(`Đã tạo phiên bản ROI v${result.config.version}; phiên bản mới được kích hoạt.`);
    } catch (error) {
      setConfigError(error.message);
    } finally {
      setSavingConfig(false);
    }
  }

  async function activateConfig(config) {
    setActivatingConfigId(config.id);
    setConfigError("");
    setConfigNotice("");
    try {
      const result = await activateCameraConfig(cameraId, config);
      const refreshed = await listCameraConfigs(cameraId);
      setConfigs(refreshed.data || []);
      setConfigNotice(`Đã tạo và kích hoạt phiên bản v${result.config.version} từ cấu hình v${config.version}.`);
    } catch (error) {
      setConfigError(error.message);
    } finally {
      setActivatingConfigId(null);
    }
  }

  function updateRoute(index, key, value) {
    setRoutes((current) => current.map((route, routeIndex) => (
      routeIndex === index ? { ...route, [key]: value } : route
    )));
  }

  function addRoute() {
    const from = cameras[0]?.cam_id || "";
    const to = cameras.find((camera) => camera.cam_id !== from)?.cam_id || "";
    setRoutes((current) => [...current, {
      from,
      to,
      min_s: 0,
      max_s: 120,
      allow_overlap: false,
    }]);
  }

  async function saveTopologyConfig() {
    if (!siteId.trim()) {
      setTopologyError("Vui lòng nhập hoặc chọn site_id.");
      return;
    }
    if (topologyLoadedSiteId !== siteId.trim()) {
      setTopologyError("Tải cấu hình cho site_id hiện tại trước khi lưu.");
      return;
    }
    const invalidRoute = routes.find((route) => (
      !route.from
      || !route.to
      || route.from === route.to
      || route.min_s === ""
      || route.max_s === ""
      || !Number.isFinite(Number(route.min_s))
      || !Number.isFinite(Number(route.max_s))
      || Number(route.min_s) > Number(route.max_s)
    ));
    if (invalidRoute) {
      setTopologyError("Kiểm tra từng tuyến: chọn hai camera khác nhau và đảm bảo min_s không lớn hơn max_s.");
      return;
    }
    const overlap = [];
    const seenPairs = new Set();
    routes.filter((route) => route.allow_overlap).forEach((route) => {
      const key = cameraPairKey(route.from, route.to);
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        overlap.push([route.from, route.to]);
      }
    });

    setTopologySaving(true);
    setTopologyError("");
    setTopologyNotice("");
    try {
      const result = await saveTopology(siteId.trim(), {
        routes: routes.map((route) => ({
          from: route.from,
          to: route.to,
          min_s: Number(route.min_s),
          max_s: Number(route.max_s),
        })),
        overlap,
      });
      await loadTopologies(siteId);
      setTopologyNotice(`Đã lưu và kích hoạt Topology v${result.topology.version}.`);
    } catch (error) {
      setTopologyError(error.message);
    } finally {
      setTopologySaving(false);
    }
  }

  const siteOptions = Array.from(new Set(cameras.map((camera) => camera.site_id).filter(Boolean)));

  return (
    <>
      <PageHeading
        eyebrow="QUẢN TRỊ HỆ THỐNG"
        title="Cấu hình Camera ROI & Topology"
        description="Vẽ ROI theo pixel ảnh gốc và quản lý các tuyến liên camera theo phiên bản."
      />
      <section className="panel roi-config-panel">
        <div className="panel-heading">
          <div><span className="panel-kicker">CAMERA_CONFIG_VERSIONS</span><h2>Cấu hình ROI đa giác</h2></div>
          <span className="soft-icon"><Camera size={17} /></span>
        </div>
        {configError && <div className="inline-error"><AlertCircle size={15} />{configError}</div>}
        {configNotice && <div className="config-success"><CheckCircle2 size={15} />{configNotice}</div>}
        <div className="roi-selector-grid">
          <label>Camera
            <select value={cameraId} onChange={(event) => {
              setCameraId(event.target.value);
              setVideoId("");
              setConfigs([]);
            }}>
              <option value="">Chọn camera…</option>
              {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name} · {camera.cam_id}</option>)}
            </select>
          </label>
          <label>Batch chứa video mẫu
            <select value={sampleBatchId} onChange={(event) => setSampleBatchId(event.target.value)}>
              <option value="">Chọn Batch…</option>
              {sampleBatches.map((batch) => <option key={batch.batch_id} value={batch.batch_id}>{batch.name || batch.batch_id}</option>)}
            </select>
          </label>
          <label>Video mẫu của camera
            <select disabled={!cameraId || sampleLoading} value={videoId} onChange={(event) => setVideoId(event.target.value)}>
              <option value="">{sampleLoading ? "Đang tải video…" : "Chọn video…"}
              </option>
              {cameraVideos.map((job) => <option key={job.video_id} value={job.video_id}>{job.video_id} · {job.camera_id}</option>)}
            </select>
          </label>
        </div>
        {sampleError && <div className="inline-error"><AlertCircle size={15} />{sampleError}</div>}
        {sampleBatchId && !sampleLoading && cameraId && cameraVideos.length === 0 && (
          <p className="muted roi-hint">Batch này chưa có video cho camera đã chọn.</p>
        )}
        {frameError && <div className="inline-error"><AlertCircle size={15} />{frameError}</div>}
        {frameLoading && <div className="admin-loading"><LoaderCircle className="spin" size={18} /> Đang tải khung hình đầu tiên…</div>}
        {frameUrl && <div className="roi-editor">
          <div className="roi-image-stage" onClick={addRoiPoint}>
            <img
              alt={`Khung hình đầu tiên của video ${videoId}`}
              onLoad={(event) => setFrameDimensions({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })}
              ref={imageRef}
              src={frameUrl}
            />
            {frameDimensions && <svg
              aria-label="ROI polygon editor"
              className="roi-overlay"
              preserveAspectRatio="none"
              viewBox={`0 0 ${frameDimensions.width} ${frameDimensions.height}`}
            >
              {roiPoints.length >= 3 && <polygon className="roi-polygon" points={roiPoints.map(([x, y]) => `${x},${y}`).join(" ")} />}
              {roiPoints.length === 2 && <polyline className="roi-polyline" points={roiPoints.map(([x, y]) => `${x},${y}`).join(" ")} />}
              {roiPoints.map(([x, y], index) => (
                <g key={`${x}-${y}-${index}`}>
                  <circle className="roi-point" cx={x} cy={y} r={Math.max(4, frameDimensions.width * 0.004)} />
                  <text className="roi-point-label" fontSize={Math.max(20, frameDimensions.width * 0.02)} x={x + frameDimensions.width * 0.008} y={y - frameDimensions.width * 0.008}>{index + 1}</text>
                </g>
              ))}
            </svg>}
          </div>
          {frameDimensions && <div className="roi-canvas-caption">
            Ảnh gốc {frameDimensions.width} × {frameDimensions.height}px · {roiPoints.length} đỉnh · Nhấn chuột trái trên ảnh để thêm đỉnh.
          </div>}
          <div className="roi-tools">
            <button className="button button-secondary button-small" disabled={!roiPoints.length} onClick={() => setRoiPoints((points) => points.slice(0, -1))} type="button">Hoàn tác điểm cuối</button>
            <button className="button button-secondary button-small" disabled={!roiPoints.length} onClick={() => setRoiPoints([])} type="button">Xóa đa giác</button>
            <label>Góc nhìn
              <select value={view} onChange={(event) => setView(event.target.value)}>
                <option value="unknown">Không xác định</option>
                <option value="front">Hướng trước</option>
                <option value="rear">Hướng sau</option>
              </select>
            </label>
            <button className="button button-primary button-small" disabled={savingConfig || roiPoints.length < 3 || !frameDimensions} onClick={saveRoiConfig} type="button">
              {savingConfig ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />} Lưu phiên bản ROI
            </button>
          </div>
          <p className="muted roi-hint">Backend tự tăng số phiên bản và kích hoạt phiên bản mới. Schema hiện không có tên phiên bản hoặc ngưỡng.</p>
        </div>}
        {!frameUrl && !frameLoading && !frameError && <div className="roi-empty-state">
          <Video size={24} /><span>Chọn camera, Batch và video mẫu để tải khung hình đầu tiên.</span>
        </div>}
        <section className="config-version-section">
          <div className="panel-heading">
            <div><span className="panel-kicker">LỊCH SỬ CẤU HÌNH</span><h2>Phiên bản camera {cameraId || ""}</h2></div>
            {activeConfig && <StatusBadge status="active" />}
          </div>
          {configsLoading ? <div className="admin-loading"><LoaderCircle className="spin" size={18} /> Đang tải phiên bản…</div> : configs.length ? (
            <div className="config-version-list">
              {configs.map((config) => (
                <article className="config-version-card" key={config.id}>
                  <div className="config-version-copy">
                    <strong>v{config.version}{config.is_active ? " · Đang kích hoạt" : ""}</strong>
                    <span>{config.view} · {config.frame_width} × {config.frame_height}px · {config.roi?.length || 0} đỉnh · {formatDate(config.created_at)}</span>
                  </div>
                  {!config.is_active && <button className="button button-secondary button-small" disabled={activatingConfigId !== null} onClick={() => activateConfig(config)} type="button">
                    {activatingConfigId === config.id ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}
                    Kích hoạt (tạo bản mới)
                  </button>}
                </article>
              ))}
            </div>
          ) : <EmptyState icon={Camera} title="Chưa có phiên bản cấu hình" description="Vẽ ROI trên một khung hình mẫu để tạo phiên bản đầu tiên." />}
          {configs.length > 0 && <p className="muted roi-hint">Chọn cấu hình cũ sẽ tạo một phiên bản mới chứa cùng dữ liệu và kích hoạt phiên bản mới nhất (Backend không có endpoint kích hoạt bản cũ trực tiếp).</p>}
        </section>
      </section>

      <section className="panel topology-panel">
        <div className="panel-heading">
          <div><span className="panel-kicker">TOPOLOGY_VERSIONS</span><h2>Tuyến đường & vùng camera chồng lấn</h2></div>
          <span className="soft-icon soft-icon-violet"><SlidersHorizontal size={17} /></span>
        </div>
        {topologyError && <div className="inline-error"><AlertCircle size={15} />{topologyError}</div>}
        {topologyNotice && <div className="config-success"><CheckCircle2 size={15} />{topologyNotice}</div>}
        <div className="topology-site-row">
          <label>Site ID
            <input list="topology-site-options" onChange={(event) => setSiteId(event.target.value)} placeholder="Nhập hoặc chọn site_id" value={siteId} />
            <datalist id="topology-site-options">{siteOptions.map((option) => <option key={option} value={option} />)}</datalist>
          </label>
          <button className="button button-secondary" disabled={!siteId.trim() || topologyLoading} onClick={() => loadTopologies(siteId)} type="button">
            {topologyLoading ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />} Tải cấu hình
          </button>
          {topologies.length > 0 && <label>Phiên bản đã lưu
            <select value={topologyId} onChange={(event) => {
              setTopologyId(event.target.value);
              const selected = topologies.find((item) => String(item.id) === event.target.value);
              setRoutes(draftTopologyRoutes(selected));
              setTopologyNotice("");
            }}>
              {topologies.map((item) => <option key={item.id} value={item.id}>v{item.version}{item.is_active ? " · active" : ""}</option>)}
            </select>
          </label>}
        </div>
        <p className="muted topology-schema-note">Backend lưu tuyến bằng `from`, `to`, `min_s`, `max_s`; checkbox `allow_overlap` được chuyển thành cặp camera trong mảng `overlap`. Không có nhãn tuyến riêng; lưu sẽ tạo phiên bản Topology mới và kích hoạt bản đó.</p>
        {routes.length > 0 ? <div className="topology-route-list">
          {routes.map((route, index) => (
            <article className="topology-route-card" key={`${index}-${route.from}-${route.to}`}>
              <div className="topology-route-heading"><strong>Tuyến {index + 1}</strong><button aria-label={`Xóa tuyến ${index + 1}`} className="icon-button danger-icon" onClick={() => setRoutes((current) => current.filter((_, routeIndex) => routeIndex !== index))} type="button"><Trash2 size={15} /></button></div>
              <div className="topology-route-fields">
                <label>Camera nguồn
                  <select value={route.from} onChange={(event) => updateRoute(index, "from", event.target.value)}>
                    <option value="">Chọn camera…</option>
                    {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name} · {camera.cam_id}</option>)}
                  </select>
                </label>
                <ArrowRight className="topology-route-arrow" size={16} />
                <label>Camera đích
                  <select value={route.to} onChange={(event) => updateRoute(index, "to", event.target.value)}>
                    <option value="">Chọn camera…</option>
                    {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name} · {camera.cam_id}</option>)}
                  </select>
                </label>
                <label>Thời gian tối thiểu (giây)
                  <input min="-86400" onChange={(event) => updateRoute(index, "min_s", event.target.value)} required step="any" type="number" value={route.min_s} />
                </label>
                <label>Thời gian tối đa (giây)
                  <input min="0" onChange={(event) => updateRoute(index, "max_s", event.target.value)} required step="any" type="number" value={route.max_s} />
                </label>
                <label className="overlap-control">
                  <input checked={Boolean(route.allow_overlap)} onChange={(event) => updateRoute(index, "allow_overlap", event.target.checked)} type="checkbox" />
                  <span>allow_overlap (cùng lúc nhìn thấy)</span>
                </label>
              </div>
            </article>
          ))}
        </div> : <EmptyState icon={ArrowRight} title="Chưa có tuyến" description="Thêm tuyến nối hai camera để bắt đầu cấu hình." />}
        <div className="topology-actions">
          <button className="button button-secondary" onClick={addRoute} type="button"><Plus size={15} /> Thêm tuyến</button>
          <button className="button button-primary" disabled={topologySaving || !siteId.trim() || topologyLoadedSiteId !== siteId.trim()} onClick={saveTopologyConfig} type="button">
            {topologySaving ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Lưu cấu hình Topology
          </button>
        </div>
      </section>
    </>
  );
}

function EventRow({ event, token }) {
  return (
    <div className="event-row">
      <EventImage path={event.image_path} token={token} />
      <div className="event-row-main"><strong>{event.plate_text || "Chưa nhận diện biển số"}</strong><span>{event.vehicle_type || "Phương tiện"} · {event.color || "Chưa rõ màu"}</span></div>
      <div className="event-row-camera"><strong>{event.cam_name || event.cam_id || "Camera"}</strong><span>{formatDate(event.timestamp)}</span></div>
      <span className="event-confidence">{event.confidence_score == null ? "—" : `${Math.round(event.confidence_score * 100)}%`}</span>
    </div>
  );
}

function AdminRoute({ children, onRedirect, user }) {
  const isAdmin = user.role === "admin";
  useEffect(() => {
    if (!isAdmin) onRedirect();
  }, [isAdmin, onRedirect]);
  return isAdmin ? children : null;
}

function UsersPage({ onNotify }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("user");
  const [creating, setCreating] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await request("/api/v1/users");
      setUsers(result.data || []);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadUsers(); }, [loadUsers]);

  async function createUser(event) {
    event.preventDefault();
    setCreating(true);
    setError("");
    try {
      await request("/api/v1/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(),
          full_name: fullName.trim() || undefined,
          password,
          role,
        }),
      });
      setUsername("");
      setFullName("");
      setPassword("");
      setRole("user");
      onNotify("Tài khoản người dùng đã được tạo.");
      await loadUsers();
    } catch (createError) {
      setError(createError.message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <PageHeading eyebrow="QUẢN TRỊ HỆ THỐNG" title="Quản lý người dùng" description="Tạo tài khoản và kiểm tra vai trò, trạng thái truy cập." />
      {error && <div className="global-error"><AlertCircle size={17} />{error}</div>}
      <div className="admin-layout">
        <section className="panel">
          <div className="panel-heading"><div><span className="panel-kicker">TÀI KHOẢN</span><h2>Danh sách người dùng</h2></div><button className="icon-button" onClick={loadUsers} title="Tải lại"><RefreshCw size={16} /></button></div>
          {loading ? <div className="admin-loading"><LoaderCircle className="spin" size={18} /> Đang tải…</div> : users.length ? (
            <div className="table-scroll"><table><thead><tr><th>Tên đăng nhập</th><th>Họ tên</th><th>Vai trò</th><th>Trạng thái</th><th>Ngày tạo</th></tr></thead>
              <tbody>{users.map((item) => <tr key={item.id}><td>{item.username}</td><td>{item.full_name || "—"}</td><td>{item.role === "admin" ? "Quản trị viên" : "Người dùng"}</td><td><StatusBadge status={item.is_active ? "active" : "failed"} /></td><td>{formatDate(item.created_at)}</td></tr>)}</tbody>
            </table></div>
          ) : <EmptyState icon={UserPlus} title="Chưa có tài khoản" description="Tạo người dùng đầu tiên bằng biểu mẫu bên cạnh." />}
        </section>
        <form className="panel admin-form" onSubmit={createUser}>
          <div className="panel-heading"><div><span className="panel-kicker">TẠO TÀI KHOẢN</span><h2>Người dùng mới</h2></div><span className="soft-icon"><UserPlus size={17} /></span></div>
          <label>Tên đăng nhập<input autoComplete="off" minLength="3" onChange={(event) => setUsername(event.target.value)} required value={username} /></label>
          <label>Họ tên<input onChange={(event) => setFullName(event.target.value)} value={fullName} /></label>
          <label>Mật khẩu<input autoComplete="new-password" minLength="6" onChange={(event) => setPassword(event.target.value)} required type="password" value={password} /></label>
          <label>Vai trò<select onChange={(event) => setRole(event.target.value)} value={role}><option value="user">Người dùng</option><option value="admin">Quản trị viên</option></select></label>
          <button className="button button-primary" disabled={creating} type="submit">{creating ? "Đang tạo…" : "Tạo tài khoản"}</button>
        </form>
      </div>
    </>
  );
}

function AuditPage() {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await request("/api/v1/audit-logs?limit=100");
      setLogs(result.data || []);
      setTotal(result.total || 0);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadLogs(); }, [loadLogs]);

  return (
    <>
      <PageHeading eyebrow="QUẢN TRỊ HỆ THỐNG" title="Audit Logs" description="Nhật ký hoạt động và thay đổi trong hệ thống." />
      {error && <div className="global-error"><AlertCircle size={17} />{error}</div>}
      <section className="panel">
        <div className="panel-heading"><div><span className="panel-kicker">NHẬT KÝ KIỂM TOÁN</span><h2>{formatCount(total)} hoạt động</h2></div><button className="icon-button" onClick={loadLogs} title="Tải lại"><RefreshCw size={16} /></button></div>
        {loading ? <div className="admin-loading"><LoaderCircle className="spin" size={18} /> Đang tải…</div> : logs.length ? (
          <div className="table-scroll"><table><thead><tr><th>Thời gian</th><th>Người dùng</th><th>Hành động</th><th>Đối tượng</th><th>Chi tiết</th><th>IP</th></tr></thead>
            <tbody>{logs.map((log) => <tr key={log.id}><td>{formatDate(log.created_at)}</td><td>{log.username || "—"}</td><td><strong>{log.action}</strong></td><td>{[log.target_type, log.target_id].filter(Boolean).join(" · ") || "—"}</td><td className="audit-detail">{log.detail ? JSON.stringify(log.detail) : "—"}</td><td>{log.ip_address || "—"}</td></tr>)}</tbody>
          </table></div>
        ) : <EmptyState icon={ClipboardList} title="Chưa có audit log" description="Nhật ký hoạt động sẽ hiển thị tại đây." />}
      </section>
    </>
  );
}

function EmptyState({ icon: Icon, title, description }) {
  return <div className="empty-state"><div><Icon size={21} /></div><strong>{title}</strong><p>{description}</p></div>;
}

function Modal({ children, onClose, title }) {
  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section aria-labelledby="modal-title" aria-modal="true" className="modal" role="dialog">
        <div className="modal-heading"><h2 id="modal-title">{title}</h2><button aria-label="Đóng" className="icon-button" onClick={onClose}><X size={18} /></button></div>
        {children}
      </section>
    </div>
  );
}

export default App;

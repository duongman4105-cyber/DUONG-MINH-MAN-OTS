import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Bell,
  Camera,
  CheckCircle2,
  CheckSquare,
  Cpu,
  FileText,
  FileVideo2,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  ShieldCheck,
  Sliders,
  UserPlus,
  Video,
  X,
} from "lucide-react";
import {
  API_BASE,
  changePassword,
  getHealth,
  getJourney,
  extendedApi,
  preview,
  listReports,
  submitReport,
  reviewReport,
  getMe,
  getOverviewStats,
  getVideoStreamUrl,
  getWorkerStatus,
  listAllBatches,
  listCameras,
  getJourneyOverview,
  loginRequest,
  resolveApiUrl,
  splitJourney,
  searchEventsApi,
  TOKEN_KEY,
  triggerKaggle,
  USER_KEY,
} from "./api.js";
import Logo from "./components/Logo.jsx";
import { ConfirmDialog, Modal, RoleGate, Toast, VideoModal } from "./components/SharedUI.jsx";
import { getRangeBounds } from "./lib/format.js";
import { ROLE_LABELS } from "./lib/labels.js";
import { ModelsPage, QualityPage, SettingsPage, UsersPage } from "./pages/AdminPages.jsx";
import BatchesPage from "./pages/BatchesPage.jsx";
import CamerasPage from "./pages/CamerasPage.jsx";
import EventsPage from "./pages/EventsPage.jsx";
import JourneyPage from "./pages/JourneyPage.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import MainOverviewPage from "./pages/MainOverviewPage.jsx";
import MyReportsPage from "./pages/MyReportsPage.jsx";
import ReviewPage from "./pages/ReviewPage.jsx";
import SearchPage from "./pages/SearchPage.jsx";
import UserHomePage from "./pages/UserHomePage.jsx";
import VideosPage from "./pages/VideosPage.jsx";

const ADMIN_NAV = [
  { id: "main", label: "Tổng quan quản trị", short: "Tổng quan", icon: LayoutDashboard },
  { id: "batches", label: "Đợt video", icon: FileVideo2 },
  { id: "search", label: "Tìm xe", icon: Search },
  { id: "videos", label: "Xem video", icon: Video },
  { id: "events", label: "Nhật ký sự kiện", short: "Nhật ký", icon: FileText },
  { id: "review", label: "Duyệt ghép", icon: CheckSquare, badgeKey: "candidates" },
  { id: "my-reports", label: "Báo cáo ghép sai", short: "Báo cáo", icon: AlertCircle, badgeKey: "reports" },
  { id: "cameras", label: "Camera và đường đi", short: "Camera", icon: Camera },
  { id: "models", label: "Mô hình nhận diện", short: "Mô hình", icon: Cpu },
  { id: "settings", label: "Cài đặt xử lý", short: "Cài đặt", icon: Sliders },
  { id: "quality", label: "Chất lượng hệ thống", short: "Chất lượng", icon: BarChart3 },
  { id: "users", label: "Người dùng & lịch sử thao tác", short: "Người dùng", icon: UserPlus },
];

const USER_NAV = [
  { id: "user-home", label: "Tổng quan tra cứu", short: "Tổng quan", icon: LayoutDashboard },
  { id: "search", label: "Tìm xe", icon: Search },
  { id: "videos", label: "Xem video", icon: Video },
  { id: "events", label: "Nhật ký sự kiện", short: "Nhật ký", icon: FileText },
  { id: "my-reports", label: "Báo cáo của tôi", short: "Báo cáo", icon: AlertCircle, badgeKey: "reports" },
];

const ADMIN_ONLY_IDS = new Set(["main", "batches", "review", "cameras", "models", "settings", "quality", "users"]);
const ACTIVE_PAGE_KEY = "mtmct_active_page";
const ACTIVE_BATCH_KEY = "mtmct_active_batch";
const NAVIGABLE_PAGE_IDS = new Set([...ADMIN_NAV, ...USER_NAV].map(({ id }) => id));
const SETTINGS_KEY = "g310_match_settings";
const KAGGLE_COOLDOWN_MS = 180_000;

function formatCooldown(seconds) {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const remainder = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

// "Sẵn sàng" / "Đang khởi động" / "Đang tắt", or "—" before the first poll.
function workerState(workerStatus, triggering) {
  if (workerStatus?.online) return { label: "Sẵn sàng", tone: "online" };
  if (triggering || workerStatus?.kaggle_state === "waiting_kaggle") return { label: "Đang khởi động", tone: "starting" };
  if (!workerStatus) return { label: "—", tone: "unknown" };
  return { label: "Đang tắt", tone: "off" };
}

function WorkerMonitorCard({ workerStatus, triggering, onTrigger }) {
  const [now, setNow] = useState(() => Date.now());
  const triggeredAt = Date.parse(workerStatus?.triggered_at || "");
  const cooldownUntil = triggeredAt + KAGGLE_COOLDOWN_MS;
  const cooldownRemaining = Number.isFinite(triggeredAt)
    ? Math.max(0, Math.ceil((cooldownUntil - now) / 1000))
    : 0;

  useEffect(() => {
    setNow(Date.now());
    if (!Number.isFinite(triggeredAt) || cooldownUntil <= Date.now()) return undefined;

    const intervalId = window.setInterval(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (currentTime >= cooldownUntil) window.clearInterval(intervalId);
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [workerStatus?.triggered_at]);

  return (
    <section className="worker-monitor-card">
      <div className="worker-monitor-heading">
        <strong>Máy xử lý</strong>
        <span className={`worker-state worker-${workerState(workerStatus, triggering).tone}`}>
          <i />
          {workerState(workerStatus, triggering).label}
        </span>
      </div>
      {(triggering || workerStatus?.kaggle_error) && (
        <div className="worker-monitor-detail">
          {triggering ? "Đang gửi yêu cầu kích hoạt Kaggle..." : workerStatus.kaggle_error}
        </div>
      )}
      {cooldownRemaining > 0 && (
        <div aria-label="Thời gian còn lại đến khi có thể kích hoạt Kaggle" className="worker-cooldown" role="timer">
          Có thể kích hoạt lại sau <strong>{formatCooldown(cooldownRemaining)}</strong>
        </div>
      )}
      <button
        className="worker-trigger-button"
        disabled={triggering || Boolean(workerStatus?.online) || cooldownRemaining > 0}
        onClick={onTrigger}
        type="button"
      >
        {triggering
          ? "Đang kích hoạt Kaggle..."
          : workerStatus?.online
            ? "Máy xử lý đang sẵn sàng"
            : cooldownRemaining > 0
              ? `Chờ kích hoạt lại · ${formatCooldown(cooldownRemaining)}`
              : "Kích hoạt Kaggle"}
      </button>
    </section>
  );
}

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY) || "");
  const [user, setUser] = useState(null);
  const [welcomeUser, setWelcomeUser] = useState(null);
  const [booting, setBooting] = useState(() => Boolean(localStorage.getItem(TOKEN_KEY)));
  const [authNotice, setAuthNotice] = useState("");
  const [page, setPage] = useState(() => sessionStorage.getItem(ACTIVE_PAGE_KEY) || "main");

  // Shared global data
  const [healthInfo, setHealthInfo] = useState(null);
  const [apiConnected, setApiConnected] = useState(null);
  const [overviewStats, setOverviewStats] = useState(null);
  const [targetBatchId, setTargetBatchId] = useState(() => sessionStorage.getItem(ACTIVE_BATCH_KEY) || "");
  const [batches, setBatches] = useState([]);
  const [cameras, setCameras] = useState([]);
  const [events, setEvents] = useState([]);
  const [tracks, setTracks] = useState([]);
  const [loadingData, setLoadingData] = useState(false);
  const [isDataPending, startDataTransition] = useTransition();
  const [dataError, setDataError] = useState("");
  const [workerStatus, setWorkerStatus] = useState(null);
  const [kaggleTriggering, setKaggleTriggering] = useState(false);

  // Filters & active selections
  const [rangeKey, setRangeKey] = useState("30d");
  const [quickPlate, setQuickPlate] = useState("");
  const [searchSeedPlate, setSearchSeedPlate] = useState("");
  const [selectedTrack, setSelectedTrack] = useState(null);

  // Processing defaults for this browser
  const [matchSettings, setMatchSettings] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
      if (saved) return saved;
    } catch {}
    return {
      mode: "hybrid",
      type_mode: "coarse",
      max_gap_s: 30,
      mutual_enabled: true,
      plate_enabled: false,
      same_view_thr_auto: 0.5,
      same_view_thr_candidate: 0.4,
      cross_view_thr_auto: 0.55,
      cross_view_thr_candidate: 0.45,
    };
  });

  const [reportList, setReportList] = useState(null);
  const [reportVersion, setReportVersion] = useState(0);
  const reports = reportList?.token === token ? reportList.data : [];
  const [journeyBack, setJourneyBack] = useState("search");

  useEffect(() => {
    if (!extendedApi || !token) {
      setReportList(null);
      return;
    }
    let active = true;
    listReports(token)
      .then((data) => { if (active) setReportList({ token, data }); })
      .catch((err) => { if (active) setReportList({ token, data: [], error: err.message }); });
    return () => { active = false; };
  }, [token, page, reportVersion, overviewStats]);

  // UI overlays
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [confirmDlg, setConfirmDlg] = useState(null);
  const [videoModal, setVideoModal] = useState(null);
  const toastTimer = useRef(null);
  const loadRequestId = useRef(0);
  const workerStatusRequestId = useRef(0);

  const notify = useCallback((msg, error = false, undo = null) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ msg, error, undo });
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    if (!welcomeUser) return undefined;
    const timer = window.setTimeout(() => setWelcomeUser(null), 4000);
    return () => window.clearTimeout(timer);
  }, [welcomeUser]);

  useEffect(() => {
    if (user && page !== "journey") sessionStorage.setItem(ACTIVE_PAGE_KEY, page);
  }, [page, user]);

  const loadData = useCallback(async (
    authToken = token,
    activeRange = rangeKey,
  ) => {
    if (!authToken) return;
    const requestId = ++loadRequestId.current;
    setLoadingData(true);
    setDataError("");
    const bounds = getRangeBounds(activeRange);
    try {
      const [hRes, sRes, bRes, cRes, eRes, tRes] = await Promise.all([
        getHealth().catch(() => null),
        getOverviewStats(authToken),
        listAllBatches(authToken),
        listCameras(authToken),
        searchEventsApi({ limit: 50, offset: 0, sort: "desc", ...bounds }, authToken),
        getJourneyOverview(bounds, authToken),
      ]);
      if (requestId !== loadRequestId.current) return;
      startDataTransition(() => {
        setHealthInfo(hRes);
        setOverviewStats({ ...sRes, ...tRes.counts });
        setBatches(bRes.data || []);
        setCameras(cRes.data || []);
        setEvents(eRes.data || []);
        setTracks(tRes.tracks);
        setApiConnected(true);
      });
    } catch (err) {
      if (requestId !== loadRequestId.current) return;
      setApiConnected(false);
      setDataError(err.message);
    } finally {
      if (requestId === loadRequestId.current) setLoadingData(false);
    }
  }, [token, rangeKey]);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return;
    }
    let mounted = true;
    getMe(token)
      .then((me) => {
        if (!mounted) return;
        setUser(me);
        const savedPage = sessionStorage.getItem(ACTIVE_PAGE_KEY);
        const canRestorePage = NAVIGABLE_PAGE_IDS.has(savedPage)
          && (!ADMIN_ONLY_IDS.has(savedPage) || me.role === "admin");
        setPage(canRestorePage ? savedPage : me.role === "admin" ? "main" : "user-home");
        localStorage.setItem(USER_KEY, JSON.stringify(me));
        loadData(token, rangeKey);
      })
      .catch(() => {
        if (!mounted) return;
        setToken("");
        setUser(null);
        setWelcomeUser(null);
      })
      .finally(() => {
        if (mounted) setBooting(false);
      });
    return () => { mounted = false; };
  }, [token]);

  useEffect(() => {
    const syncSession = (event) => {
      if (event.key === TOKEN_KEY && event.newValue !== token) window.location.reload();
    };
    window.addEventListener("storage", syncSession);
    return () => window.removeEventListener("storage", syncSession);
  }, [token]);

  useEffect(() => {
    const onExpired = () => {
      logout();
      setWelcomeUser(null);
      setAuthNotice("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
    };
    const onForbidden = () => notify("Bạn không có quyền thực hiện thao tác quản trị này.", true);
    window.addEventListener("auth:expired", onExpired);
    window.addEventListener("api:forbidden", onForbidden);
    return () => {
      window.removeEventListener("auth:expired", onExpired);
      window.removeEventListener("api:forbidden", onForbidden);
    };
  }, [notify]);

  useEffect(() => {
    if (!token || user?.role !== "admin") {
      setWorkerStatus(null);
      return undefined;
    }
    let active = true;
    const poll = () => {
      const requestId = ++workerStatusRequestId.current;
      getWorkerStatus()
        .then((s) => {
          if (active && requestId === workerStatusRequestId.current) setWorkerStatus(s);
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 12000);
    return () => { active = false; window.clearInterval(id); };
  }, [token, user]);

  async function handleLogin(username, password) {
    const res = await loginRequest(username, password);
    localStorage.setItem(TOKEN_KEY, res.access_token);
    const me = await getMe(res.access_token);
    localStorage.setItem(USER_KEY, JSON.stringify(me));
    setUser(me);
    setPage(me.role === "admin" ? "main" : "user-home");
    setWelcomeUser(me);
    setAuthNotice("");
    setToken(res.access_token);
  }

  function logout() {
    loadRequestId.current += 1;
    setLoadingData(false);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    setToken("");
    setUser(null);
    setReportList(null);
    setJourneyBack("search");
    setTargetBatchId("");
    sessionStorage.removeItem(ACTIVE_PAGE_KEY);
    sessionStorage.removeItem(ACTIVE_BATCH_KEY);
    setOverviewStats(null);
    setBatches([]);
    setCameras([]);
    setEvents([]);
    setTracks([]);
    setSelectedTrack(null);
    setVideoModal(null);
    setQuickPlate("");
    setSearchSeedPlate("");
    setNotifOpen(false);
    setProfileOpen(false);
    setMobileNavOpen(false);
    setPwOpen(false);
    setConfirmDlg(null);
    setToast(null);
  }

  async function openVideoModal(videoId, startAt = 0) {
    setVideoModal({ videoId, startAt, sourceUrl: "", error: "" });
    try {
      const res = await getVideoStreamUrl(videoId);
      const fullUrl = resolveApiUrl(res.stream_url);
      setVideoModal({ videoId, startAt, sourceUrl: fullUrl, error: "" });
    } catch (err) {
      setVideoModal({ videoId, startAt, sourceUrl: "", error: err.message });
    }
  }

  function navigateTo(target, batchId = "") {
    setTargetBatchId(batchId);
    if (batchId) sessionStorage.setItem(ACTIVE_BATCH_KEY, batchId);
    if (ADMIN_ONLY_IDS.has(target) && user?.role !== "admin") {
      setPage(target);
      return;
    }
    setPage(target);
    setMobileNavOpen(false);
    setNotifOpen(false);
    if (target === "search") setJourneyBack("search");
  }

  function handleChangeRange(nextKey) {
    setRangeKey(nextKey);
    loadData(token, nextKey);
  }

  async function handleSplitJourney(track, ev) {
    const other = track.events.find((x) => x.vehicle_id && x.vehicle_id !== ev?.vehicle_id);
    if (!track.batch_id || !track.global_id || !other || !ev?.vehicle_id) {
      notify("Cần ít nhất 2 camera trong cùng đợt để tách.", true);
      return;
    }
    setConfirmDlg({
      title: `Tách ${ev.cam_id} khỏi hành trình này?`,
      body: "Hệ thống sẽ ghi nhận quyết định Khác xe (different) giữa tracklet này với phần còn lại của hành trình.",
      ok: "Xác nhận tách",
      danger: true,
      onOk: async () => {
        setConfirmDlg(null);
        try {
          await splitJourney(track.batch_id, {
            global_id: track.global_id,
            event_id: ev.event_id,
            event_ids: track.events.map((item) => item.event_id),
          });
          notify(`Đã ghi nhận tách ${ev.cam_id}. Bấm 'Áp dụng & ghép lại' để cập nhật hành trình.`);
          navigateTo("review", track.batch_id);
        } catch (err) {
          notify(err.message, true);
        }
      },
    });
  }

  async function handleReportWrong(track, ev) {
    try {
      await submitReport(ev.event_id, token);
      setReportVersion((n) => n + 1);
      notify("Đã gửi báo cáo ghép sai cho Quản trị viên xem xét.");
    } catch (err) {
      notify(err.message, true);
    }
  }

  async function handleReviewReport(id, status) {
    try {
      await reviewReport(id, status, token);
      setReportVersion((n) => n + 1);
      notify("Đã cập nhật trạng thái báo cáo.");
    } catch (err) {
      notify(err.message, true);
    }
  }

  async function openEventJourney(ev) {
    try {
      const track = await getJourney(ev, token);
      if (localStorage.getItem(TOKEN_KEY) !== token) return;
      if (!track) throw new Error("Không còn dữ liệu hành trình.");
      setSelectedTrack({ ...track, focusEventId: ev.event_id });
      setJourneyBack(page);
      navigateTo("journey");
    } catch (err) {
      notify(err.message, true);
    }
  }

  if (booting) {
    return (
      <main className="boot-screen">
        <LoaderCircle className="spin" size={26} /> Đang kiểm tra phiên đăng nhập…
      </main>
    );
  }

  if (!token || !user) {
    return <LoginPage message={authNotice} onLogin={handleLogin} />;
  }
  const isAdmin = user.role === "admin";
  const navList = (isAdmin ? ADMIN_NAV : USER_NAV).filter((item) => extendedApi || item.id !== "my-reports");
  const currentNav = navList.find((n) => n.id === page) || (page === "journey" ? { label: "Hành trình xe", short: "Hành trình" } : { label: "Tổng quan" });
  const pendingCandidates = Number(overviewStats?.pending_candidates ?? 0);

  const notifications = [
    ...(isAdmin && pendingCandidates > 0 ? [{ key: "cand", title: `${pendingCandidates} cặp xe đang chờ duyệt ghép`, target: "review" }] : []),
    ...(isAdmin && Number(overviewStats?.failed_jobs || 0) > 0 ? [{ key: "fail", title: `${overviewStats.failed_jobs} video xử lý lỗi`, target: "batches" }] : []),
    ...(isAdmin ? [{ key: "wk", title: `Máy xử lý: ${workerState(workerStatus, kaggleTriggering).label}`, target: "batches" }] : []),
  ];

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <Logo variant="sidebar" />
          <button aria-label="Đóng menu" className="icon-button mobile-close" onClick={() => setMobileNavOpen(false)} type="button">
            <X size={18} />
          </button>
        </div>

        <div className="sidebar-scroll-area">
          <nav className="side-nav">
            {navList.map(({ id, label, icon: Icon, badgeKey }) => {
              const badgeVal = badgeKey === "candidates"
                  ? pendingCandidates
                  : badgeKey === "reports"
                    ? reports.filter((r) => r.status === "wait").length
                    : 0;
              return (
                <button
                  className={`nav-item ${page === id ? "nav-item-active" : ""}`}
                  key={id}
                  onClick={() => navigateTo(id)}
                  type="button"
                >
                  <Icon size={17} />
                  <span>{label}</span>
                  {badgeVal > 0 && (
                    <span
                      className={`nav-count ${badgeKey === "candidates" ? "nav-count-warn" : ""}`}
                      title={badgeKey === "candidates" ? "Tổng số cặp chờ duyệt ở mọi đợt" : undefined}
                    >
                      {badgeVal}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="system-card">
            <div className="system-card-top">
              <span className={`live-dot ${apiConnected === false ? "live-dot-error" : ""}`} />
              <span>{apiConnected === false ? "Mất kết nối máy chủ" : "Hệ thống hoạt động"}</span>
              <button aria-label="Làm mới dữ liệu" className="system-refresh" disabled={loadingData || isDataPending} onClick={() => loadData(token, rangeKey)} title="Làm mới dữ liệu" type="button">
                <RefreshCw className={`refresh-icon ${loadingData || isDataPending ? "spin" : ""}`} size={12} />
              </button>
            </div>
            {isAdmin && (
              <div className="system-card-caption">
                {healthInfo?.version ? `API v${healthInfo.version} · ` : "API · "}
                {API_BASE ? API_BASE.replace(/^https?:\/\//, "") : window.location.host}
              </div>
            )}
          </div>

          {isAdmin && (
            <WorkerMonitorCard
              onTrigger={() => {
                setConfirmDlg({
                  title: "Kích hoạt máy xử lý Kaggle?",
                  body: "Khởi động máy xử lý trên Kaggle để xử lý các đợt video đang chờ.",
                  ok: "Kích hoạt Kaggle",
                  onOk: async () => {
                    setConfirmDlg(null);
                    setKaggleTriggering(true);
                    try {
                      const result = await triggerKaggle();
                      workerStatusRequestId.current += 1;
                      setWorkerStatus((current) => ({
                        ...(current || {}),
                        online: false,
                        kaggle_state: result.kaggle_state,
                        triggered_at: result.triggered_at,
                        kaggle_error: null,
                      }));
                      notify("Đã gửi lệnh kích hoạt Kaggle.");
                    } catch (err) {
                      workerStatusRequestId.current += 1;
                      notify(err.message, true);
                    } finally {
                      setKaggleTriggering(false);
                    }
                  },
                });
              }}
              triggering={kaggleTriggering}
              workerStatus={workerStatus}
            />
          )}
        </div>

        <div className="sidebar-footer">
          <div className="avatar">{(user.full_name || user.username || "U").slice(0, 1).toUpperCase()}</div>
          <div className="profile-copy">
            <strong>{user.full_name || user.username}</strong>
            <span>{ROLE_LABELS[user.role] || user.role}</span>
          </div>
          <button aria-label="Đăng xuất" className="icon-button logout-button" onClick={logout} title="Đăng xuất" type="button">
            <LogOut size={16} />
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button aria-label="Mở menu" className="icon-button mobile-menu" onClick={() => setMobileNavOpen(true)} type="button">
              <Menu size={19} />
            </button>
            <div className="breadcrumb">
              <span className="crumb-root">G3.10</span>
              <ArrowRight className="crumb-root" size={13} />
              <strong className="crumb-full">{currentNav.label}</strong>
              <strong className="crumb-short">{currentNav.short || currentNav.label}</strong>
            </div>
          </div>

          <div className="topbar-actions">
            <span className="server-state" title={apiConnected === false ? "Mất kết nối máy chủ" : "Máy chủ trực tuyến"}>
              <span className={`live-dot ${apiConnected === false ? "live-dot-error" : ""}`} />
              <span className="server-state-text">{apiConnected === false ? "Mất kết nối máy chủ" : "Máy chủ trực tuyến"}</span>
            </span>
            {isAdmin && (
              <span
                aria-label={`Máy xử lý: ${workerState(workerStatus, kaggleTriggering).label}`}
                className="server-state worker-topbar-state"
                title={`Máy xử lý: ${workerState(workerStatus, kaggleTriggering).label}`}
              >
                <span className={`live-dot live-dot-${workerState(workerStatus, kaggleTriggering).tone}`} />
                <span className="server-state-text">Máy xử lý: {workerState(workerStatus, kaggleTriggering).label}</span>
              </span>
            )}
            <button aria-label="Làm mới" className="icon-button" disabled={loadingData || isDataPending} onClick={() => loadData(token, rangeKey)} title="Làm mới dữ liệu" type="button">
              <RefreshCw className={`refresh-icon ${loadingData || isDataPending ? "spin" : ""}`} size={16} />
            </button>

            <div className="topbar-menu-anchor">
              <button
                aria-label="Thông báo"
                className="icon-button notification-button"
                onClick={() => { setNotifOpen((v) => !v); setProfileOpen(false); }}
                type="button"
              >
                <Bell size={17} />
                {notifications.length > 0 && <span className="notification-count">{notifications.length}</span>}
              </button>
              {notifOpen && (
                <div className="topbar-popover">
                  <strong>Thông báo hệ thống</strong>
                  {notifications.length ? notifications.map((n) => (
                    <button key={n.key} onClick={() => navigateTo(n.target, n.target === "review" ? overviewStats?.pending_batch_id : "")} type="button">
                      <span>{n.title}</span>
                      <ArrowRight size={13} />
                    </button>
                  )) : <span style={{ color: "#5b6672", fontSize: 13 }}>Không có thông báo mới.</span>}
                </div>
              )}
            </div>

            <div className="topbar-menu-anchor">
              <button
                aria-label="Tài khoản"
                className="topbar-avatar"
                onClick={() => { setProfileOpen((v) => !v); setNotifOpen(false); }}
                type="button"
              >
                {(user.full_name || user.username || "U").slice(0, 1).toUpperCase()}
              </button>
              {profileOpen && (
                <div className="topbar-popover" style={{ width: 220 }}>
                  <strong>{user.full_name || user.username}</strong>
                  <span style={{ fontSize: 12.5, color: "#5b6672" }}>{ROLE_LABELS[user.role] || user.role}</span>
                  <button onClick={() => { setProfileOpen(false); setPwOpen(true); }} type="button">
                    <span><ShieldCheck size={14} /> Đổi mật khẩu</span>
                  </button>
                  <button onClick={logout} type="button">
                    <span><LogOut size={14} /> Đăng xuất</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="page-content">
          {preview && <div className="inline-warn" role="status">Bản xem thử dùng dữ liệu thật của nhóm. Mọi thao tác lưu, tải lên hoặc xóa đều có hiệu lực trên hệ thống chung.</div>}
          {welcomeUser && (page === "main" || page === "user-home") && (
            <div className="dashboard-welcome" role="status">
              <CheckCircle2 aria-hidden="true" size={16} />
              <span>
                Đăng nhập thành công, chào mừng <strong>{welcomeUser.full_name || welcomeUser.username}</strong>!
              </span>
            </div>
          )}
          {page === "main" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <MainOverviewPage
                batches={batches}
                cameras={cameras}
                events={events}
                onChangeQuickPlate={setQuickPlate}
                onChangeRange={handleChangeRange}
                onGoSearch={(q) => { setSearchSeedPlate(q); navigateTo("search"); }}
                onOpenBatch={(id) => navigateTo("batches", id)}
                onOpenBatches={() => navigateTo("batches")}
                onOpenJourney={(tr) => openEventJourney(tr.events[0])}
                onOpenReview={() => navigateTo("review", overviewStats?.pending_batch_id)}
                overviewStats={overviewStats}
                quickPlate={quickPlate}
                rangeKey={rangeKey}
                tracks={tracks}
              />
            </RoleGate>
          )}

          {page === "user-home" && (
            <UserHomePage
              overviewStats={overviewStats}
              onChangeQuickPlate={setQuickPlate}
              onChangeRange={handleChangeRange}
              onGoSearch={(q) => { setSearchSeedPlate(q); navigateTo("search"); }}
              onOpenJourney={(tr) => openEventJourney(tr.events[0])}
              onOpenReports={extendedApi ? () => navigateTo("my-reports") : null}
              quickPlate={quickPlate}
              rangeKey={rangeKey}
              reports={reports}
              tracks={tracks}
            />
          )}

          {(page === "search" || (page === "journey" && journeyBack === "search")) && (
            <div hidden={page !== "search"}>
              <SearchPage
                batches={batches}
                cameras={cameras}
                rangeKey={rangeKey}
                refreshKey={overviewStats}
                initialPlate={searchSeedPlate}
                isAdmin={isAdmin}
                onOpenJourney={(tr) => openEventJourney(tr.events[0])}
              />
            </div>
          )}

          {page === "journey" && (
            <JourneyPage
              cameras={cameras}
              isAdmin={isAdmin}
              onBack={() => navigateTo(journeyBack)}
              backPage={journeyBack}
              onOpenMultiVideo={(batchId) => navigateTo("videos", batchId || selectedTrack?.batch_id)}
              onReportWrong={extendedApi ? handleReportWrong : null}
              onSplitJourney={handleSplitJourney}
              track={selectedTrack}
            />
          )}

          {page === "videos" && (
            <VideosPage
              initialBatchId={targetBatchId}
              initialGlobalId={selectedTrack?.batch_id === targetBatchId ? selectedTrack?.global_id : ""}
              batches={batches}
              isAdmin={isAdmin}
              onNotify={notify}
              onOpenJourney={openEventJourney}
            />
          )}

          {(page === "events" || (page === "journey" && journeyBack === "events")) && (
            <div hidden={page !== "events"}>
              <EventsPage
                batches={batches}
                cameras={cameras}
                isAdmin={isAdmin}
                onNotify={notify}
                onOpenJourneyByEvent={openEventJourney}
              />
            </div>
          )}

          {page === "my-reports" && (
            <MyReportsPage
              onOpenJourneyByReport={openEventJourney}
              isAdmin={isAdmin}
              onReview={handleReviewReport}
              error={reportList?.token === token ? reportList.error : ""}
              onRetry={() => setReportVersion((n) => n + 1)}
              reports={reports}
            />
          )}

          {page === "review" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <ReviewPage
                pendingAllBatches={pendingCandidates}
                initialBatchId={targetBatchId}
                batches={batches}
                matchSettings={matchSettings}
                onAskConfirm={(cfg) => setConfirmDlg({ ...cfg, onOk: async () => { setConfirmDlg(null); await cfg.onOk?.(); } })}
                onNotify={notify}
                onOpenVideo={openVideoModal}
                onRefreshGlobal={() => loadData(token, rangeKey)}
              />
            </RoleGate>
          )}

          {page === "batches" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <BatchesPage
                initialBatchId={targetBatchId}
                batches={batches}
                cameras={cameras}
                matchSettings={matchSettings}
                onSaveMatchSettings={(next) => {
                  setMatchSettings(next);
                  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch {}
                }}
                onAskConfirm={(cfg) => setConfirmDlg({
                  ...cfg,
                  onOk: async () => { setConfirmDlg(null); await cfg.onOk?.(); },
                  onCancel: () => { setConfirmDlg(null); cfg.onCancel?.(); },
                })}
                onNotify={notify}
                onOpenReview={(batchId) => navigateTo("review", batchId)}
                onOpenVideo={openVideoModal}
                onRefreshGlobal={() => loadData(token, rangeKey)}
              />
            </RoleGate>
          )}

          {page === "cameras" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <CamerasPage
                batches={batches}
                cameras={cameras}
                onAskConfirm={(cfg) => setConfirmDlg({ ...cfg, onOk: async () => { setConfirmDlg(null); await cfg.onOk?.(); } })}
                onNotify={notify}
                onRefreshGlobal={() => loadData(token, rangeKey)}
              />
            </RoleGate>
          )}

          {page === "models" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <ModelsPage onNotify={notify} />
            </RoleGate>
          )}

          {page === "settings" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <SettingsPage
                matchSettings={matchSettings}
                onNotify={notify}
                onSaveMatchSettings={(next) => {
                  setMatchSettings(next);
                  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch {}
                }}
              />
            </RoleGate>
          )}

          {page === "quality" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <QualityPage />
            </RoleGate>
          )}

          {page === "users" && (
            <RoleGate allow={isAdmin} onGoHome={() => navigateTo("user-home")}>
              <UsersPage
                currentUser={user}
                onAskConfirm={(cfg) => setConfirmDlg({ ...cfg, onOk: async () => { setConfirmDlg(null); await cfg.onOk?.(); } })}
                onNotify={notify}
              />
            </RoleGate>
          )}
        </div>
      </main>

      {mobileNavOpen && <button aria-label="Đóng menu" className="mobile-backdrop" onClick={() => setMobileNavOpen(false)} type="button" />}
      <Toast onClose={() => setToast(null)} toast={toast} />
      <ConfirmDialog
        body={confirmDlg?.body}
        danger={Boolean(confirmDlg?.danger)}
        okLabel={confirmDlg?.ok}
        onCancel={() => {
          const onCancel = confirmDlg?.onCancel;
          setConfirmDlg(null);
          onCancel?.();
        }}
        onConfirm={() => confirmDlg?.onOk?.()}
        open={Boolean(confirmDlg)}
        title={confirmDlg?.title}
      />
      {videoModal && (
        <VideoModal
          error={videoModal.error}
          isAdmin={isAdmin}
          onClose={() => setVideoModal(null)}
          onRetry={openVideoModal}
          sourceUrl={videoModal.sourceUrl}
          startAt={videoModal.startAt}
          videoId={videoModal.videoId}
        />
      )}
      {pwOpen && (
        <Modal onClose={() => setPwOpen(false)} title="Đổi mật khẩu">
          <ChangePwForm
            onSubmit={async (oldP, newP) => {
              await changePassword(oldP, newP);
              setPwOpen(false);
              notify("Đã đổi mật khẩu thành công.");
            }}
          />
        </Modal>
      )}
    </div>
  );
}

function ChangePwForm({ onSubmit }) {
  const [oldP, setOldP] = useState("");
  const [newP, setNewP] = useState("");
  const [cfP, setCfP] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (newP !== cfP) { setErr("Mật khẩu nhập lại không khớp."); return; }
    setSaving(true);
    setErr("");
    try {
      await onSubmit(oldP, newP);
    } catch (error) {
      setErr(error.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="modal-form" onSubmit={submit}>
      <label><span className="lbl">Mật khẩu hiện tại</span><input onChange={(e) => setOldP(e.target.value)} required type="password" value={oldP} /></label>
      <label><span className="lbl">Mật khẩu mới</span><input minLength={6} onChange={(e) => setNewP(e.target.value)} required type="password" value={newP} /></label>
      <label><span className="lbl">Nhập lại mật khẩu mới</span><input onChange={(e) => setCfP(e.target.value)} required type="password" value={cfP} /></label>
      {err && <div className="inline-error">{err}</div>}
      <div className="modal-actions">
        <button className="btn pri" disabled={saving} type="submit">
          {saving ? "Đang cập nhật…" : "Đổi mật khẩu"}
        </button>
      </div>
    </form>
  );
}

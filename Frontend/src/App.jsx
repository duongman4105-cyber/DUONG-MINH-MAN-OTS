import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowRight,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  CloudUpload,
  Database,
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
  Upload,
  Video,
  X,
} from "lucide-react";
import { API_BASE, request } from "./api.js";

const TOKEN_KEY = "mtmct_access_token";

const navigation = [
  { id: "overview", label: "Tổng quan", icon: LayoutDashboard },
  { id: "batches", label: "Quản lý video", icon: FileVideo2 },
  { id: "events", label: "Truy vết phương tiện", icon: Search },
  { id: "cameras", label: "Camera", icon: Camera },
];

const initialFilters = { plate_text: "", cam_id: "", vehicle_type: "", color: "" };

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

    fetch(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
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

function Login({ onLogin }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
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
      <section className="login-card">
        <div className="brand-mark brand-mark-large"><Radio size={25} /></div>
        <span className="eyebrow">G3.10 · MTMCT</span>
        <h1>Đăng nhập hệ thống</h1>
        <p className="muted">Truy vết phương tiện thông minh qua nhiều camera.</p>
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
            <input
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Nhập mật khẩu"
              required
              type="password"
              value={password}
            />
          </label>
          {error && <div className="inline-error"><AlertCircle size={16} />{error}</div>}
          <button className="button button-primary button-wide" disabled={loading} type="submit">
            {loading ? <LoaderCircle className="spin" size={17} /> : <ShieldCheck size={17} />}
            Đăng nhập
          </button>
        </form>
        <div className="login-note"><ShieldCheck size={15} /> Kết nối bảo mật với máy chủ API</div>
      </section>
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
  const [refreshing, setRefreshing] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [filters, setFilters] = useState(initialFilters);
  const [searchText, setSearchText] = useState("");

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
    if (!token) {
      setBooting(false);
      return;
    }
    let mounted = true;
    request("/api/v1/auth/me", { token })
      .then((currentUser) => {
        if (!mounted) return;
        setUser(currentUser);
        loadData(token);
      })
      .catch(() => {
        if (!mounted) return;
        localStorage.removeItem(TOKEN_KEY);
        setToken("");
        setUser(null);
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
    setUser(result.user);
    setToken(result.access_token);
  }

  function logout() {
    localStorage.removeItem(TOKEN_KEY);
    setToken("");
    setUser(null);
    setBatches([]);
    setCameras([]);
    setEvents([]);
  }

  async function refresh() {
    if (token) await loadData(token);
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
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3800);
  }

  async function uploadVideo(formData) {
    await request("/api/v1/jobs/upload", { method: "POST", body: formData, token });
    notify("Video đã được thêm vào hàng chờ xử lý.");
    await refresh();
    setPage("batches");
  }

  async function createBatch(payload) {
    await request("/api/v1/batches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      token,
    });
    notify("Đợt video mới đã được tạo.");
    await refresh();
  }

  async function sealBatch(batchId) {
    await request(`/api/v1/batches/${encodeURIComponent(batchId)}/seal`, {
      method: "POST",
      token,
    });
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
      return;
    }
    setActiveBatch(batchId);
    setGlobalError("");
    try {
      const result = await request(`/api/v1/batches/${encodeURIComponent(batchId)}`, { token });
      setActiveBatch(result);
    } catch (error) {
      setGlobalError(error.message);
    }
  }

  async function openEventSearch() {
    const values = { ...initialFilters, plate_text: searchText };
    setFilters(values);
    await searchEvents(null, values);
  }

  if (booting) {
    return <main className="boot-screen"><LoaderCircle className="spin" size={28} /> Đang kiểm tra phiên đăng nhập…</main>;
  }
  if (!user || !token) return <Login onLogin={login} />;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark"><Radio size={20} /></div>
          <div><strong>MTMCT</strong><span>VEHICLE TRACKING</span></div>
          <button aria-label="Đóng menu" className="icon-button mobile-close" onClick={() => setMobileNavOpen(false)}><X size={18} /></button>
        </div>
        <div className="sidebar-label">KHÔNG GIAN LÀM VIỆC</div>
        <nav className="side-nav">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              className={`nav-item ${page === id ? "nav-item-active" : ""}`}
              key={id}
              onClick={() => { setPage(id); setMobileNavOpen(false); }}
            >
              <Icon size={18} strokeWidth={1.8} />
              <span>{label}</span>
              {id === "events" && eventTotal > 0 && <span className="nav-count">{formatCount(eventTotal)}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="system-card">
          <div className="system-card-top"><span className={`live-dot ${apiConnected === false ? "live-dot-error" : ""}`} />{apiConnected === false ? "Không kết nối máy chủ" : apiConnected ? "Hệ thống hoạt động" : "Đang kết nối máy chủ"}</div>
          <div className="system-card-caption">API · {API_BASE.replace(/^https?:\/\//, "")}</div>
          <button className="system-refresh" onClick={refresh}><RefreshCw size={13} /> Làm mới dữ liệu</button>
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
          <div className="breadcrumb"><span>G3.10</span><ArrowRight size={14} /><strong>{navigation.find((item) => item.id === page)?.label}</strong></div>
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
              onOpenEvents={() => { setFilters(initialFilters); setPage("events"); }}
              onSearch={openEventSearch}
              onUpload={uploadVideo}
              searchText={searchText}
              setSearchText={setSearchText}
              token={token}
              user={user}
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
              onRefresh={refresh}
              onSeal={sealBatch}
              onUpload={uploadVideo}
              refreshing={refreshing}
              user={user}
            />
          )}
          {page === "events" && (
            <EventsPage
              events={events}
              filters={filters}
              onChangeFilters={setFilters}
              onSearch={searchEvents}
              total={eventTotal}
              token={token}
            />
          )}
          {page === "cameras" && (
            <CamerasPage cameras={cameras} onCreate={createCamera} user={user} />
          )}
        </div>
      </main>
      {notice && <div className="toast"><CheckCircle2 size={18} />{notice}</div>}
      {mobileNavOpen && <button aria-label="Đóng menu" className="mobile-backdrop" onClick={() => setMobileNavOpen(false)} />}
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

function Overview({ batches, cameras, counts, eventTotal, events, onOpenBatch, onOpenEvents, onSearch, onUpload, searchText, setSearchText, token, user }) {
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
            <div><span className="panel-kicker">TIẾP NHẬN DỮ LIỆU</span><h2>Tải video & xử lý</h2></div>
            <span className="soft-icon"><CloudUpload size={19} /></span>
          </div>
          <VideoUploadForm cameras={cameras} compact onSubmit={onUpload} user={user} />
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

function VideoUploadForm({ cameras, onSubmit, user, compact = false }) {
  const [file, setFile] = useState(null);
  const [cameraId, setCameraId] = useState(cameras[0]?.cam_id || "");
  const [startTime, setStartTime] = useState(() => {
    const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
    return date.toISOString().slice(0, 16);
  });
  const [batchId, setBatchId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!cameraId && cameras.length) setCameraId(cameras[0].cam_id);
  }, [cameraId, cameras]);

  async function submit(event) {
    event.preventDefault();
    if (!file) {
      setError("Vui lòng chọn video định dạng MP4.");
      return;
    }
    if (!cameraId.trim()) {
      setError("Vui lòng nhập mã camera.");
      return;
    }
    const body = new FormData();
    body.append("video_file", file);
    body.append("camera_id", cameraId.trim());
    body.append("start_time", new Date(startTime).toISOString());
    if (batchId.trim()) body.append("batch_id", batchId.trim());
    setSubmitting(true);
    setError("");
    try {
      await onSubmit(body);
      setFile(null);
      event.target.reset();
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className={`video-upload-form ${compact ? "upload-compact" : ""}`} onSubmit={submit}>
      <label className="upload-dropzone">
        <input accept="video/mp4,.mp4" onChange={(event) => setFile(event.target.files?.[0] || null)} type="file" />
        <span className="dropzone-icon"><Upload size={20} /></span>
        <strong>{file ? file.name : "Chọn video để tải lên"}</strong>
        <span>{file ? `${(file.size / (1024 * 1024)).toFixed(1)} MB · MP4` : "Kéo thả hoặc nhấn để chọn · MP4"}</span>
      </label>
      <div className="form-grid">
        <label>Mã camera
          <input list="camera-options" onChange={(event) => setCameraId(event.target.value)} placeholder="VD: CAM_01" value={cameraId} />
          <datalist id="camera-options">{cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name}</option>)}</datalist>
        </label>
        <label>Thời gian ghi hình
          <input onChange={(event) => setStartTime(event.target.value)} required type="datetime-local" value={startTime} />
        </label>
      </div>
      {!compact && <label>Mã đợt video (không bắt buộc)<input onChange={(event) => setBatchId(event.target.value)} placeholder="Tự tạo nếu để trống" value={batchId} /></label>}
      {compact && <label className="batch-id-field">Mã đợt (tùy chọn)<input onChange={(event) => setBatchId(event.target.value)} placeholder="Tự tạo đợt mới" value={batchId} /></label>}
      {error && <div className="inline-error"><AlertCircle size={15} />{error}</div>}
      <button className="button button-primary button-wide" disabled={submitting || user.role !== "admin"} type="submit">
        {submitting ? <LoaderCircle className="spin" size={16} /> : <CloudUpload size={16} />}
        {user.role !== "admin" ? "Chỉ admin được tải video" : submitting ? "Đang tải video…" : "Tải video lên"}
      </button>
      <div className="form-footnote"><ShieldCheck size={13} /> Video MP4 được xử lý trên máy chủ nội bộ.</div>
    </form>
  );
}

function BatchesPage({ activeBatch, batches, cameras, onClearBatch, onCreate, onOpenBatch, onRefresh, onSeal, onUpload, refreshing, user }) {
  const [showNewBatch, setShowNewBatch] = useState(false);
  const [batchName, setBatchName] = useState("");
  const [totalJobs, setTotalJobs] = useState(3);
  const [formError, setFormError] = useState("");
  const [creating, setCreating] = useState(false);

  async function create(event) {
    event.preventDefault();
    setCreating(true);
    setFormError("");
    try {
      await onCreate({ name: batchName.trim() || undefined, total_jobs: Number(totalJobs) });
      setBatchName("");
      setShowNewBatch(false);
    } catch (error) {
      setFormError(error.message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="TIẾP NHẬN & PHÂN TÍCH"
        title="Quản lý đợt video"
        description="Tải video từ các camera, theo dõi tiến độ xử lý và khởi chạy đối chiếu liên camera."
        actions={<button className="button button-primary" disabled={user.role !== "admin"} onClick={() => setShowNewBatch(true)}><Plus size={16} /> Tạo đợt video</button>}
      />
      <div className="batch-layout">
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
                        <td><button aria-label="Xem đợt" className="icon-button tiny-icon" onClick={() => onOpenBatch(batch.batch_id)}><MoreHorizontal size={17} /></button></td>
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

        <section className="panel upload-side-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">THÊM VIDEO</span><h2>Tải video lên</h2></div>
            <span className="soft-icon"><Upload size={17} /></span>
          </div>
          <VideoUploadForm cameras={cameras} onSubmit={onUpload} user={user} />
        </section>

        {activeBatch && typeof activeBatch === "object" && (
          <section className="panel batch-detail-panel">
            <div className="panel-heading">
              <div><span className="panel-kicker">CHI TIẾT ĐỢT</span><h2>{activeBatch.name || activeBatch.batch_id}</h2></div>
              <div className="detail-actions">
                {!activeBatch.is_sealed && <button className="button button-secondary button-small" disabled={user.role !== "admin"} onClick={async () => { try { await onSeal(activeBatch.batch_id); } catch (error) { setFormError(error.message); } }}><Check size={14} /> Hoàn tất tải lên</button>}
                <button aria-label="Đóng chi tiết đợt" className="icon-button" onClick={onClearBatch}><X size={17} /></button>
              </div>
            </div>
            {formError && <div className="inline-error"><AlertCircle size={15} />{formError}</div>}
            <div className="detail-meta"><span>Mã đợt <strong>{activeBatch.batch_id}</strong></span><StatusBadge status={activeBatch.match_status} /><span>{activeBatch.jobs?.length || 0} video</span></div>
            {activeBatch.jobs?.length ? (
              <div className="table-scroll">
                <table><thead><tr><th>Video</th><th>Camera</th><th>Thời gian</th><th>Trạng thái</th><th>Tiến độ</th></tr></thead>
                  <tbody>{activeBatch.jobs.map((job) => <tr key={job.job_id}><td><strong>{job.video_id}</strong><span className="table-subtext">{job.job_id}</span></td><td>{job.camera_id}</td><td>{formatDate(job.start_time)}</td><td><StatusBadge status={job.status} /></td><td>{job.progress == null ? "—" : `${job.progress}%`}</td></tr>)}</tbody>
                </table>
              </div>
            ) : <EmptyState icon={Video} title="Chưa có video trong đợt" description="Tải video lên và nhập đúng mã đợt để thêm vào đây." />}
          </section>
        )}
      </div>

      {showNewBatch && (
        <Modal title="Tạo đợt video mới" onClose={() => setShowNewBatch(false)}>
          <form className="modal-form" onSubmit={create}>
            <p className="muted">Gom video từ nhiều camera vào cùng một đợt để thực hiện đối chiếu liên camera.</p>
            <label>Tên đợt<input autoFocus onChange={(event) => setBatchName(event.target.value)} placeholder="VD: Ca sáng - ngày 03/12" value={batchName} /></label>
            <label>Số video dự kiến<input max="20" min="1" onChange={(event) => setTotalJobs(event.target.value)} required type="number" value={totalJobs} /></label>
            {formError && <div className="inline-error"><AlertCircle size={15} />{formError}</div>}
            <div className="modal-actions"><button className="button button-secondary" onClick={() => setShowNewBatch(false)} type="button">Hủy</button><button className="button button-primary" disabled={creating} type="submit">{creating ? "Đang tạo…" : "Tạo đợt"}</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

function EventsPage({ events, filters, onChangeFilters, onSearch, total, token }) {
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
                    <td><button className="icon-button tiny-icon" aria-label="Chi tiết sự kiện"><MoreHorizontal size={17} /></button></td>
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

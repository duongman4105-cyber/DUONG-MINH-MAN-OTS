import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Trash2, Upload, UserPlus } from "lucide-react";
import { createUser, deleteUser, listAuditLogs, listUsers, updateUser } from "../api.js";
import { EmptyState, ErrorState, LoadingSkeleton, StatusBadge } from "../components/SharedUI.jsx";
import { formatCount, formatDate } from "../lib/format.js";

export function ModelsPage() {
  const [models] = useState([
    {
      id: "best_v2",
      name: "G3.10 Traffic v2",
      file: "best.pt",
      classes: "Ô tô, Xe máy, Xe tải, Xe buýt, Biển số",
      metric: "89,6% mAP50 (valid) · 64,5% (test khó)",
      note: "Tăng +10,2% mAP50 trên valid (ô tô 97,8%, xe máy 94,5%, biển 96,8%).",
      when: "28/11/2026",
      by: "An",
      active: true,
    },
    {
      id: "best_v1",
      name: "G3.10 Traffic v1",
      file: "best_v1.pt",
      classes: "Ô tô, Xe máy, Xe tải, Biển số (thiếu xe buýt)",
      metric: "79,4% mAP50 (valid) · 36,5% (test khó)",
      note: "Bản huấn luyện đầu.",
      when: "20/11/2026",
      by: "An",
      active: false,
    },
    {
      id: "yolov8n",
      name: "Mô hình gốc YOLO",
      file: "yolov8n.pt",
      classes: "Ô tô, Xe máy, Xe tải, Xe buýt (không nhận biển số)",
      metric: "Chưa đánh giá",
      note: "Mô hình cơ sở.",
      when: "10/11/2026",
      by: "Mẫn",
      active: false,
    },
  ]);

  const active = models.find((m) => m.active) || models[0];

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">CẤU HÌNH NHẬN DIỆN</span>
          <h1>Mô hình nhận diện</h1>
          <span className="page-sub">Mô hình YOLO dùng để phát hiện xe và vùng biển số trong video.</span>
        </div>
      </div>

      <section className="card" style={{ padding: 20, borderColor: "#2874e8", borderWidth: 2, display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 14 }}>
        <div style={{ display: "grid", gap: 6 }}>
          <span className="lbl" style={{ color: "#2874e8" }}>ĐANG DÙNG</span>
          <strong style={{ fontSize: 21 }}>{active.name}</strong>
          <span style={{ color: "#5b6672", fontSize: 14 }}>{active.file} · tải lên {active.when} bởi {active.by}</span>
          <span style={{ fontSize: 13.5 }}>{active.classes}</span>
        </div>
        <div style={{ textAlign: "right", display: "grid", gap: 4 }}>
          <strong style={{ fontSize: 15 }}>{active.metric}</strong>
          <span style={{ fontSize: 13.5, color: "#5b6672" }}>{active.note}</span>
        </div>
      </section>

      <section className="card table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Mô hình</th>
              <th>Nhận được</th>
              <th>Đúng loại xe</th>
              <th>Tải lên</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.id}>
                <td><strong>{m.name}</strong><span className="table-subtext">{m.file}</span></td>
                <td>{m.classes}</td>
                <td>{m.metric}</td>
                <td>{m.when}<span className="table-subtext">{m.by}</span></td>
                <td>
                  {m.active ? (
                    <strong style={{ color: "#2874e8" }}>Đang vận hành (Worker)</strong>
                  ) : (
                    <span className="muted-hint">Bản đối chứng</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card" style={{ padding: 18, display: "grid", gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>Lưu ý tải trọng số (.pt)</h2>
        <div className="inline-warn">
          <Upload size={15} />
          <span>Chỉ tải file .pt do nhóm tự huấn luyện (best.pt) lên Kaggle Worker hoặc Backend từ nguồn tin cậy.</span>
        </div>
      </section>
    </div>
  );
}

export function SettingsPage({ matchSettings, onSaveMatchSettings, onNotify }) {
  const [draft, setDraft] = useState(matchSettings);

  function save(e) {
    e.preventDefault();
    if (draft.same_view_thr_candidate >= draft.same_view_thr_auto || draft.cross_view_thr_candidate >= draft.cross_view_thr_auto) {
      onNotify("Ngưỡng đưa đi duyệt phải nhỏ hơn ngưỡng tự ghép ở cả cùng hướng và khác hướng.", true);
      return;
    }
    onSaveMatchSettings(draft);
    onNotify("Đã lưu cài đặt ghép xe (áp dụng khi bấm Chạy ghép Batch hoặc Duyệt ghép).");
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">THAM SỐ GHÉP ĐA CAMERA</span>
          <h1>Cài đặt xử lý</h1>
          <span className="page-sub">Tinh chỉnh thông số gửi sang API /api/v1/batches/&#123;id&#125;/match khi chạy ghép.</span>
        </div>
      </div>

      <form className="card" onSubmit={save} style={{ padding: 22, display: "grid", gap: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          <label>
            <span className="lbl">Chế độ ghép</span>
            <select className="in" onChange={(e) => setDraft({ ...draft, mode: e.target.value })} value={draft.mode}>
              <option value="hybrid">Hybrid (Engine 0.3.3 — Khuyên dùng)</option>
              <option value="single">Single (1 model Re-ID)</option>
            </select>
          </label>
          <label>
            <span className="lbl">Loại xe khi ghép</span>
            <select className="in" onChange={(e) => setDraft({ ...draft, type_mode: e.target.value })} value={draft.type_mode}>
              <option value="coarse">2 bánh / 4 bánh (Coarse)</option>
              <option value="strict">Strict (Khớp chính xác loại)</option>
              <option value="off">Tắt lọc loại xe</option>
            </select>
          </label>
          <label>
            <span className="lbl">Khoảng thời gian lệch tối đa (giây)</span>
            <input className="in" max={600} min={1} onChange={(e) => setDraft({ ...draft, max_gap_s: Number(e.target.value) || 30 })} type="number" value={draft.max_gap_s} />
          </label>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14 }}>
          <label>
            <span className="lbl">Cùng hướng · Tự ghép</span>
            <input className="in" max={1} min={0} onChange={(e) => setDraft({ ...draft, same_view_thr_auto: Number(e.target.value) })} step="0.01" type="number" value={draft.same_view_thr_auto} />
          </label>
          <label>
            <span className="lbl">Cùng hướng · Đưa đi duyệt</span>
            <input className="in" max={1} min={0} onChange={(e) => setDraft({ ...draft, same_view_thr_candidate: Number(e.target.value) })} step="0.01" type="number" value={draft.same_view_thr_candidate} />
          </label>
          <label>
            <span className="lbl">Khác hướng · Tự ghép</span>
            <input className="in" max={1} min={0} onChange={(e) => setDraft({ ...draft, cross_view_thr_auto: Number(e.target.value) })} step="0.01" type="number" value={draft.cross_view_thr_auto} />
          </label>
          <label>
            <span className="lbl">Khác hướng · Đưa đi duyệt</span>
            <input className="in" max={1} min={0} onChange={(e) => setDraft({ ...draft, cross_view_thr_candidate: Number(e.target.value) })} step="0.01" type="number" value={draft.cross_view_thr_candidate} />
          </label>
        </div>

        <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
          <label className="cam-check-item">
            <input checked={Boolean(draft.mutual_enabled)} onChange={(e) => setDraft({ ...draft, mutual_enabled: e.target.checked })} type="checkbox" />
            <span>Bật luật Chọn nhau (Mutual matching)</span>
          </label>
          <label className="cam-check-item">
            <input checked={Boolean(draft.plate_enabled)} onChange={(e) => setDraft({ ...draft, plate_enabled: e.target.checked })} type="checkbox" />
            <span>Ưu tiên ghép bằng biển số</span>
          </label>
        </div>

        <div>
          <button className="btn pri" type="submit">Lưu cài đặt xử lý</button>
        </div>
      </form>
    </div>
  );
}

export function QualityPage() {
  const kpis = [
    { label: "Ghép camera đúng", value: "32/54", note: "7 cặp sai · engine 0.3.3", percent: 32 / 54 * 100, measure: "Tỷ lệ đúng trên mẫu" },
    { label: "Đọc biển số (OCR)", value: "19/51", note: "12 ảnh rõ nhất · GPU 96 ms", percent: 19 / 51 * 100, measure: "Tỷ lệ đúng trên mẫu" },
    { label: "Nhận màu xe", value: "30/54", note: "CAM1 ban ngày · CAM2/3 thiếu sáng", percent: 30 / 54 * 100, measure: "Tỷ lệ đúng trên mẫu" },
    { label: "Detection · best.pt", value: "89,6% mAP50", note: "Validation 89,6% · test khó 64,5%", percent: 89.6, measure: "mAP50 · validation" },
  ];

  return (
    <div className="page-stack quality-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">BENCHMARK · BỘ THỬ 26/11/2026</span>
          <h1>Kết quả Benchmark thực nghiệm</h1>
          <span className="page-sub">3 camera · 18 xe gắn nhãn tay · G3.10 Traffic v2.</span>
        </div>
      </div>

      <div className="quality-snapshot-note">
        <span className="quality-snapshot-dot" />
        Số liệu benchmark cố định, không phải chỉ số realtime.
      </div>

      <section className="quality-kpi-grid">
        {kpis.map(({ label, value, note, percent, measure }, index) => (
          <article className={`quality-kpi quality-kpi-${index + 1}`} key={label}>
            <span className="quality-kpi-label">{label}</span>
            <strong className="quality-kpi-value">{value}</strong>
            <div aria-label={`${measure}: ${percent.toFixed(1)}%`} className="quality-meter" role="img">
              <span style={{ width: `${percent}%` }} />
            </div>
            <div className="quality-kpi-foot">
              <span>{measure}</span>
              <strong>{percent.toFixed(1)}%</strong>
            </div>
            <span className="quality-kpi-note">{note}</span>
          </article>
        ))}
      </section>

      <section className="card quality-history">
        <div className="quality-history-heading">
          <div>
            <span className="panel-kicker">LỊCH SỬ THỬ NGHIỆM</span>
            <h2>So sánh phiên bản xử lý</h2>
          </div>
          <span className="quality-history-tag">Cùng bộ benchmark</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
          <thead>
            <tr>
              <th>Phiên bản</th>
              <th>Thay đổi chính</th>
              <th>Cặp camera ghép đúng</th>
              <th>Biển số đúng</th>
              <th>Thời gian xử lý 3 video</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><strong>engine 0.3.3</strong></td><td>Thêm luật chọn nhau + lọc hướng nhìn</td><td>32/54 · sai 7</td><td>Như 0.3.2</td><td>≈ 18 phút</td></tr>
            <tr><td><strong>engine 0.3.2</strong></td><td>Đọc biển từ 12 ảnh rõ nhất trên GPU</td><td>—</td><td>19/51 · sai 6</td><td>≈ 18 phút</td></tr>
            <tr><td><strong>engine 0.3.1</strong></td><td>Gộp khung trùng, giữ ID lâu hơn khi bị che</td><td>—</td><td>6/51 · sai 6</td><td>≈ 20 phút</td></tr>
          </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function UsersPage({ currentUser, onAskConfirm, onNotify }) {
  const [tab, setTab] = useState("users");
  const [users, setUsers] = useState([]);
  const [logs, setLogs] = useState([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ username: "", full_name: "", password: "", role: "user" });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [uRes, lRes] = await Promise.all([listUsers(), listAuditLogs(100)]);
      setUsers(uRes.data || []);
      setLogs(lRes.data || []);
      setTotalLogs(lRes.total || 0);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  async function handleCreateUser(e) {
    e.preventDefault();
    try {
      const username = form.username.trim();
      if (username.length < 3) return onNotify("Tên đăng nhập cần ít nhất 3 ký tự.", true);
      await createUser({ ...form, username });
      onNotify(`Đã tạo tài khoản ${form.username} (${form.role}).`);
      setForm({ username: "", full_name: "", password: "", role: "user" });
      loadAll();
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  async function handleRoleOrActive(u, patch) {
    try {
      await updateUser(u.id, patch);
      onNotify(`Đã cập nhật tài khoản ${u.username}.`);
      loadAll();
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  function handleDeleteUser(u) {
    onAskConfirm({
      title: `Xóa tài khoản "${u.username}"?`,
      body: "Người dùng này sẽ không thể đăng nhập vào hệ thống nữa.",
      ok: "Xóa tài khoản",
      danger: true,
      onOk: async () => {
        try {
          await deleteUser(u.id);
          onNotify(`Đã xóa tài khoản ${u.username}.`);
          loadAll();
        } catch (err) {
          onNotify(err.message, true);
        }
      },
    });
  }

  return (
    <div className="page-stack">
      <div className="page-heading users-page-heading">
        <div>
          <span className="eyebrow">PHÂN QUYỀN &amp; KIỂM TOÁN</span>
          <h1>Người dùng &amp; Lịch sử thao tác</h1>
        </div>
        <div className="seg-group">
          <button className={`seg-btn ${tab === "users" ? "on" : ""}`} onClick={() => setTab("users")} type="button">
            Người dùng ({users.length})
          </button>
          <button className={`seg-btn ${tab === "audit" ? "on" : ""}`} onClick={() => setTab("audit")} type="button">
            Lịch sử thao tác ({formatCount(totalLogs)})
          </button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={loadAll} />}

      {tab === "users" ? (
        <div className="users-layout">
          <section className="card table-scroll users-table-card">
            {loading ? (
              <LoadingSkeleton rows={4} />
            ) : users.length ? (
              <table className="data-table users-table">
                <thead>
                  <tr><th>Tên đăng nhập</th><th>Họ tên</th><th>Vai trò</th><th>Trạng thái</th><th>Thao tác</th></tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td><strong>{u.username}</strong></td>
                      <td>{u.full_name || "—"}</td>
                      <td>{u.role === "admin" ? "Quản trị viên" : "Người dùng"}</td>
                      <td><StatusBadge status={u.is_active ? "active" : "inactive"} /></td>
                      <td>
                        {u.id !== currentUser.id ? (
                          <div className="user-row-actions">
                            <select
                              className="in"
                              onChange={(e) => handleRoleOrActive(u, { role: e.target.value })}
                              value={u.role}
                            >
                              <option value="user">Người dùng</option>
                              <option value="admin">Quản trị viên</option>
                            </select>
                            <button
                              className="btn btn-sm"
                              onClick={() => handleRoleOrActive(u, { is_active: !u.is_active })}
                              type="button"
                            >
                              {u.is_active ? "Khóa" : "Mở"}
                            </button>
                            <button
                              className="btn btn-sm btn-danger-outline"
                              onClick={() => handleDeleteUser(u)}
                              aria-label={`Xóa tài khoản ${u.username}`}
                              title="Xóa tài khoản"
                              type="button"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ) : (
                          <span className="table-subtext">Đang đăng nhập</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState description="Tạo tài khoản bằng biểu mẫu bên cạnh." icon={UserPlus} title="Chưa có tài khoản" />
            )}
          </section>

          <form className="card user-create-form" onSubmit={handleCreateUser}>
            <div className="user-create-heading">
              <UserPlus size={17} />
              <div>
                <h2>Tạo tài khoản mới</h2>
                <span>Chọn đúng vai trò theo quyền cần cấp.</span>
              </div>
            </div>
            <div className="user-create-fields">
              <label><span className="lbl">Tên đăng nhập *</span><input className="in" minLength={3} onChange={(e) => setForm({ ...form, username: e.target.value })} required value={form.username} /></label>
              <label><span className="lbl">Họ tên</span><input className="in" onChange={(e) => setForm({ ...form, full_name: e.target.value })} value={form.full_name} /></label>
              <label><span className="lbl">Mật khẩu *</span><input className="in" minLength={6} onChange={(e) => setForm({ ...form, password: e.target.value })} required type="password" value={form.password} /></label>
              <label className="user-role-field">
                <span className="lbl">Vai trò</span>
                <select className="in" onChange={(e) => setForm({ ...form, role: e.target.value })} value={form.role}>
                  <option value="user">Người dùng (chỉ tra cứu)</option>
                  <option value="admin">Quản trị viên</option>
                </select>
              </label>
            </div>
            <button className="btn pri" type="submit"><UserPlus size={14} /> Tạo tài khoản</button>
          </form>
        </div>
      ) : (
        <section className="card table-scroll">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px" }}>
            <strong>{formatCount(totalLogs)} thao tác được ghi nhận</strong>
            <button className="btn btn-sm" onClick={loadAll} type="button"><RefreshCw size={13} /> Tải lại</button>
          </div>
          {logs.length ? (
            <table className="data-table">
              <thead>
                <tr><th>Thời gian</th><th>Người dùng</th><th>Hành động</th><th>Đối tượng</th><th>IP</th></tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td>{formatDate(l.created_at)}</td>
                    <td>{l.username || "—"}</td>
                    <td><strong>{l.action}</strong></td>
                    <td>{[l.target_type, l.target_id].filter(Boolean).join(" · ") || "—"}</td>
                    <td>{l.ip_address || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptyState description="Mọi thao tác đăng nhập, tải video, duyệt ghép sẽ ghi lại tại đây." title="Chưa có lịch sử" />
          )}
        </section>
      )}
    </div>
  );
}

import { useState } from "react";
import { AlertCircle, Eye, EyeOff, LoaderCircle, Radio, ShieldCheck, Star } from "lucide-react";
import { preview } from "../api.js";
import Logo from "../components/Logo.jsx";

export default function LoginPage({ message, onLogin }) {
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
          <span className="login-banner-emblem">
            <Radio size={18} />
          </span>
          <div>
            <strong>TRUNG TÂM GIÁM SÁT &amp; ĐIỀU HÀNH GIAO THÔNG THÔNG MINH</strong>
            <span>HỆ THỐNG G3.10 MTMCT • GTEL OTS × UTH</span>
          </div>
        </header>
        <section className="login-card">
          <Logo variant="login" />
          <h1>HỆ THỐNG TRUY VẾT PHƯƠNG TIỆN ĐA CAMERA</h1>
          <span className="login-version">{preview ? "Bản xem thử · Kết nối dữ liệu thật của nhóm" : "Phiên bản v2.2.0"}</span>
          <div className="login-security-warning">
            <ShieldCheck size={16} />
            <span>HỆ THỐNG NỘI BỘ • CHỈ DÀNH CHO TÀI KHOẢN ĐƯỢC CẤP QUYỀN</span>
          </div>
          <form className="login-form" onSubmit={submit}>
            <label>
              Tên đăng nhập
              <input
                autoComplete="username"
                onChange={(e) => setUsername(e.target.value)}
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
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Nhập mật khẩu"
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                />
                <button
                  aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  aria-pressed={showPassword}
                  className="password-visibility-button"
                  onClick={() => setShowPassword((v) => !v)}
                  type="button"
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>
            {(message || error) && (
              <div className="inline-error">
                <AlertCircle size={16} />
                <span>{message || error}</span>
              </div>
            )}
            <button className="btn login-submit" disabled={loading} type="submit">
              {loading ? <LoaderCircle className="spin" size={17} /> : <Star size={16} fill="currentColor" />}
              {loading ? "Đang xác thực…" : "Đăng nhập"}
            </button>
          </form>
          <div className="login-note">
            <ShieldCheck size={15} /> Kết nối bảo mật với máy chủ API
          </div>
        </section>
        <footer className="login-footer">© 2026 G3.10 MTMCT • Vận hành trên hạ tầng HTTPS bảo mật</footer>
      </div>
    </main>
  );
}

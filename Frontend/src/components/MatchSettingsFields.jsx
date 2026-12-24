// Cross-camera matching settings: the main numbers, then the advanced options folded away.
export default function MatchSettingsFields({ settings, onChange, disabled = false }) {
  const set = (key, value) => onChange({ ...settings, [key]: value });
  const number = (key, props = {}) => (
    <input
      className="in"
      disabled={disabled}
      onChange={(event) => set(key, event.target.value === "" ? "" : Number(event.target.value))}
      type="number"
      value={settings[key]}
      {...props}
    />
  );

  return (
    <>
      <div className="nb-settings">
        <label><span className="lbl">Khoảng lệch tối đa (giây)</span>{number("max_gap_s", { max: "600", min: "1", step: "1" })}</label>
        <label>
          <span className="lbl">Loại xe khi ghép</span>
          <select className="in" disabled={disabled} onChange={(event) => set("type_mode", event.target.value)} value={settings.type_mode}>
            <option value="coarse">2 bánh / 4 bánh</option>
            <option value="strict">Khớp đúng loại</option>
            <option value="off">Không lọc loại xe</option>
          </select>
        </label>
        <label><span className="lbl">Cùng hướng: tự ghép</span>{number("same_view_thr_auto", { max: "1", min: "0", step: "0.01" })}</label>
        <label><span className="lbl">Cùng hướng: ứng viên</span>{number("same_view_thr_candidate", { max: "1", min: "0", step: "0.01" })}</label>
        <label><span className="lbl">Khác hướng: tự ghép</span>{number("cross_view_thr_auto", { max: "1", min: "0", step: "0.01" })}</label>
        <label><span className="lbl">Khác hướng: ứng viên</span>{number("cross_view_thr_candidate", { max: "1", min: "0", step: "0.01" })}</label>
      </div>
      <details className="nb-advanced">
        <summary>Nâng cao</summary>
        <div className="nb-settings">
          <label>
            <span className="lbl">Chế độ ghép</span>
            <select className="in" disabled={disabled} onChange={(event) => set("mode", event.target.value)} value={settings.mode}>
              <option value="hybrid">Kết hợp 2 mô hình (khuyên dùng)</option>
              <option value="single">Chỉ dùng 1 mô hình</option>
            </select>
          </label>
          <label className="cam-check-item">
            <input checked={Boolean(settings.mutual_enabled)} disabled={disabled} onChange={(event) => set("mutual_enabled", event.target.checked)} type="checkbox" />
            <span>Chỉ ghép khi hai xe chọn nhau</span>
          </label>
          <label className="cam-check-item">
            <input checked={Boolean(settings.plate_enabled)} disabled={disabled} onChange={(event) => set("plate_enabled", event.target.checked)} type="checkbox" />
            <span>Ưu tiên ghép bằng biển số</span>
          </label>
        </div>
      </details>
    </>
  );
}

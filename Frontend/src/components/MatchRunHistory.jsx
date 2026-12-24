import { useMemo, useState } from "react";
import { AuthImage } from "./SharedUI.jsx";
import { formatDateTimeSeconds, formatTimeOnly } from "../lib/format.js";
import { labelColor, labelVehicleType } from "../lib/labels.js";

const PAGE_SIZE = 10;

function groupsFromRun(run, tracklets) {
  const groups = new Map();
  for (const item of run?.assignments || []) {
    if (!groups.has(item.global_id)) groups.set(item.global_id, { ...item, members: [] });
    const event = tracklets.get(item.tracklet_id);
    groups.get(item.global_id).members.push({ id: item.tracklet_id, ...event });
  }
  return Array.from(groups.values()).map((group) => ({
    ...group,
    members: group.members.sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || "")),
    signature: JSON.stringify(group.members.map((m) => m.id).sort()),
  })).sort((a, b) => a.global_id.localeCompare(b.global_id));
}

export default function MatchRunHistory({ runs, details }) {
  const [chosen, setChosen] = useState("");
  const [term, setTerm] = useState("");
  const [changesOnly, setChangesOnly] = useState(false);
  const [page, setPage] = useState(0);
  const active = runs.find((r) => r.is_active);
  const selected = runs.find((r) => String(r.id) === chosen) || active || runs[0];
  const reference = selected?.is_active ? runs.find((r) => r.run_version < selected.run_version) : active;
  const tracklets = useMemo(() => new Map(Object.entries(details)), [details]);
  const groups = useMemo(() => groupsFromRun(selected, tracklets), [selected, tracklets]);
  const comparison = useMemo(() => {
    const byMember = new Map();
    groupsFromRun(reference, tracklets).forEach((g) => g.members.forEach((m) => byMember.set(m.id, g)));
    return byMember;
  }, [reference, tracklets]);

  function changed(group) {
    return reference && comparison.get(group.members[0].id)?.signature !== group.signature;
  }

  if (!selected) return <span className="muted-hint">Chưa có lần chạy ghép nào.</span>;
  const q = term.toLowerCase().trim();
  const filtered = groups.filter((g) => {
    if (changesOnly && reference && !changed(g)) return false;
    return !q || [g.global_id, g.plate_text, g.vehicle_type, g.method,
      ...g.members.flatMap((m) => [m.id, m.cam_id, m.color, labelColor(m.color)])]
      .some((field) => field?.toLowerCase().includes(q));
  });
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const index = Math.min(page, pages - 1);

  return (
    <div className="match-history field-stack">
      <strong>Lịch sử các lần ghép ({runs.length})</strong>
      <div className="feature-toolbar">
        <select className="in" aria-label="Phiên bản ghép" value={selected.id}
          onChange={(e) => { setChosen(e.target.value); setPage(0); }}>
          {runs.map((run) => (
            <option key={run.id} value={run.id}>v{run.run_version} · {run.is_active ? "Đang dùng" : "Lịch sử"} · {run.params?.mode || "—"} · {formatDateTimeSeconds(run.created_at)}</option>
          ))}
        </select>
        <input type="search" className="in" aria-label="Tìm trong lần ghép" placeholder="Mã xe, biển số, camera, mã lượt ghi"
          value={term} onChange={(e) => { setTerm(e.target.value); setPage(0); }} />
        {reference && <label className="cam-check-item">
          <input type="checkbox" checked={changesOnly} onChange={(e) => { setChangesOnly(e.target.checked); setPage(0); }} />
          Chỉ nhóm khác v{reference.run_version}
        </label>}
      </div>
      <span className="muted-hint">v{selected.run_version} · {groups.length} nhóm xe · {selected.assignments?.length || 0} lượt ghi nhận
        {reference && " · " + groups.filter(changed).length + " nhóm khác thành viên so với v" + reference.run_version}
      </span>
      {filtered.length ? <div className="table-scroll">
        <table className="data-table">
          <thead><tr><th>Mã xe</th><th>Xe</th><th>Camera và mã lượt ghi</th><th>Cách ghép</th>
            {reference && <th>Đối chiếu v{reference.run_version}</th>}
          </tr></thead>
          <tbody>
            {filtered.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE).map((g) => (
              <tr key={g.global_id}>
                <td><strong>{g.global_id}</strong><span className="table-subtext">{g.members.length} lượt</span></td>
                <td><span className="plate-chip">{g.plate_text || "Chưa đọc"}</span>
                  <span className="table-subtext">{labelVehicleType(g.vehicle_type)}</span></td>
                <td>{g.members.map((m) => (
                  <div className="match-member" key={m.id}>
                    <AuthImage className="mini-crop" path={m.image_path} />
                    <span>{m.cam_id || "—"} · {m.id}
                      <span className="table-subtext">{formatTimeOnly(m.timestamp)} · {labelColor(m.color)}</span>
                    </span>
                  </div>
                ))}</td>
                <td>{g.method || "—"}<span className="table-subtext">Điểm thấp nhất {g.min_score ?? "—"}</span></td>
                {reference && <td>{changed(g) ? "Khác thành viên" : "Cùng thành viên"}
                  {Array.from(new Set(g.members.map((m) => comparison.get(m.id)?.global_id || "Chưa có"))).map((id) =>
                    <span className="table-subtext" key={id}>{id}</span>)}
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div> : <span>Không có nhóm xe phù hợp.</span>}
      {pages > 1 && <div className="feature-toolbar">
        <button className="btn btn-sm" disabled={!index} onClick={() => setPage(index - 1)}>Trước</button>
        <span>Trang {index + 1} / {pages}</span>
        <button className="btn btn-sm" disabled={index + 1 >= pages} onClick={() => setPage(index + 1)}>Sau</button>
      </div>}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { uploadVideo } from "../api.js";
import { getVietnamDatetimeLocal, toIsoVnOffset } from "../lib/format.js";

export const MAX_FILE_BYTES = 2560 * 1024 * 1024;

export default function ResumeBatch({ batch, cameras, onNotify, onRefresh, onBusy }) {
  const [camera, setCamera] = useState("");
  const [time, setTime] = useState(() => getVietnamDatetimeLocal());
  const [source, setSource] = useState("estimated");
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const controller = useRef(null);
  const picker = useRef(null);
  const used = new Set(batch.jobs.map((job) => job.camera_id.toLowerCase()));
  const duplicate = used.has(camera.trim().toLowerCase());
  const invalidFile = file && (!file.name.toLowerCase().endsWith(".mp4") || !file.size || file.size > MAX_FILE_BYTES);
  const busy = progress !== null;
  useEffect(() => () => {
    controller.current?.abort();
    controller.current = null;
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (controller.current || duplicate || !camera.trim() || !time || !file || invalidFile) return;
    const request = new AbortController();
    controller.current = request;
    const form = new FormData();
    form.append("batch_id", batch.batch_id);
    form.append("camera_id", camera.trim());
    form.append("start_time", toIsoVnOffset(time));
    form.append("start_time_source", source);
    form.append("video_file", file);
    setProgress(0);
    onBusy(true);
    try {
      await uploadVideo("/api/v1/jobs/upload", form, setProgress, { signal: request.signal });
      if (controller.current !== request) return;
      setFile(null);
      picker.current.value = "";
      setCamera("");
      onNotify(batch.jobs.length + 1 >= batch.total_jobs
        ? "Đã đủ video. Kiểm tra lại rồi bấm Chốt đợt."
        : "Đã thêm video vào đợt " + batch.batch_id + ".");
    } catch (err) {
      if (controller.current === request) {
        onNotify(request.signal.aborted ? "Đã hủy tải video lên." : err.message, !request.signal.aborted);
      }
    } finally {
      if (controller.current === request) {
        try {
          await onRefresh();
        } finally {
          controller.current = null;
          setProgress(null);
          onBusy(false);
        }
      }
    }
  }

  return (
    <form className="batch-resume field-stack" onSubmit={submit}>
      <strong>Tải tiếp video · Còn thiếu {batch.total_jobs - batch.jobs.length} video</strong>
      <div className="filter-row">
        <label><span className="lbl">Camera cần bổ sung</span>
          <input className="in" list="available-cameras" value={camera} required disabled={busy} maxLength={64}
            placeholder="Chọn hoặc nhập mã" onChange={(e) => setCamera(e.target.value)} />
          <datalist id="available-cameras">
            {cameras.filter((c) => !used.has(c.cam_id.toLowerCase())).map((c) =>
              <option value={c.cam_id} key={c.cam_id}>{c.cam_name}</option>)}
          </datalist>
        </label>
        <label><span className="lbl">Bắt đầu quay (GMT+7)</span>
          <input className="in" type="datetime-local" step="1" value={time} required disabled={busy} onChange={(e) => setTime(e.target.value)} />
        </label>
        <label><span className="lbl">Nguồn giờ</span>
          <select className="in" value={source} disabled={busy} onChange={(e) => setSource(e.target.value)}>
            <option value="estimated">Ước lượng</option>
            <option value="clock_on_frame">Đồng hồ trên video</option>
          </select>
        </label>
        <label><span className="lbl">Video MP4</span>
          <input ref={picker} className="in" type="file" required disabled={busy} accept=".mp4,video/mp4"
            onChange={(e) => setFile(e.target.files[0] || null)} />
        </label>
      </div>
      {duplicate && <div className="inline-error">Camera này đã có video trong đợt.</div>}
      {invalidFile && <div className="inline-error">Chọn tệp MP4 có dữ liệu và dung lượng tối đa 2,5 GB.</div>}
      <div className="feature-toolbar">
        {busy ? <>
          <progress value={progress} max="100" />
          <span>{progress}%</span>
          <button className="btn" type="button" onClick={() => controller.current?.abort()}>Hủy tải lên</button>
        </> : <button className="btn pri" disabled={!file || invalidFile || !camera.trim() || duplicate || !time}>Thêm video vào đợt</button>}
      </div>
    </form>
  );
}

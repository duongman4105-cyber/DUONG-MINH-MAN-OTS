import io
import json
import math
import threading
import uuid
import zipfile
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np
from sqlalchemy.orm import Session

import models
from config import (
    CROPS_DIR,
    MATCH_MAX_GAP_S,
    MATCH_PLATE_ENABLED,
    MATCH_THR_AUTO,
    MATCH_THR_CANDIDATE,
)
from database import SessionLocal
from services.matching import Matcher, load_tracklets

VN_TZ = timezone(timedelta(hours=7))
MAX_CROPS_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
_batch_matching_locks: Dict[str, Any] = {}
_batch_matching_locks_guard = threading.Lock()

# Giống app (runner_lib.keep_for_matching): chỉ ghép xe đang chạy và có mặt ít nhất 1,5 giây
MATCH_PREFILTER = {"moving_only": True, "min_duration_s": 1.5}


def prefilter_reason(
    tracklet: Dict[str, Any],
    prefilter: Dict[str, Any] = MATCH_PREFILTER,
) -> Optional[str]:
    """Lý do không đưa tracklet vào ghép: "dung_yen", "qua_ngan"; None = được ghép."""
    if prefilter.get("moving_only", True) and not tracklet.get("is_moving"):
        return "dung_yen"
    if (tracklet.get("duration_s") or 0) < prefilter.get("min_duration_s", 1.5):
        return "qua_ngan"
    return None


def _prefilter_skips(json_paths: List[str]) -> Dict[Tuple[str, Any], str]:
    skips: Dict[Tuple[str, Any], str] = {}
    for path in json_paths:
        with open(path, encoding="utf-8") as json_file:
            payload = json.load(json_file)
        for tracklet in payload.get("tracklets") or []:
            reason = prefilter_reason(tracklet)
            if reason:
                skips[(str(path), tracklet.get("tracklet_id"))] = reason
    return skips


def run_engine_matching(
    json_paths: List[str],
    config_dict: Dict[str, Any],
    decisions_path: Optional[str],
) -> Dict[str, Any]:
    """Run matching over original engine JSON files and return the match-1.0 result.

    Tracklets that are stationary or shorter than 1.5 s are left out, as the app does.
    """
    skips = _prefilter_skips(json_paths)
    tracklets = [
        tracklet
        for tracklet in load_tracklets(json_paths)
        if (tracklet["src"], tracklet["tracklet_id"]) not in skips
    ]
    if decisions_path:
        with open(decisions_path, encoding="utf-8") as decisions_file:
            decisions = json.load(decisions_file)
    else:
        decisions = []
    try:
        result = Matcher(config_dict).run(tracklets, decisions=decisions)
    except ValueError as error:
        raise ValueError(f"Lỗi cấu hình hoặc vector Re-ID: {error}") from error
    if result.get("schema") != "match-1.0":
        raise ValueError("Kết quả Matcher không đúng schema match-1.0.")
    reasons = list(skips.values())
    result["summary"]["loc_dung_yen"] = reasons.count("dung_yen")
    result["summary"]["loc_qua_ngan"] = reasons.count("qua_ngan")
    return result


# Cấu hình ghép đã đo: engine 0.3.3, cấu hình A + chọn nhau (32/54 trên 18 xe GT đợt 26/11)
HYBRID_033 = {
    "same_view":  {"model": "fastreid_sbs_r50ibn_veri", "thr_auto": 0.50, "thr_candidate": 0.40},
    "cross_view": {"model": "fastreid_sbs_r50ibn_veri", "thr_auto": 0.55, "thr_candidate": 0.45},
    "unknown_view": "cross_view",
    "ambiguous_margin": 0.4,
}
MUTUAL_033 = {"enabled": True, "floor": -0.5, "margin": 0.5}
PERSON_MODEL = "clipreid_person_vitb16"
PERSON_WEIGHT = 2.0


def build_matching_config(
    match_options: Optional[Dict[str, Any]],
    views: Dict[str, str],
    routes: List[Dict[str, Any]],
    overlaps: List[List[str]],
    declared_models: List[str],
) -> Dict[str, Any]:
    options = match_options or {}
    reid_model = options.get("reid_model")
    if not reid_model and declared_models:
        reid_model = declared_models[0]
    hybrid = deepcopy(HYBRID_033)
    mutual = deepcopy(MUTUAL_033)
    for view_name in ("same_view", "cross_view"):
        for threshold_name in ("thr_auto", "thr_candidate"):
            option_name = f"{view_name}_{threshold_name}"
            value = options.get(option_name)
            if value is not None:
                hybrid[view_name][threshold_name] = value
    mutual_enabled = options.get("mutual_enabled")
    if mutual_enabled is not None:
        mutual["enabled"] = mutual_enabled

    # Engine 0.3.5: Re-ID người + luật gộp nhóm. Tự động theo đợt: có vector người → bật, trọng số 2, "max";
    # đợt cũ chỉ có FastReID → tắt, "mean" (ghép lại ra y như lúc chạy bằng 0.3.3).
    has_person = PERSON_MODEL in (declared_models or [])
    person_enabled = options.get("person_enabled")
    if person_enabled is None:
        person_enabled = has_person
    hybrid["person"] = {
        "enabled": bool(person_enabled),
        "model": PERSON_MODEL,
        "weight": float(options.get("person_weight") or PERSON_WEIGHT),
    }
    group_rule = options.get("group_rule") or ("max" if has_person else "mean")

    config = {
        "thr_auto": MATCH_THR_AUTO,
        "thr_candidate": MATCH_THR_CANDIDATE,
        "max_gap_s": MATCH_MAX_GAP_S,
        "mode": options.get("mode", "hybrid"),
        "reid_model": reid_model,
        "hybrid": hybrid,
        "mutual": mutual,
        "group_rule": group_rule,
        "plate": {
            "enabled": options.get("plate_enabled", False),
        },
        "color": {"enabled": False},
        "views": views,
        "links": {
            "enabled": bool(routes or overlaps),
            "routes": routes,
            "allow_overlap": overlaps or False,
        },
    }
    if options.get("max_gap_s") is not None:
        config["max_gap_s"] = options["max_gap_s"]
    if options.get("type_mode") is not None:
        config["type"] = options["type_mode"]
    return config


def now_vn() -> datetime:
    return datetime.now(VN_TZ)


def now_vn_naive() -> datetime:
    """Giờ hiện tại theo múi giờ +07:00 dạng naive để lưu thống nhất trong MySQL."""
    return datetime.now(VN_TZ).replace(tzinfo=None)


def parse_vn_naive(ts_str: Optional[Union[str, datetime]]) -> datetime:
    """Chuyển chuỗi ISO (có +07:00 hoặc Z) về datetime naive theo giờ Việt Nam (+07:00)."""
    if not ts_str:
        return now_vn_naive()
    if isinstance(ts_str, datetime):
        dt = ts_str
    else:
        cleaned = str(ts_str).strip().replace("Z", "+00:00")
        dt = datetime.fromisoformat(cleaned)
    if dt.tzinfo is not None:
        dt = dt.astimezone(VN_TZ).replace(tzinfo=None)
    return dt


def to_vn_iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=VN_TZ)
    return dt.isoformat(timespec="milliseconds")


def _parse_embedding(raw: Any) -> Optional[List[float]]:
    if raw is None:
        return None
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return None
    if isinstance(raw, list) and raw and all(
        isinstance(value, (int, float)) and math.isfinite(value) for value in raw
    ):
        return raw
    return None


def ensure_camera_exists(db: Session, cam_id: str) -> None:
    if not db.query(models.Camera).filter(models.Camera.cam_id == cam_id).first():
        db.add(
            models.Camera(
                cam_id=cam_id,
                cam_name=cam_id,
                location="Chưa cập nhật",
                status="active",
            )
        )
        db.flush()


def cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    if len(vec_a) != len(vec_b):
        return 0.0
    a = np.asarray(vec_a, dtype=np.float32)
    b = np.asarray(vec_b, dtype=np.float32)
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom == 0.0:
        return 0.0
    return float(np.dot(a, b) / denom)


def match_or_create_global_id(
    db: Session,
    new_vector: Optional[List[float]],
    current_cam_id: str,
    plate_text: Optional[str] = None,
    plate_conf: Optional[float] = None,
    reference_time: Optional[datetime] = None,
    threshold: float = 0.55,
    min_plate_conf: float = 0.85,
    window_minutes: int = 15,
) -> Tuple[str, float, bool, str]:
    """Dùng cho API lẻ /api/v1/features (có lọc theo cửa sổ thời gian ±15 phút)."""
    ref_ts = reference_time or now_vn_naive()
    t_min = ref_ts - timedelta(minutes=window_minutes)
    t_max = ref_ts + timedelta(minutes=window_minutes)

    if plate_text and plate_conf is not None and plate_conf >= min_plate_conf:
        clean_plate = plate_text.strip().upper()
        matched_plate_event = (
            db.query(models.Event)
            .join(models.Vehicle, models.Event.vehicle_id == models.Vehicle.vehicle_id)
            .filter(
                models.Event.cam_id != current_cam_id,
                models.Event.global_id.isnot(None),
                models.Event.timestamp >= t_min,
                models.Event.timestamp <= t_max,
                models.Vehicle.plate_text == clean_plate,
            )
            .first()
        )
        if matched_plate_event and matched_plate_event.global_id:
            return matched_plate_event.global_id, 1.0, True, "plate_match"

    if new_vector:
        candidates = (
            db.query(models.FeatureVector, models.Event)
            .join(
                models.Event,
                (models.FeatureVector.vehicle_id == models.Event.vehicle_id)
                & (models.FeatureVector.cam_id == models.Event.cam_id),
            )
            .filter(
                models.FeatureVector.cam_id != current_cam_id,
                models.Event.global_id.isnot(None),
                models.Event.timestamp >= t_min,
                models.Event.timestamp <= t_max,
            )
            .all()
        )

        best_score = -1.0
        best_global_id: Optional[str] = None

        for feat, ev in candidates:
            feat_vec = _parse_embedding(feat.embedding_data)
            if feat_vec is None:
                continue
            score = cosine_similarity(new_vector, feat_vec)
            if score > best_score:
                best_score = score
                best_global_id = ev.global_id

        if best_score >= threshold and best_global_id:
            return best_global_id, round(best_score, 4), True, "reid_vector"

        return f"G_{uuid.uuid4().hex[:6].upper()}", round(max(best_score, 0.0), 4), False, "new_vehicle"

    return f"G_{uuid.uuid4().hex[:6].upper()}", 0.0, False, "no_embedding"


def ingest_ai_v1_payload(
    db: Session,
    payload: Dict[str, Any],
    zip_bytes: Optional[bytes] = None,
    cam_id_override: Optional[str] = None,
    batch_id: Optional[str] = None,
    job_id: Optional[str] = None,
    skip_stationary: bool = True,
    crops_zip_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Chỉ nạp dữ liệu JSON v1.0 + giải nén _crops.zip vào MySQL (KHÔNG nối global_id ngay).
    Bước ghép chéo camera sẽ chạy nền theo cả đợt (batch_id) bằng g310/matching.py.
    """
    clean_override = (
        cam_id_override.strip()
        if cam_id_override and cam_id_override.strip().lower() != "string"
        else None
    )
    video_meta = payload.get("video")
    if video_meta is None:
        video_meta = {}
    if not isinstance(video_meta, dict):
        raise ValueError("video phải là một object")
    cam_id = (
        clean_override
        or video_meta.get("camera_id")
        or payload.get("camera_id")
        or payload.get("cam_id")
        or "CAM_UNKNOWN"
    )
    video_id = video_meta.get("video_id")

    ensure_camera_exists(db, cam_id)

    # Giải nén ảnh crop (trong zip đã có thư mục crops/, chỉ lấy basename để tránh crops/crops/)
    extracted_crops = 0
    if zip_bytes is not None and crops_zip_path is not None:
        raise ValueError("Chỉ truyền zip_bytes hoặc crops_zip_path")
    zip_source = crops_zip_path or (io.BytesIO(zip_bytes) if zip_bytes else None)
    if zip_source is not None:
        with zipfile.ZipFile(zip_source, "r") as zf:
            crop_members = [
                    member
                    for member in zf.infolist()
                    if not member.is_dir()
                    and member.filename.lower().endswith((".jpg", ".png", ".webp"))
            ]
            total_uncompressed = sum(member.file_size for member in crop_members)
            if total_uncompressed > MAX_CROPS_UNCOMPRESSED_BYTES:
                    raise ValueError(
                        "Tổng dung lượng crop giải nén vượt quá giới hạn 200 MB"
                    )

            extracted_bytes = 0
            for member in crop_members:
                    filename = Path(member.filename).name
                    crop_path = CROPS_DIR / filename
                    size_limit_exceeded = False
                    with zf.open(member, "r") as source, crop_path.open("wb") as target:
                        while True:
                            chunk = source.read(1024 * 1024)
                            if not chunk:
                                break
                            if extracted_bytes + len(chunk) > MAX_CROPS_UNCOMPRESSED_BYTES:
                                size_limit_exceeded = True
                                break
                            target.write(chunk)
                            extracted_bytes += len(chunk)
                    if size_limit_exceeded:
                        crop_path.unlink(missing_ok=True)
                        raise ValueError(
                            "Tổng dung lượng crop giải nén vượt quá giới hạn 200 MB"
                        )
                    extracted_crops += 1

    tracklets = payload.get("tracklets", [])
    if not isinstance(tracklets, list):
        raise ValueError("tracklets phải là một mảng")
    saved_count = 0
    skipped_stationary = 0
    skipped_duplicates = 0

    for t in tracklets:
        if not isinstance(t, dict) or not t.get("tracklet_id"):
            raise ValueError("Mỗi tracklet phải là một object có tracklet_id")
        is_moving = bool(t.get("is_moving", True))
        if skip_stationary and not is_moving:
            skipped_stationary += 1
            continue

        veh_id = str(t["tracklet_id"])

        # Chống nạp trùng theo cặp (cam_id, vehicle_id)
        exists = (
            db.query(models.Event)
            .filter(models.Event.cam_id == cam_id, models.Event.vehicle_id == veh_id)
            .first()
        )
        if exists:
            skipped_duplicates += 1
            continue

        raw_plate = t.get("plate_text")
        plate_text = str(raw_plate).strip().upper() if raw_plate else None
        plate_conf = t.get("plate_conf")
        color = t.get("color")
        color_conf = t.get("color_conf")
        v_type = t.get("vehicle_type") or "unknown"
        type_conf = t.get("type_conf")

        embeddings = t.get("embeddings", [])
        if embeddings is None:
            embeddings = []
        if not isinstance(embeddings, list):
            raise ValueError(f"embeddings của tracklet {veh_id} phải là một mảng")
        validated_embeddings = []
        for embedding in embeddings:
            if not isinstance(embedding, dict):
                raise ValueError(f"Embedding của tracklet {veh_id} không hợp lệ")
            raw_vector = embedding.get("vector", [])
            if not isinstance(raw_vector, list):
                raise ValueError(f"Vector của tracklet {veh_id} phải là một mảng")
            dimension = embedding.get("dim", len(raw_vector))
            if type(dimension) is not int or dimension < 0 or len(raw_vector) != dimension:
                raise ValueError(f"Dim vector không khớp với tracklet {veh_id}")
            try:
                vector_values = [float(value) for value in raw_vector]
            except (TypeError, ValueError):
                raise ValueError(f"Vector của tracklet {veh_id} chứa giá trị không phải số")
            if not all(math.isfinite(value) for value in vector_values):
                raise ValueError(f"Vector của tracklet {veh_id} chứa NaN hoặc Infinity")
            n_crops = embedding.get("n_crops", 0)
            if type(n_crops) is not int or n_crops < 0:
                raise ValueError(f"n_crops không hợp lệ cho tracklet {veh_id}")
            validated_embeddings.append(
                {
                    "model_name": str(
                        embedding.get("model")
                        or embedding.get("model_name")
                        or "unknown"
                    ),
                    "dim": dimension,
                    "n_crops": n_crops,
                    "vector": vector_values,
                }
            )
        emb0 = next((item for item in validated_embeddings if item["vector"]), None)
        vector = emb0["vector"] if emb0 else None
        n_crops = int(emb0.get("n_crops", 0)) if emb0 else 0

        existing_veh = (
            db.query(models.Vehicle).filter(models.Vehicle.vehicle_id == veh_id).first()
        )
        if not existing_veh:
            db.add(
                models.Vehicle(
                    vehicle_id=veh_id,
                    plate_text=plate_text,
                    plate_conf=plate_conf,
                    color=color,
                    color_conf=color_conf,
                    vehicle_type=v_type,
                    type_conf=type_conf,
                )
            )
        else:
            if plate_text:
                existing_veh.plate_text = plate_text
                existing_veh.plate_conf = plate_conf
            if color:
                existing_veh.color = color
                existing_veh.color_conf = color_conf
            if v_type and (not existing_veh.vehicle_type or existing_veh.vehicle_type == "unknown"):
                existing_veh.vehicle_type = v_type
                existing_veh.type_conf = type_conf

        db.flush()

        t_start_dt = parse_vn_naive(t.get("t_start"))
        t_end_dt = parse_vn_naive(t.get("t_end")) if t.get("t_end") else t_start_dt

        crop_rel = t.get("crop_file")
        crop_name = Path(crop_rel).name if crop_rel else None
        image_path = f"static/crops/{crop_name}" if crop_name else None
        conf_score = plate_conf if plate_conf is not None else type_conf

        db.add(
            models.Event(
                batch_id=batch_id,
                job_id=job_id,
                video_id=video_id,
                cam_id=cam_id,
                vehicle_id=veh_id,
                global_id=None,  # Để trống, chờ ghép cả đợt theo batch_id
                timestamp=t_start_dt,
                t_end=t_end_dt,
                entry_edge=t.get("entry_edge"),
                exit_edge=t.get("exit_edge"),
                is_moving=is_moving,
                n_crops=n_crops,
                image_path=image_path,
                confidence_score=conf_score,
            )
        )

        for embedding in validated_embeddings:
            if embedding["vector"]:
                db.add(
                    models.TrackletEmbedding(
                        tracklet_id=veh_id,
                        batch_id=batch_id,
                        job_id=job_id,
                        model_name=embedding["model_name"],
                        dim=embedding["dim"],
                        n_crops=embedding["n_crops"],
                        vector_json=embedding["vector"],
                    )
                )

        if vector:
            db.add(
                models.FeatureVector(
                    cam_id=cam_id,
                    vehicle_id=veh_id,
                    embedding_data=vector,
                )
            )

        saved_count += 1

    db.flush()
    return {
        "cam_id": cam_id,
        "video_id": video_id,
        "saved_tracklets": saved_count,
        "extracted_crops": extracted_crops,
        "skipped_stationary": skipped_stationary,
        "skipped_duplicates": skipped_duplicates,
    }


def run_batch_matching(
    db: Session,
    batch_id: str,
    cfg_override: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Chạy thuật toán Matcher (g310/matching.py) cho toàn bộ tracklet thuộc 1 batch_id."""
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise ValueError(f"Không tìm thấy batch_id={batch_id}")

    rows = (
        db.query(models.Event, models.Vehicle, models.FeatureVector)
        .outerjoin(models.Vehicle, models.Event.vehicle_id == models.Vehicle.vehicle_id)
        .outerjoin(
            models.FeatureVector,
            (models.Event.vehicle_id == models.FeatureVector.vehicle_id)
            & (models.Event.cam_id == models.FeatureVector.cam_id),
        )
        .filter(models.Event.batch_id == batch_id)
        .all()
    )

    TL: List[Dict[str, Any]] = []
    seen_ids = set()
    event_by_tid: Dict[str, models.Event] = {}

    for ev, veh, feat in rows:
        if ev.vehicle_id in seen_ids:
            continue
        seen_ids.add(ev.vehicle_id)
        event_by_tid[ev.vehicle_id] = ev

        t_start_dt = (ev.timestamp or now_vn_naive()).replace(tzinfo=VN_TZ)
        t_end_dt = (ev.t_end or ev.timestamp or now_vn_naive()).replace(tzinfo=VN_TZ)
        raw_vec = _parse_embedding(feat.embedding_data) if feat else None

        TL.append(
            {
                "tracklet_id": ev.vehicle_id,
                "vehicle_type": (veh.vehicle_type if veh else None) or "unknown",
                "color": veh.color if veh else None,
                "color_conf": veh.color_conf if veh else None,
                "plate_text": veh.plate_text if veh else None,
                "plate_conf": veh.plate_conf if veh else None,
                "entry_edge": ev.entry_edge,
                "exit_edge": ev.exit_edge,
                "crop_file": ev.image_path,
                "is_moving": bool(ev.is_moving),
                "camera_id": ev.cam_id,
                "video_id": ev.video_id,
                "src": None,
                "t_start": t_start_dt.isoformat(timespec="milliseconds"),
                "t_end": t_end_dt.isoformat(timespec="milliseconds"),
                "t0": t_start_dt.timestamp(),
                "t1": t_end_dt.timestamp(),
                "vec": np.asarray(raw_vec, dtype=np.float32) if raw_vec is not None else None,
                "n_crops": int(ev.n_crops or (1 if raw_vec is not None else 0)),
            }
        )

    # Nạp các quyết định người dùng đã duyệt (same / different) trước đó trong batch
    decided_rows = (
        db.query(models.MatchCandidate)
        .filter(
            models.MatchCandidate.batch_id == batch_id,
            models.MatchCandidate.status.in_(["same", "different"]),
        )
        .all()
    )
    decisions = [
        {"tracklet_a": r.tracklet_a, "tracklet_b": r.tracklet_b, "decision": r.status}
        for r in decided_rows
    ]
    decided_pairs = {tuple(sorted([r.tracklet_a, r.tracklet_b])) for r in decided_rows}

    cfg = {
        "thr_auto": MATCH_THR_AUTO,
        "thr_candidate": MATCH_THR_CANDIDATE,
        "max_gap_s": MATCH_MAX_GAP_S,
        "plate": {"enabled": MATCH_PLATE_ENABLED},
    }
    if cfg_override:
        cfg.update(cfg_override)

    res = Matcher(cfg).run(TL, decisions=decisions)

    # Ánh xạ method theo từng global_id và gắn tiền tố batch_id để không trùng giữa các đợt
    method_by_gid = {v["global_id"]: v.get("method") for v in res["vehicles"]}
    for tid, raw_gid in res["tracklet_to_global"].items():
        ev = event_by_tid.get(tid)
        if ev:
            ev.global_id = f"{batch_id}_{raw_gid}"
            ev.match_method = method_by_gid.get(raw_gid)

    # Xóa ứng viên pending cũ và lưu danh sách ứng viên pending mới (giữ nguyên các cặp đã duyệt)
    db.query(models.MatchCandidate).filter(
        models.MatchCandidate.batch_id == batch_id,
        models.MatchCandidate.status == "pending",
    ).delete(synchronize_session=False)

    for cd in res["candidates"]:
        pair_key = tuple(sorted([cd["tracklet_a"], cd["tracklet_b"]]))
        if pair_key in decided_pairs:
            continue
        db.add(
            models.MatchCandidate(
                batch_id=batch_id,
                tracklet_a=cd["tracklet_a"],
                tracklet_b=cd["tracklet_b"],
                camera_a=cd["camera_a"],
                camera_b=cd["camera_b"],
                crop_a=cd.get("crop_a"),
                crop_b=cd.get("crop_b"),
                score=float(cd["score"]),
                gap_s=float(cd["gap_s"]),
                kind=cd.get("kind"),
                global_id_a=f"{batch_id}_{cd['global_id_a']}" if cd.get("global_id_a") else None,
                global_id_b=f"{batch_id}_{cd['global_id_b']}" if cd.get("global_id_b") else None,
                status="pending",
            )
        )

    batch.match_status = "done"
    batch.match_summary = res["summary"]
    batch.match_error = None
    db.commit()
    return res["summary"]


def run_batch_matching_background(batch_id: str) -> None:
    """Chạy nền bằng Session riêng (không dùng lại request session để tránh lỗi đóng kết nối)."""
    with _batch_matching_locks_guard:
        batch_lock = _batch_matching_locks.setdefault(batch_id, threading.Lock())

    with batch_lock:
        db = SessionLocal()
        try:
            run_batch_matching(db, batch_id)
        except Exception as e:
            db.rollback()
            batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
            if batch:
                batch.match_status = "failed"
                batch.match_error = str(e)[:4000]
                db.commit()
        finally:
            db.close()
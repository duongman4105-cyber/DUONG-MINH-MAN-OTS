import json
import logging
import tempfile
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from pathlib import PurePosixPath
from typing import Optional

from fastapi import (
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    status,
    UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

import models
import schemas
from auth import (
    create_access_token,
    ensure_default_admin,
    get_current_user,
    get_current_user_for_media,
    hash_password,
    log_audit,
    require_admin,
    verify_password,
)
from config import (
    CORS_ORIGINS,
    CROPS_DIR,
    HEARTBEAT_OFFLINE_SEC,
    JOB_MAX_RETRIES,
    JOB_TIMEOUT_SEC,
    MAX_CAMERAS,
    MAX_PENDING_JOBS,
    MAX_UPLOAD_MB,
    UPLOADS_DIR,
    WORKER_API_KEY,
)
from database import SessionLocal, engine, get_db
from services.tracking_logic import (
    ensure_camera_exists,
    ingest_ai_v1_payload,
    match_or_create_global_id,
    now_vn_naive,
    parse_vn_naive,
    run_batch_matching_background,
    to_vn_iso,
)

logger = logging.getLogger(__name__)
MAX_CROPS_ZIP_BYTES = 100 * 1024 * 1024

models.Base.metadata.create_all(bind=engine)

with SessionLocal() as _init_db:
    ensure_default_admin(_init_db)

app = FastAPI(title="MTMCT Backend API", version="2.1.0")


@app.on_event("startup")
def recover_interrupted_batch_matches():
    with SessionLocal() as db:
        interrupted_batches = (
            db.query(models.Batch)
            .filter(models.Batch.match_status == "matching")
            .all()
        )
        for interrupted_batch in interrupted_batches:
            interrupted_batch.match_status = "failed"
            interrupted_batch.match_error = "Ghép liên camera bị gián đoạn do Backend khởi động lại"
            logger.warning(
                "Reset interrupted batch matching after startup: batch_id=%s",
                interrupted_batch.batch_id,
            )
        if interrupted_batches:
            db.commit()


app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=CORS_ORIGINS != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health", tags=["System"])
def health_check():
    return {"status": "ok", "version": "2.1.0", "server_time": to_vn_iso(now_vn_naive())}


# =====================================================================
# HELPERS: BẢO MẬT WORKER, ĐƯỜNG DẪN CROP & QUẢN LÝ JOB TREO
# =====================================================================

def verify_worker_key(x_api_key: Optional[str] = Header(None, alias="X-API-Key")) -> str:
    if not x_api_key or x_api_key != WORKER_API_KEY:
        raise HTTPException(status_code=401, detail="Thiếu hoặc sai X-API-Key")
    return x_api_key


def _clean_optional_str(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    cleaned = value.strip()
    if not cleaned or cleaned.lower() == "string":
        return None
    return cleaned


def _to_crop_url(image_path: Optional[str]) -> Optional[str]:
    if not image_path:
        return None
    return f"/api/v1/crops/{Path(image_path).name}"


def _crop_file_to_delete(image_path: Optional[str]) -> Optional[Path]:
    if not image_path:
        return None

    crop_dir = CROPS_DIR.resolve()
    normalized = image_path.replace("\\", "/")
    raw_path = Path(normalized)
    if raw_path.is_absolute():
        candidate = raw_path.resolve()
    else:
        parts = PurePosixPath(normalized).parts
        if (
            not parts
            or any(part in (".", "..") for part in parts)
            or not (
                len(parts) == 1
                or parts[0:2] == ("static", "crops") and len(parts) == 3
                or parts[0] == "crops" and len(parts) == 2
            )
        ):
            return None
        candidate = (crop_dir / parts[-1]).resolve()

    try:
        candidate.relative_to(crop_dir)
    except ValueError:
        return None
    return candidate


def _managed_file_to_delete(file_path: Optional[str], managed_dir: Path) -> Optional[Path]:
    if not file_path:
        return None
    candidate = Path(file_path).resolve()
    try:
        candidate.relative_to(managed_dir.resolve())
    except ValueError:
        return None
    return candidate


def _save_crops_zip_to_temp(upload: UploadFile) -> Optional[Path]:
    temp_path: Optional[Path] = None
    total_written = 0
    try:
        with tempfile.NamedTemporaryFile(prefix="crops-", suffix=".zip", delete=False) as temp_file:
            temp_path = Path(temp_file.name)
            while True:
                chunk = upload.file.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > MAX_CROPS_ZIP_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="File crops.zip vượt quá giới hạn 100 MB.",
                    )
                temp_file.write(chunk)
    except Exception:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        raise

    if total_written == 0:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        return None
    return temp_path


def _upsert_worker_heartbeat(
    db: Session,
    worker_id: str,
    current_job_id: Optional[str] = None,
    progress: Optional[int] = None,
) -> None:
    now = now_vn_naive()
    hb = (
        db.query(models.WorkerHeartbeat)
        .filter(models.WorkerHeartbeat.worker_id == worker_id)
        .first()
    )
    if not hb:
        hb = models.WorkerHeartbeat(
            worker_id=worker_id,
            current_job_id=current_job_id,
            progress=progress,
            last_seen_at=now,
        )
        db.add(hb)
        db.flush()
    else:
        hb.last_seen_at = now
        hb.current_job_id = current_job_id
        hb.progress = progress


def reclaim_stale_jobs(db: Session) -> int:
    cutoff = now_vn_naive() - timedelta(seconds=JOB_TIMEOUT_SEC)
    stale_jobs = db.query(models.Job).filter(models.Job.status == "processing").all()
    reclaimed = 0
    for job in stale_jobs:
        last_ping = job.last_heartbeat_at or job.started_at or job.updated_at
        if last_ping and last_ping < cutoff:
            job.retry_count = (job.retry_count or 0) + 1
            job.worker_id = None
            job.progress = None
            if job.retry_count >= JOB_MAX_RETRIES:
                job.status = "failed"
                job.error_message = (
                    f"Job bị treo quá {JOB_MAX_RETRIES} lần (quá {JOB_TIMEOUT_SEC}s không có heartbeat)"
                )
            else:
                job.status = "pending"
                job.error_message = f"Tự trả về hàng chờ lần {job.retry_count} do worker mất tín hiệu"
            reclaimed += 1
    if reclaimed:
        db.flush()
    return reclaimed


def _maybe_trigger_batch_matching(
    db: Session,
    batch_id: Optional[str],
    background_tasks: BackgroundTasks,
) -> bool:
    if not batch_id:
        return False
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch or batch.match_status == "matching":
        return False

    jobs = db.query(models.Job).filter(models.Job.batch_id == batch_id).all()
    if not jobs:
        return False

    all_done = all(j.status == "done" for j in jobs)
    reached_target = batch.is_sealed or (batch.total_jobs > 0 and len(jobs) >= batch.total_jobs)

    if all_done and reached_target:
        batch.is_sealed = True
        batch.match_status = "matching"
        db.commit()
        background_tasks.add_task(run_batch_matching_background, batch_id)
        return True
    return False


# =====================================================================
# 0. XÁC THỰC JWT, QUẢN LÝ NGƯỜI DÙNG, AUDIT LOGS & ẢNH CROP BẢO MẬT
# =====================================================================

@app.post("/api/v1/auth/login", tags=["Auth & Users"])
def login(req: schemas.LoginRequest, request: Request, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.username == req.username.strip()).first()
    if not user or not verify_password(req.password, user.password_hash):
        log_audit(db, action="LOGIN_FAILED", username_fallback=req.username.strip(), request=request)
        db.commit()
        raise HTTPException(status_code=401, detail="Sai tên đăng nhập hoặc mật khẩu")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Tài khoản đã bị khóa")

    token = create_access_token(user)
    log_audit(db, action="LOGIN_SUCCESS", user=user, request=request)
    db.commit()
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "role": user.role,
        },
    }


@app.get("/api/v1/auth/me", tags=["Auth & Users"])
def get_me(current_user: models.User = Depends(get_current_user)):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "full_name": current_user.full_name,
        "role": current_user.role,
        "is_active": current_user.is_active,
    }


@app.post("/api/v1/auth/change-password", tags=["Auth & Users"])
def change_password(
    req: schemas.ChangePasswordRequest,
    request: Request,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not verify_password(req.old_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Mật khẩu hiện tại không chính xác")
    if req.old_password == req.new_password:
        raise HTTPException(status_code=400, detail="Mật khẩu mới phải khác mật khẩu hiện tại")

    current_user.password_hash = hash_password(req.new_password)
    log_audit(
        db,
        action="CHANGE_PASSWORD",
        user=current_user,
        target_type="user",
        target_id=current_user.id,
        request=request,
    )
    db.commit()
    return {"status": "success", "message": "Đổi mật khẩu thành công"}


@app.get("/api/v1/users", tags=["Auth & Users"])
def list_users(
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    users = db.query(models.User).order_by(models.User.id.asc()).all()
    return {
        "status": "success",
        "total": len(users),
        "data": [
            {
                "id": u.id,
                "username": u.username,
                "full_name": u.full_name,
                "role": u.role,
                "is_active": u.is_active,
                "created_at": to_vn_iso(u.created_at),
            }
            for u in users
        ],
    }


@app.post("/api/v1/users", tags=["Auth & Users"])
def create_user(
    req: schemas.UserCreate,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    uname = req.username.strip()
    if db.query(models.User).filter(models.User.username == uname).first():
        raise HTTPException(status_code=409, detail=f"Tài khoản '{uname}' đã tồn tại")
    new_user = models.User(
        username=uname,
        password_hash=hash_password(req.password),
        full_name=_clean_optional_str(req.full_name) or uname,
        role=req.role,
        is_active=True,
    )
    db.add(new_user)
    db.flush()
    log_audit(
        db,
        action="CREATE_USER",
        user=current_user,
        target_type="user",
        target_id=str(new_user.id),
        detail={"username": new_user.username, "role": new_user.role},
        request=request,
    )
    db.commit()
    return {"status": "success", "id": new_user.id, "username": new_user.username, "role": new_user.role}


@app.patch("/api/v1/users/{user_id}", tags=["Auth & Users"])
def update_user(
    user_id: int,
    req: schemas.UserUpdate,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    target = db.query(models.User).filter(models.User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")

    if target.id == current_user.id:
        if req.is_active is False:
            raise HTTPException(status_code=400, detail="Không thể tự khóa tài khoản đang đăng nhập")
        if req.role is not None and req.role != "admin":
            raise HTTPException(status_code=400, detail="Không thể tự hạ quyền tài khoản đang đăng nhập")

    changes = {}
    if req.full_name is not None:
        target.full_name = req.full_name.strip()
        changes["full_name"] = target.full_name
    if req.role is not None:
        target.role = req.role
        changes["role"] = target.role
    if req.is_active is not None:
        target.is_active = req.is_active
        changes["is_active"] = target.is_active
    if req.password:
        target.password_hash = hash_password(req.password)
        changes["password_changed"] = True

    log_audit(
        db,
        action="UPDATE_USER",
        user=current_user,
        target_type="user",
        target_id=str(target.id),
        detail=changes,
        request=request,
    )
    db.commit()
    return {"status": "success", "id": target.id, "role": target.role, "is_active": target.is_active}


@app.get("/api/v1/audit-logs", tags=["Auth & Users"])
def list_audit_logs(
    action: Optional[str] = Query(None),
    username: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    q = db.query(models.AuditLog)
    if action:
        q = q.filter(models.AuditLog.action == action.strip())
    if username:
        q = q.filter(models.AuditLog.username == username.strip())
    total = q.count()
    logs = q.order_by(models.AuditLog.id.desc()).offset(offset).limit(limit).all()
    return {
        "status": "success",
        "total": total,
        "limit": limit,
        "offset": offset,
        "data": [
            {
                "id": l.id,
                "user_id": l.user_id,
                "username": l.username,
                "action": l.action,
                "target_type": l.target_type,
                "target_id": l.target_id,
                "detail": l.detail,
                "ip_address": l.ip_address,
                "created_at": to_vn_iso(l.created_at),
            }
            for l in logs
        ],
    }


@app.get("/api/v1/crops/{filename:path}", tags=["Protected Media"])
def get_protected_crop(
    filename: str,
    current_user: models.User = Depends(get_current_user_for_media),
):
    clean_name = Path(filename).name
    if not clean_name:
        raise HTTPException(status_code=404, detail="Không tìm thấy ảnh crop")

    base_dir = CROPS_DIR.resolve()
    target_path = (base_dir / clean_name).resolve()
    if target_path.parent != base_dir or not target_path.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy ảnh crop")

    ext = target_path.suffix.lower()
    media_type = "image/png" if ext == ".png" else ("image/webp" if ext == ".webp" else "image/jpeg")
    return FileResponse(path=str(target_path), media_type=media_type)


# =====================================================================
# 1. QUẢN LÝ CAMERA & BATCH (CHO FRONTEND)
# =====================================================================

@app.get("/api/v1/cameras", tags=["Cameras"])
def list_cameras(
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cams = db.query(models.Camera).all()
    return {"status": "success", "total": len(cams), "max_cameras": MAX_CAMERAS, "data": cams}


@app.post("/api/v1/cameras", tags=["Cameras"])
def create_camera(
    cam: schemas.CameraCreate,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    if db.query(models.Camera).filter(models.Camera.cam_id == cam.cam_id).first():
        raise HTTPException(status_code=409, detail=f"Camera {cam.cam_id} đã tồn tại")
    if db.query(models.Camera).count() >= MAX_CAMERAS:
        raise HTTPException(status_code=400, detail=f"Hệ thống chỉ cho phép tối đa {MAX_CAMERAS} camera.")
    new_cam = models.Camera(**cam.model_dump())
    db.add(new_cam)
    log_audit(db, action="CREATE_CAMERA", user=current_user, target_type="camera", target_id=cam.cam_id, request=request)
    db.commit()
    return {"status": "success", "camera": cam}


@app.get(
    "/api/v1/stats/overview",
    tags=["Dashboard"],
    response_model=schemas.OverviewStats,
)
def get_overview_stats(
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    job_status_counts = {
        job_status: db.query(models.Job).filter(models.Job.status == job_status).count()
        for job_status in ("pending", "processing", "done", "failed")
    }
    return {
        "total_cameras": db.query(models.Camera).count(),
        "total_batches": db.query(models.Batch).count(),
        "total_jobs": db.query(models.Job).count(),
        "pending_jobs": job_status_counts["pending"],
        "processing_jobs": job_status_counts["processing"],
        "done_jobs": job_status_counts["done"],
        "failed_jobs": job_status_counts["failed"],
        "total_events": db.query(models.Event).count(),
        "pending_candidates": db.query(models.MatchCandidate)
        .filter(models.MatchCandidate.status == "pending")
        .count(),
    }


@app.get("/api/v1/batches", tags=["Batches & Jobs"])
def list_batches(
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    reclaim_stale_jobs(db)
    db.commit()
    q = db.query(models.Batch)
    total = q.count()
    batches = q.order_by(models.Batch.created_at.desc()).offset(offset).limit(limit).all()
    job_stats = {}
    if batches:
        job_stats = {
            batch_id: {
                "uploaded_jobs": uploaded_jobs,
                "done_jobs": done_jobs,
                "failed_jobs": failed_jobs,
            }
            for batch_id, uploaded_jobs, done_jobs, failed_jobs in (
                db.query(
                    models.Job.batch_id,
                    func.count(models.Job.job_id),
                    func.sum(case((models.Job.status == "done", 1), else_=0)),
                    func.sum(case((models.Job.status == "failed", 1), else_=0)),
                )
                .filter(models.Job.batch_id.in_([batch.batch_id for batch in batches]))
                .group_by(models.Job.batch_id)
                .all()
            )
        }
    data = []
    for b in batches:
        stats = job_stats.get(
            b.batch_id,
            {"uploaded_jobs": 0, "done_jobs": 0, "failed_jobs": 0},
        )
        data.append(
            {
                "batch_id": b.batch_id,
                "name": b.name,
                "total_jobs": b.total_jobs,
                **stats,
                "is_sealed": b.is_sealed,
                "match_status": b.match_status,
                "match_summary": b.match_summary,
                "created_at": to_vn_iso(b.created_at),
            }
        )
    return {"status": "success", "total": total, "limit": limit, "offset": offset, "data": data}


@app.post("/api/v1/batches", tags=["Batches & Jobs"])
def create_batch(
    req: schemas.BatchCreate,
    request: Request,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    batch_id = _clean_optional_str(req.batch_id) or f"batch_{uuid.uuid4().hex[:8]}"
    if db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first():
        raise HTTPException(status_code=409, detail=f"Batch {batch_id} đã tồn tại")
    batch = models.Batch(
        batch_id=batch_id,
        name=_clean_optional_str(req.name) or batch_id,
        total_jobs=req.total_jobs,
        is_sealed=False,
        match_status="waiting",
    )
    db.add(batch)
    log_audit(
        db,
        action="CREATE_BATCH",
        user=current_user,
        target_type="batch",
        target_id=batch_id,
        detail={"name": batch.name, "total_jobs": batch.total_jobs},
        request=request,
    )
    db.commit()
    return {
        "status": "success",
        "batch_id": batch.batch_id,
        "total_jobs": batch.total_jobs,
        "match_status": batch.match_status,
    }


@app.post("/api/v1/batches/{batch_id}/seal", tags=["Batches & Jobs"])
def seal_batch(
    batch_id: str,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    actual_jobs = db.query(models.Job).filter(models.Job.batch_id == batch_id).count()
    batch.total_jobs = actual_jobs
    batch.is_sealed = True
    log_audit(db, action="SEAL_BATCH", user=current_user, target_type="batch", target_id=batch_id, request=request)
    db.commit()
    triggered = _maybe_trigger_batch_matching(db, batch_id, background_tasks)
    return {
        "status": "success",
        "batch_id": batch_id,
        "total_jobs": actual_jobs,
        "matching_triggered": triggered,
    }


@app.post("/api/v1/batches/{batch_id}/match", tags=["Batches & Jobs"])
def trigger_batch_match_manually(
    batch_id: str,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    batch.match_status = "matching"
    log_audit(db, action="MANUAL_MATCH_BATCH", user=current_user, target_type="batch", target_id=batch_id, request=request)
    db.commit()
    background_tasks.add_task(run_batch_matching_background, batch_id)
    return {"status": "success", "batch_id": batch_id, "match_status": "matching"}


@app.get("/api/v1/batches/{batch_id}", tags=["Batches & Jobs"])
def get_batch_status(
    batch_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    reclaim_stale_jobs(db)
    db.commit()
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    jobs = (
        db.query(models.Job)
        .filter(models.Job.batch_id == batch_id)
        .order_by(models.Job.created_at.asc())
        .all()
    )
    return {
        "batch_id": batch.batch_id,
        "name": batch.name,
        "total_jobs": batch.total_jobs,
        "is_sealed": batch.is_sealed,
        "match_status": batch.match_status,
        "match_summary": batch.match_summary,
        "match_error": batch.match_error,
        "jobs": [
            {
                "job_id": j.job_id,
                "video_id": j.video_id,
                "camera_id": j.camera_id,
                "start_time": j.start_time,
                "status": j.status,
                "worker_id": j.worker_id,
                "progress": j.progress,
                "retry_count": j.retry_count,
                "error_message": j.error_message,
            }
            for j in jobs
        ],
    }


@app.delete(
    "/api/v1/batches/{batch_id}",
    tags=["Batches & Jobs"],
    response_model=schemas.BatchDeleteResponse,
)
def delete_batch(
    batch_id: str,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")

    jobs = db.query(models.Job).filter(models.Job.batch_id == batch_id).all()
    if batch.match_status == "matching" or any(job.status == "processing" for job in jobs):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Không thể xóa batch đang ghép hoặc còn job đang xử lý",
        )

    events = db.query(models.Event).filter(models.Event.batch_id == batch_id).all()
    event_ids = [event.event_id for event in events]
    crop_paths = {event.image_path for event in events if event.image_path}
    video_paths = {job.video_path for job in jobs if job.video_path}
    feature_vector_ids = [
        row[0]
        for row in db.query(models.FeatureVector.id)
        .join(
            models.Event,
            (models.FeatureVector.vehicle_id == models.Event.vehicle_id)
            & (models.FeatureVector.cam_id == models.Event.cam_id),
        )
        .filter(models.Event.batch_id == batch_id)
        .filter(
            ~db.query(models.Event.event_id)
            .filter(
                models.Event.vehicle_id == models.FeatureVector.vehicle_id,
                models.Event.cam_id == models.FeatureVector.cam_id,
                or_(
                    models.Event.batch_id != batch_id,
                    models.Event.batch_id.is_(None),
                ),
            )
            .correlate(models.FeatureVector)
            .exists()
        )
        .all()
    ]
    candidate_count = (
        db.query(models.MatchCandidate)
        .filter(models.MatchCandidate.batch_id == batch_id)
        .count()
    )

    if candidate_count:
        db.query(models.MatchCandidate).filter(
            models.MatchCandidate.batch_id == batch_id
        ).delete(synchronize_session=False)
    if feature_vector_ids:
        db.query(models.FeatureVector).filter(
            models.FeatureVector.id.in_(feature_vector_ids)
        ).delete(synchronize_session=False)
    if event_ids:
        db.query(models.Event).filter(
            models.Event.event_id.in_(event_ids)
        ).delete(synchronize_session=False)
    if jobs:
        db.query(models.Job).filter(models.Job.batch_id == batch_id).delete(
            synchronize_session=False
        )

    db.delete(batch)
    log_audit(
        db,
        action="DELETE_BATCH",
        user=current_user,
        target_type="batch",
        target_id=batch_id,
        detail={
            "deleted_jobs": len(jobs),
            "deleted_events": len(events),
            "deleted_candidates": candidate_count,
            "deleted_feature_vectors": len(feature_vector_ids),
        },
        request=request,
    )
    db.commit()

    files_to_delete = set()
    for image_path in crop_paths:
        if not db.query(models.Event.event_id).filter(
            models.Event.image_path == image_path
        ).first():
            path = _crop_file_to_delete(image_path)
            if path is not None:
                files_to_delete.add(path)
    for video_path in video_paths:
        if not db.query(models.Job.job_id).filter(
            models.Job.video_path == video_path
        ).first():
            path = _managed_file_to_delete(video_path, UPLOADS_DIR)
            if path is not None:
                files_to_delete.add(path)

    deleted_files = 0
    cleanup_failed = False
    for path in files_to_delete:
        try:
            if path.is_file():
                path.unlink()
                deleted_files += 1
        except OSError:
            cleanup_failed = True
            logger.exception("Could not remove managed file while deleting batch %s", batch_id)

    if cleanup_failed:
        raise HTTPException(
            status_code=500,
            detail="Batch đã xóa nhưng không thể dọn một số tệp tạm; cần kiểm tra log máy chủ",
        )

    return {
        "status": "success",
        "batch_id": batch_id,
        "deleted_jobs": len(jobs),
        "deleted_events": len(events),
        "deleted_candidates": candidate_count,
        "deleted_feature_vectors": len(feature_vector_ids),
        "deleted_files": deleted_files,
    }


# =====================================================================
# 2. UPLOAD VIDEO (.mp4 <= 2,5 GB) & TRẠNG THÁI WORKER
# =====================================================================

@app.post("/api/v1/jobs/upload", tags=["Batches & Jobs"])
def upload_video_job(
    request: Request,
    video_file: UploadFile = File(..., description="Chỉ nhận file .mp4 (tối đa 2560 MB)"),
    camera_id: str = Form(..., description="Mã camera (VD: CAM_01)"),
    start_time: str = Form(..., description="Giờ bắt đầu quay chuẩn ISO +07:00"),
    batch_id: Optional[str] = Form(None),
    video_id: Optional[str] = Form(None),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ext = Path(video_file.filename or "").suffix.lower()
    if ext != ".mp4":
        video_file.file.close()
        raise HTTPException(status_code=400, detail="Hệ thống chỉ chấp nhận định dạng video .mp4")

    cam_id_clean = camera_id.strip()
    start_time_clean = start_time.strip()
    if not cam_id_clean or not start_time_clean:
        video_file.file.close()
        raise HTTPException(status_code=400, detail="Thiếu camera_id hoặc start_time")

    reclaim_stale_jobs(db)
    pending_count = (
        db.query(models.Job)
        .filter(models.Job.status.in_(["pending", "processing"]))
        .count()
    )
    if pending_count >= MAX_PENDING_JOBS:
        video_file.file.close()
        raise HTTPException(
            status_code=429,
            detail=f"Hàng chờ đang đầy ({pending_count}/{MAX_PENDING_JOBS} clip). Vui lòng đợi AI xử lý bớt.",
        )

    if not db.query(models.Camera).filter(models.Camera.cam_id == cam_id_clean).first():
        if db.query(models.Camera).count() >= MAX_CAMERAS:
            video_file.file.close()
            raise HTTPException(status_code=400, detail=f"Đã đạt giới hạn tối đa {MAX_CAMERAS} camera.")
        ensure_camera_exists(db, cam_id_clean)

    batch_id_clean = _clean_optional_str(batch_id)
    if batch_id_clean:
        batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id_clean).first()
        if not batch:
            batch = models.Batch(
                batch_id=batch_id_clean,
                name=batch_id_clean,
                total_jobs=1,
                is_sealed=False,
                match_status="waiting",
            )
            db.add(batch)
            db.flush()
    else:
        batch_id_clean = f"batch_{uuid.uuid4().hex[:8]}"
        batch = models.Batch(
            batch_id=batch_id_clean,
            name=batch_id_clean,
            total_jobs=1,
            is_sealed=True,
            match_status="waiting",
        )
        db.add(batch)
        db.flush()

    job_id = f"job_{uuid.uuid4().hex[:10]}"
    vid_id = _clean_optional_str(video_id) or f"vid_{cam_id_clean}_{uuid.uuid4().hex[:6]}"
    save_path = UPLOADS_DIR / f"{job_id}.mp4"

    max_bytes = MAX_UPLOAD_MB * 1024 * 1024
    total_written = 0
    try:
        with save_path.open("wb") as out_f:
            while True:
                chunk = video_file.file.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > max_bytes:
                    out_f.close()
                    save_path.unlink(missing_ok=True)
                    raise HTTPException(
                        status_code=413,
                        detail=f"File vượt quá giới hạn {MAX_UPLOAD_MB} MB.",
                    )
                out_f.write(chunk)
        if total_written == 0:
            save_path.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="File video rỗng (0 byte).")
    except HTTPException:
        raise
    except Exception as e:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Lỗi lưu file video: {e}")
    finally:
        video_file.file.close()

    size_mb = round(total_written / (1024 * 1024), 2)
    job = models.Job(
        job_id=job_id,
        batch_id=batch_id_clean,
        video_id=vid_id,
        camera_id=cam_id_clean,
        start_time=start_time_clean,
        video_path=str(save_path),
        status="pending",
    )
    db.add(job)
    log_audit(
        db,
        action="UPLOAD_VIDEO",
        user=current_user,
        target_type="job",
        target_id=job_id,
        detail={"batch_id": batch_id_clean, "camera_id": cam_id_clean, "size_mb": size_mb},
        request=request,
    )
    db.commit()

    return {
        "status": "success",
        "job_id": job.job_id,
        "batch_id": job.batch_id,
        "video_id": job.video_id,
        "camera_id": job.camera_id,
        "start_time": job.start_time,
        "job_status": job.status,
        "size_mb": size_mb,
    }


@app.get("/api/v1/jobs/{job_id}", tags=["Batches & Jobs"])
def get_job_status(
    job_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    reclaim_stale_jobs(db)
    db.commit()
    job = db.query(models.Job).filter(models.Job.job_id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy job")
    return {
        "job_id": job.job_id,
        "batch_id": job.batch_id,
        "video_id": job.video_id,
        "camera_id": job.camera_id,
        "start_time": job.start_time,
        "status": job.status,
        "worker_id": job.worker_id,
        "progress": job.progress,
        "retry_count": job.retry_count,
        "error_message": job.error_message,
    }


@app.get("/api/v1/worker/status", tags=["Worker Queue"])
def get_worker_status(
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    now = now_vn_naive()
    cutoff = now - timedelta(seconds=HEARTBEAT_OFFLINE_SEC)
    workers = db.query(models.WorkerHeartbeat).all()

    active_workers = []
    for w in workers:
        is_online = w.last_seen_at >= cutoff
        active_workers.append(
            {
                "worker_id": w.worker_id,
                "online": is_online,
                "current_job_id": w.current_job_id if is_online else None,
                "progress": w.progress if is_online else None,
                "last_seen_at": to_vn_iso(w.last_seen_at),
            }
        )

    return {
        "online": any(w["online"] for w in active_workers),
        "offline_threshold_sec": HEARTBEAT_OFFLINE_SEC,
        "workers": active_workers,
    }


# =====================================================================
# 3. BỘ 5 API HÀNG CHỜ CHO WORKER.PY (GIỮ NGUYÊN 100% X-API-Key)
# =====================================================================

@app.post("/api/v1/jobs/next", tags=["Worker Queue"], dependencies=[Depends(verify_worker_key)])
def claim_next_job(req: schemas.JobNextRequest, db: Session = Depends(get_db)):
    reclaim_stale_jobs(db)
    job = (
        db.query(models.Job)
        .filter(models.Job.status == "pending")
        .order_by(models.Job.created_at.asc())
        .with_for_update()
        .first()
    )
    if not job:
        _upsert_worker_heartbeat(db, worker_id=req.worker_id, current_job_id=None, progress=None)
        db.commit()
        return Response(status_code=204)

    now = now_vn_naive()
    job.status = "processing"
    job.worker_id = req.worker_id
    job.started_at = now
    job.last_heartbeat_at = now
    job.progress = 0

    _upsert_worker_heartbeat(db, worker_id=req.worker_id, current_job_id=job.job_id, progress=0)
    db.commit()

    return {
        "job_id": job.job_id,
        "video_id": job.video_id,
        "camera_id": job.camera_id,
        "start_time": job.start_time,
        "batch_id": job.batch_id,
        "status": job.status,
        "download_url": f"/api/v1/jobs/{job.job_id}/video",
    }


@app.get("/api/v1/jobs/{job_id}/video", tags=["Worker Queue"], dependencies=[Depends(verify_worker_key)])
def download_job_video(job_id: str, db: Session = Depends(get_db)):
    job = db.query(models.Job).filter(models.Job.job_id == job_id).first()
    if not job or not job.video_path:
        raise HTTPException(status_code=404, detail="Không tìm thấy video của job này")
    path = Path(job.video_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="File video đã bị xóa hoặc không tồn tại trên server")
    return FileResponse(path=str(path), filename=path.name, media_type="application/octet-stream")


@app.post("/api/v1/worker/heartbeat", tags=["Worker Queue"], dependencies=[Depends(verify_worker_key)])
def worker_heartbeat(req: schemas.WorkerHeartbeatRequest, db: Session = Depends(get_db)):
    now = now_vn_naive()
    _upsert_worker_heartbeat(
        db,
        worker_id=req.worker_id,
        current_job_id=req.current_job_id,
        progress=req.progress,
    )
    if req.current_job_id:
        job = db.query(models.Job).filter(models.Job.job_id == req.current_job_id).first()
        if job and job.status == "processing" and job.worker_id == req.worker_id:
            job.last_heartbeat_at = now
            if req.progress is not None:
                job.progress = req.progress
    db.commit()
    return {"ok": True, "server_time": to_vn_iso(now)}


@app.post("/api/v1/jobs/{job_id}/fail", tags=["Worker Queue"], dependencies=[Depends(verify_worker_key)])
def fail_job(job_id: str, req: schemas.JobFailRequest, db: Session = Depends(get_db)):
    job = db.query(models.Job).filter(models.Job.job_id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy job")

    if job.status != "processing" or job.worker_id != req.worker_id:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Job không còn ở trạng thái processing của worker '{req.worker_id}' "
                f"(hiện tại: status={job.status}, worker={job.worker_id})."
            ),
        )

    trimmed_log = req.error_log[-10000:] if req.error_log else None
    job.error_message = req.error_message[:500]
    job.error_log = trimmed_log
    job.progress = None

    if req.retryable and (job.retry_count or 0) + 1 < JOB_MAX_RETRIES:
        job.retry_count = (job.retry_count or 0) + 1
        job.status = "pending"
        job.worker_id = None
    else:
        job.status = "failed"

    _upsert_worker_heartbeat(db, worker_id=req.worker_id, current_job_id=None, progress=None)
    db.commit()
    return {"job_id": job.job_id, "status": job.status, "retry_count": job.retry_count}


@app.post("/api/v1/ingest-file", tags=["AI Integration"], dependencies=[Depends(verify_worker_key)])
def ingest_ai_json_file(
    background_tasks: BackgroundTasks,
    json_file: UploadFile = File(...),
    crops_zip: Optional[UploadFile] = File(None),
    job_id: Optional[str] = Form(None),
    worker_id: Optional[str] = Form(None),
    batch_id: Optional[str] = Form(None),
    cam_id_override: Optional[str] = Form(None),
    skip_stationary: bool = Form(True),
    db: Session = Depends(get_db),
):
    job: Optional[models.Job] = None
    clean_job_id = _clean_optional_str(job_id)
    clean_worker_id = _clean_optional_str(worker_id)
    effective_batch_id = _clean_optional_str(batch_id)
    effective_cam_override = _clean_optional_str(cam_id_override)

    if clean_job_id:
        if not clean_worker_id:
            raise HTTPException(status_code=400, detail="Thiếu worker_id khi nộp kết quả cho job_id")

        job = db.query(models.Job).filter(models.Job.job_id == clean_job_id).first()
        if not job:
            raise HTTPException(status_code=404, detail="Không tìm thấy job_id")

        if job.status == "done":
            return {
                "status": "success",
                "already_done": True,
                "job_id": job.job_id,
                "batch_id": job.batch_id,
                "job_status": "done",
            }

        if job.status != "processing" or job.worker_id != clean_worker_id:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Job không còn ở trạng thái processing của worker '{clean_worker_id}' "
                    f"(hiện tại: status={job.status}, worker={job.worker_id})."
                ),
            )

        effective_batch_id = job.batch_id
        effective_cam_override = effective_cam_override or job.camera_id

    temp_zip_path: Optional[Path] = None
    try:
        raw_bytes = json_file.file.read()
        payload = json.loads(raw_bytes.decode("utf-8"))
    except Exception as e:
        json_file.file.close()
        if crops_zip is not None:
            crops_zip.file.close()
        raise HTTPException(status_code=400, detail=f"File JSON không hợp lệ: {e}")

    try:
        temp_zip_path = _save_crops_zip_to_temp(crops_zip) if crops_zip is not None else None
        ingest_stats = ingest_ai_v1_payload(
            db=db,
            payload=payload,
            crops_zip_path=temp_zip_path,
            cam_id_override=effective_cam_override,
            batch_id=effective_batch_id,
            job_id=job.job_id if job else None,
            skip_stationary=skip_stationary,
        )

        video_to_delete: Optional[Path] = None
        if job:
            job.status = "done"
            job.progress = 100
            job.error_message = None
            job.error_log = None
            if job.video_path:
                video_to_delete = Path(job.video_path)
                job.video_path = None
            _upsert_worker_heartbeat(db, worker_id=clean_worker_id, current_job_id=None, progress=None)

        db.commit()

        if video_to_delete and video_to_delete.exists():
            video_to_delete.unlink(missing_ok=True)

        matching_triggered = _maybe_trigger_batch_matching(db, effective_batch_id, background_tasks)

        return {
            "status": "success",
            "already_done": False,
            "job_id": job.job_id if job else None,
            "batch_id": effective_batch_id,
            "job_status": "done" if job else None,
            "matching_triggered": matching_triggered,
            **ingest_stats,
        }
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Lỗi khi nạp dữ liệu AI: {str(e)}")
    finally:
        json_file.file.close()
        if crops_zip is not None:
            crops_zip.file.close()
        if temp_zip_path is not None:
            temp_zip_path.unlink(missing_ok=True)


# =====================================================================
# 4. API DUYỆT ỨNG VIÊN CHƯA CHẮC (HUMAN-IN-THE-LOOP + AUDIT LOGS)
# =====================================================================

@app.get("/api/v1/batches/{batch_id}/candidates", tags=["Matching Review"])
def list_match_candidates(
    batch_id: str,
    status: Optional[str] = Query("pending", description="pending | same | different | all"),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(models.MatchCandidate).filter(models.MatchCandidate.batch_id == batch_id)
    if status and status != "all":
        q = q.filter(models.MatchCandidate.status == status)
    items = q.order_by(models.MatchCandidate.score.desc()).all()

    data = [
        {
            "id": c.id,
            "batch_id": c.batch_id,
            "tracklet_a": c.tracklet_a,
            "tracklet_b": c.tracklet_b,
            "camera_a": c.camera_a,
            "camera_b": c.camera_b,
            "crop_a": _to_crop_url(c.crop_a),
            "crop_b": _to_crop_url(c.crop_b),
            "score": c.score,
            "gap_s": c.gap_s,
            "kind": c.kind,
            "global_id_a": c.global_id_a,
            "global_id_b": c.global_id_b,
            "status": c.status,
            "updated_at": to_vn_iso(c.updated_at),
        }
        for c in items
    ]
    return {"status": "success", "total": len(data), "data": data}


@app.post("/api/v1/candidates/{candidate_id}/decide", tags=["Matching Review"])
def decide_candidate(
    candidate_id: int,
    req: schemas.CandidateDecisionRequest,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cand = db.query(models.MatchCandidate).filter(models.MatchCandidate.id == candidate_id).first()
    if not cand:
        raise HTTPException(status_code=404, detail="Không tìm thấy cặp ứng viên")

    cand.status = req.decision
    batch = db.query(models.Batch).filter(models.Batch.batch_id == cand.batch_id).first()
    if batch:
        batch.match_status = "matching"

    log_audit(
        db,
        action="MERGE_CANDIDATE" if req.decision == "same" else "REJECT_CANDIDATE",
        user=current_user,
        target_type="match_candidate",
        target_id=str(cand.id),
        detail={
            "batch_id": cand.batch_id,
            "tracklet_a": cand.tracklet_a,
            "tracklet_b": cand.tracklet_b,
            "decision": req.decision,
        },
        request=request,
    )
    db.commit()

    background_tasks.add_task(run_batch_matching_background, cand.batch_id)
    return {
        "status": "success",
        "candidate_id": cand.id,
        "decision": cand.status,
        "batch_id": cand.batch_id,
        "rematch_triggered": True,
    }


# =====================================================================
# 5. API TRA CỨU LỘ TRÌNH QUA ĐA CAMERA (SEARCH API + AUDIT LOGS)
# =====================================================================

@app.get("/api/v1/events/search", tags=["Search"])
def search_events(
    request: Request,
    plate_text: Optional[str] = Query(None, description="Tìm theo biển số"),
    cam_id: Optional[str] = Query(None, description="Lọc theo mã camera"),
    global_id: Optional[str] = Query(None, description="Lọc theo ID chung qua nhiều camera"),
    batch_id: Optional[str] = Query(None, description="Lọc theo đợt quay"),
    vehicle_type: Optional[str] = Query(None, description="Lọc loại xe"),
    color: Optional[str] = Query(None, description="Lọc màu xe"),
    start_time: Optional[datetime] = Query(None),
    end_time: Optional[datetime] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        query = (
            db.query(models.Event, models.Vehicle, models.Camera)
            .outerjoin(models.Vehicle, models.Event.vehicle_id == models.Vehicle.vehicle_id)
            .outerjoin(models.Camera, models.Event.cam_id == models.Camera.cam_id)
        )

        if plate_text:
            query = query.filter(models.Vehicle.plate_text.ilike(f"%{plate_text.strip()}%"))
        if cam_id:
            query = query.filter(models.Event.cam_id == cam_id.strip())
        if global_id:
            query = query.filter(models.Event.global_id == global_id.strip())
        if batch_id:
            query = query.filter(models.Event.batch_id == batch_id.strip())
        if vehicle_type:
            query = query.filter(models.Vehicle.vehicle_type == vehicle_type.strip())
        if color:
            query = query.filter(models.Vehicle.color.ilike(f"%{color.strip()}%"))
        if start_time:
            query = query.filter(models.Event.timestamp >= parse_vn_naive(start_time))
        if end_time:
            query = query.filter(models.Event.timestamp <= parse_vn_naive(end_time))

        total = query.count()
        results = query.order_by(models.Event.timestamp.asc()).offset(offset).limit(limit).all()

        filters = {
            k: v
            for k, v in {
                "plate_text": plate_text,
                "cam_id": cam_id,
                "global_id": global_id,
                "batch_id": batch_id,
                "vehicle_type": vehicle_type,
                "color": color,
            }.items()
            if v
        }
        if filters:
            log_audit(
                db,
                action="SEARCH_EVENTS",
                user=current_user,
                target_type="event",
                detail={"filters": filters, "total_matched": total},
                request=request,
            )
            db.commit()

        data = [
            {
                "event_id": event.event_id,
                "batch_id": event.batch_id,
                "global_id": event.global_id,
                "match_method": event.match_method,
                "vehicle_id": event.vehicle_id,
                "plate_text": vehicle.plate_text if vehicle else None,
                "plate_conf": vehicle.plate_conf if vehicle else None,
                "vehicle_type": vehicle.vehicle_type if vehicle else None,
                "color": vehicle.color if vehicle else None,
                "cam_id": event.cam_id,
                "cam_name": camera.cam_name if camera else None,
                "location": camera.location if camera else None,
                "timestamp": to_vn_iso(event.timestamp),
                "t_end": to_vn_iso(event.t_end),
                "entry_edge": event.entry_edge,
                "exit_edge": event.exit_edge,
                "confidence_score": event.confidence_score,
                "image_path": _to_crop_url(event.image_path),
            }
            for event, vehicle, camera in results
        ]

        return {"status": "success", "total": total, "limit": limit, "offset": offset, "data": data}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi truy vấn lộ trình: {str(e)}")


# =====================================================================
# 6. LEGACY APIs (KHÓA QUYỀN ADMIN)
# =====================================================================

@app.post("/api/v1/events", tags=["Legacy Ingestion"], dependencies=[Depends(require_admin)])
def create_event(event: schemas.EventData, db: Session = Depends(get_db)):
    try:
        ensure_camera_exists(db, event.cam_id)
        db_vehicle = db.query(models.Vehicle).filter(models.Vehicle.vehicle_id == event.vehicle_id).first()
        if not db_vehicle:
            db.add(
                models.Vehicle(
                    vehicle_id=event.vehicle_id,
                    plate_text=event.plate_text,
                    color=event.color,
                    vehicle_type=event.vehicle_type,
                )
            )
            db.flush()
        db.add(models.Event(cam_id=event.cam_id, vehicle_id=event.vehicle_id, timestamp=now_vn_naive()))
        db.commit()
        return {"status": "success", "message": "Đã lưu sự kiện vào Database thành công!"}
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/v1/features", tags=["Legacy Ingestion"], dependencies=[Depends(require_admin)])
def receive_feature(
    data: schemas.FeatureData,
    threshold: float = Query(0.55, ge=0.0, le=1.0),
    db: Session = Depends(get_db),
):
    try:
        ensure_camera_exists(db, data.cam_id)
        db_vehicle = db.query(models.Vehicle).filter(models.Vehicle.vehicle_id == data.vehicle_id).first()
        if not db_vehicle:
            db_vehicle = models.Vehicle(vehicle_id=data.vehicle_id, plate_text=data.plate_text)
            db.add(db_vehicle)
            db.flush()
        elif data.plate_text and not db_vehicle.plate_text:
            db_vehicle.plate_text = data.plate_text

        global_id, score, is_matched, reason = match_or_create_global_id(
            db=db,
            new_vector=data.embedding_data,
            current_cam_id=data.cam_id,
            plate_text=data.plate_text,
            plate_conf=0.95 if data.plate_text else None,
            threshold=threshold,
        )

        db.add(models.FeatureVector(cam_id=data.cam_id, vehicle_id=data.vehicle_id, embedding_data=data.embedding_data))
        updated_rows = (
            db.query(models.Event)
            .filter(models.Event.vehicle_id == data.vehicle_id, models.Event.cam_id == data.cam_id)
            .update({"global_id": global_id, "match_method": reason})
        )
        if updated_rows == 0:
            db.add(
                models.Event(
                    cam_id=data.cam_id,
                    vehicle_id=data.vehicle_id,
                    global_id=global_id,
                    match_method=reason,
                    timestamp=now_vn_naive(),
                )
            )

        db.commit()
        return {
            "status": "success",
            "vehicle_id": data.vehicle_id,
            "cam_id": data.cam_id,
            "global_id": global_id,
            "matched": is_matched,
            "match_reason": reason,
            "similarity_score": score,
        }
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
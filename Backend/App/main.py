import asyncio
import hashlib
import json
import logging
import tempfile
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from pathlib import PurePosixPath
import os
import shutil
import subprocess
import threading
from typing import Literal, Optional

from dotenv import dotenv_values
from fastapi import (
    BackgroundTasks,
    Body,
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
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import and_, case, func, or_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.requests import ClientDisconnect

import models
import schemas
from auth import (
    create_access_token,
    create_video_stream_token,
    ensure_default_admin,
    get_current_user,
    get_current_user_for_media,
    get_current_user_for_video_stream,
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
    RAW_JSON_DIR,
    UPLOADS_DIR,
    WORKER_API_KEY,
)
from database import SessionLocal, engine, get_db, migrate_v220_columns
from services.tracking_logic import (
    build_matching_config,
    ensure_camera_exists,
    ingest_ai_v1_payload,
    match_or_create_global_id,
    now_vn_naive,
    parse_vn_naive,
    run_engine_matching,
    to_vn_iso,
)

logger = logging.getLogger(__name__)
MAX_CROPS_ZIP_BYTES = 100 * 1024 * 1024
_versioned_match_locks = {}
_versioned_match_locks_guard = threading.Lock()
_stale_job_recovery_task: Optional[asyncio.Task] = None
STALE_JOB_RECOVERY_INTERVAL_SEC = 60

models.Base.metadata.create_all(bind=engine)
migrate_v220_columns()

with SessionLocal() as _init_db:
    ensure_default_admin(_init_db)
    if not _init_db.query(models.KaggleTrigger).filter(models.KaggleTrigger.id == 1).first():
        _init_db.add(models.KaggleTrigger(id=1, state="idle"))
        _init_db.commit()

app = FastAPI(title="MTMCT Backend API", version="2.2.0")


@app.on_event("startup")
async def recover_interrupted_batch_matches():
    global _stale_job_recovery_task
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
    _stale_job_recovery_task = asyncio.create_task(_stale_job_recovery_loop())


@app.on_event("shutdown")
async def stop_stale_job_recovery():
    if _stale_job_recovery_task is not None:
        _stale_job_recovery_task.cancel()
        try:
            await _stale_job_recovery_task
        except asyncio.CancelledError:
            pass


async def _stale_job_recovery_loop() -> None:
    while True:
        await asyncio.sleep(STALE_JOB_RECOVERY_INTERVAL_SEC)
        with SessionLocal() as db:
            try:
                reclaimed = reclaim_stale_jobs(db)
                if reclaimed:
                    db.commit()
                    logger.warning("Reclaimed %s stale processing job(s)", reclaimed)
            except SQLAlchemyError:
                db.rollback()
                logger.exception("Could not reclaim stale processing jobs")


app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=CORS_ORIGINS != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health", tags=["System"])
def health_check():
    return {"status": "ok", "version": "2.2.0", "server_time": to_vn_iso(now_vn_naive())}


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
    stale_jobs = (
        db.query(models.Job)
        .filter(
            models.Job.status == "processing",
            func.coalesce(
                models.Job.last_heartbeat_at,
                models.Job.started_at,
                models.Job.updated_at,
            )
            < cutoff,
        )
        .with_for_update(skip_locked=True)
        .all()
    )
    reclaimed = 0
    for job in stale_jobs:
        last_ping = job.last_heartbeat_at or job.started_at or job.updated_at
        if last_ping and last_ping < cutoff:
            job.worker_id = None
            job.progress = None
            job.started_at = None
            job.last_heartbeat_at = None
            if (job.retry_count or 0) >= JOB_MAX_RETRIES:
                job.status = "failed"
                job.error_message = (
                    f"Job bị treo quá {JOB_MAX_RETRIES} lần (quá {JOB_TIMEOUT_SEC}s không có heartbeat)"
                )
            else:
                job.retry_count = (job.retry_count or 0) + 1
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
    batch = (
        db.query(models.Batch)
        .filter(models.Batch.batch_id == batch_id)
        .with_for_update()
        .first()
    )
    if not batch or batch.match_status == "matching":
        return False

    jobs = db.query(models.Job).filter(models.Job.batch_id == batch_id).all()
    if not jobs:
        return False

    done_count = sum(job.status == "done" for job in jobs)
    if (
        batch.total_jobs > 0
        and len(jobs) == batch.total_jobs
        and done_count == batch.total_jobs
    ):
        batch.is_sealed = True
        batch.match_status = "matching"
        db.commit()
        background_tasks.add_task(_run_versioned_match_background, batch_id)
        return True
    return False


SINGLE_CAMERA_METHOD = "một camera"


def _execute_versioned_matching(
    db: Session,
    batch_id: str,
    match_options: Optional[dict] = None,
):
    match_options = match_options or {}
    batch = (
        db.query(models.Batch)
        .filter(models.Batch.batch_id == batch_id)
        .with_for_update()
        .first()
    )
    if not batch:
        raise ValueError(f"Không tìm thấy batch_id={batch_id}")
    jobs = (
        db.query(models.Job)
        .filter(models.Job.batch_id == batch_id)
        .order_by(models.Job.created_at.asc())
        .all()
    )
    done_jobs = [job for job in jobs if job.status == "done"]
    if not batch.total_jobs or len(jobs) != batch.total_jobs or len(done_jobs) != batch.total_jobs:
        raise ValueError("Batch chưa có đúng số job hoàn tất theo total_jobs")

    json_paths = []
    views = {}
    for job in done_jobs:
        raw_path = _managed_file_to_delete(job.raw_json_path, RAW_JSON_DIR)
        if not raw_path or not raw_path.is_file():
            raise ValueError(f"Thiếu JSON gốc của job {job.job_id}")
        json_paths.append(str(raw_path))
        if job.camera_config_version_id:
            camera_config = (
                db.query(models.CameraConfigVersion)
                .filter(models.CameraConfigVersion.id == job.camera_config_version_id)
                .first()
            )
            if camera_config:
                views[job.camera_id] = camera_config.view

    topology = None
    if batch.topology_version_id:
        topology = (
            db.query(models.TopologyVersion)
            .filter(models.TopologyVersion.id == batch.topology_version_id)
            .first()
        )

    decisions = [
        {
            "tracklet_a": row.tracklet_a,
            "tracklet_b": row.tracklet_b,
            "decision": row.decision,
        }
        for row in db.query(models.MatchDecision)
        .filter(models.MatchDecision.batch_id == batch_id)
        .order_by(models.MatchDecision.tracklet_a, models.MatchDecision.tracklet_b)
        .all()
    ]
    declared_models = list(
        dict.fromkeys(
            model_name
            for job in done_jobs
            for model_name in (job.reid_models or [])
        )
    )
    routes = topology.routes_json if topology else []
    overlaps = topology.overlap_json if topology else []
    config = build_matching_config(
        match_options,
        views,
        routes,
        overlaps,
        declared_models,
    )

    decision_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", suffix=".json", prefix="decisions-",
            dir=RAW_JSON_DIR, delete=False,
        ) as decision_file:
            json.dump(decisions, decision_file, ensure_ascii=False)
            decision_path = Path(decision_file.name)
        result = run_engine_matching(json_paths, config, str(decision_path))
    finally:
        if decision_path:
            decision_path.unlink(missing_ok=True)

    run_version = (
        db.query(func.max(models.MatchRun.run_version))
        .filter(models.MatchRun.batch_id == batch_id)
        .scalar()
        or 0
    ) + 1
    db.query(models.MatchRun).filter(
        models.MatchRun.batch_id == batch_id,
        models.MatchRun.is_active.is_(True),
    ).update({models.MatchRun.is_active: False}, synchronize_session=False)
    match_run = models.MatchRun(
        batch_id=batch_id,
        run_version=run_version,
        topology_version_id=topology.id if topology else None,
        params_json=result["params"],
        summary_json=result["summary"],
        decisions_snapshot_json=decisions,
        is_active=True,
    )
    db.add(match_run)
    db.flush()

    method_by_tracklet = {}
    for vehicle in result["vehicles"]:
        for tracklet_id in vehicle["tracklets"]:
            method_by_tracklet[tracklet_id] = vehicle
    # Xóa mã xe của lần ghép trước: tracklet không còn trong kết quả không được giữ mã cũ
    events_by_tracklet = {}
    for event in (
        db.query(models.Event)
        .filter(models.Event.batch_id == batch_id)
        .order_by(models.Event.timestamp.asc(), models.Event.event_id.asc())
        .all()
    ):
        event.global_id = None
        event.match_method = None
        events_by_tracklet.setdefault(event.vehicle_id, []).append(event)
    for tracklet_id, engine_global_id in result["tracklet_to_global"].items():
        vehicle = method_by_tracklet[tracklet_id]
        global_id = f"{batch_id}_{engine_global_id}"
        db.add(
            models.MatchRunAssignment(
                match_run_id=match_run.id,
                tracklet_id=tracklet_id,
                global_id=global_id,
                vehicle_type=vehicle.get("vehicle_type"),
                plate_text=vehicle.get("plate_text"),
                min_score=vehicle.get("min_score"),
                method=vehicle.get("method"),
            )
        )
        for event in events_by_tracklet.get(tracklet_id, []):
            event.global_id = global_id
            event.match_method = vehicle.get("method")

    # Tracklet không đưa vào ghép (đứng yên, quá ngắn): mỗi tracklet là một xe riêng ở một camera
    unmatched = [
        tracklet_id
        for tracklet_id in events_by_tracklet
        if tracklet_id not in result["tracklet_to_global"]
    ]
    vehicles_by_id = {}
    if unmatched:
        vehicles_by_id = {
            vehicle.vehicle_id: vehicle
            for vehicle in db.query(models.Vehicle)
            .filter(models.Vehicle.vehicle_id.in_(unmatched))
            .all()
        }
    for number, tracklet_id in enumerate(unmatched, 1):
        global_id = f"{batch_id}_L{number:06d}"
        vehicle = vehicles_by_id.get(tracklet_id)
        db.add(
            models.MatchRunAssignment(
                match_run_id=match_run.id,
                tracklet_id=tracklet_id,
                global_id=global_id,
                vehicle_type=vehicle.vehicle_type if vehicle else None,
                plate_text=vehicle.plate_text if vehicle else None,
                min_score=None,
                method=SINGLE_CAMERA_METHOD,
            )
        )
        for event in events_by_tracklet[tracklet_id]:
            event.global_id = global_id
            event.match_method = SINGLE_CAMERA_METHOD

    for candidate in result["candidates"]:
        db.add(
            models.MatchCandidate(
                batch_id=batch_id,
                match_run_id=match_run.id,
                tracklet_a=candidate["tracklet_a"],
                tracklet_b=candidate["tracklet_b"],
                camera_a=candidate["camera_a"],
                camera_b=candidate["camera_b"],
                crop_a=candidate.get("crop_a"),
                crop_b=candidate.get("crop_b"),
                score=float(candidate["score"]),
                gap_s=float(candidate["gap_s"]),
                kind=candidate.get("kind"),
                global_id_a=(
                    f"{batch_id}_{candidate['global_id_a']}"
                    if candidate.get("global_id_a") else None
                ),
                global_id_b=(
                    f"{batch_id}_{candidate['global_id_b']}"
                    if candidate.get("global_id_b") else None
                ),
                status="pending",
            )
        )
    batch.match_status = "done"
    batch.match_summary = result["summary"]
    batch.match_error = None
    db.commit()
    return {
        "match_run_id": match_run.id,
        "run_version": run_version,
        "summary": result["summary"],
    }


def _versioned_match_lock(batch_id: str):
    with _versioned_match_locks_guard:
        return _versioned_match_locks.setdefault(batch_id, threading.Lock())


def _run_versioned_match_background(batch_id: str) -> None:
    with _versioned_match_lock(batch_id):
        with SessionLocal() as db:
            try:
                batch = (
                    db.query(models.Batch)
                    .filter(models.Batch.batch_id == batch_id)
                    .with_for_update()
                    .first()
                )
                if not batch or batch.match_status != "matching":
                    return
                _execute_versioned_matching(db, batch_id, batch.match_options or {})
            except Exception as error:
                db.rollback()
                batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
                if batch:
                    batch.match_status = "failed"
                    batch.match_error = str(error)[:4000]
                    db.commit()
                logger.exception("Versioned matching failed for batch_id=%s", batch_id)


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


@app.delete("/api/v1/users/{user_id}", tags=["Auth & Users"])
def delete_user(
    user_id: int,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    target = db.query(models.User).filter(models.User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")
    if target.id == current_user.id:
        raise HTTPException(status_code=400, detail="Không thể tự xóa tài khoản đang đăng nhập")
    if target.role == "admin":
        other_active_admins = (
            db.query(models.User)
            .filter(
                models.User.role == "admin",
                models.User.is_active.is_(True),
                models.User.id != target.id,
            )
            .count()
        )
        if other_active_admins == 0:
            raise HTTPException(
                status_code=400,
                detail="Không thể xóa quản trị viên hoạt động cuối cùng",
            )

    deleted_username = target.username
    deleted_role = target.role
    db.query(models.AuditLog).filter(
        models.AuditLog.user_id == target.id
    ).update({models.AuditLog.user_id: None}, synchronize_session=False)
    db.delete(target)
    log_audit(
        db,
        action="DELETE_USER",
        user=current_user,
        target_type="user",
        target_id=str(user_id),
        detail={"deleted_username": deleted_username, "role": deleted_role},
        request=request,
    )
    db.commit()
    return {"status": "success", "deleted_user_id": user_id}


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


@app.delete("/api/v1/cameras/{cam_id}", tags=["Cameras"])
def delete_camera(
    cam_id: str,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    camera = db.query(models.Camera).filter(models.Camera.cam_id == cam_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Không tìm thấy camera")
    camera_config_ids = db.query(models.CameraConfigVersion.id).filter(
        models.CameraConfigVersion.camera_id == cam_id
    )
    has_jobs = (
        db.query(models.Job.job_id)
        .filter(
            or_(
                models.Job.camera_id == cam_id,
                models.Job.camera_config_version_id.in_(camera_config_ids),
            )
        )
        .first()
        is not None
    )
    has_events = (
        db.query(models.Event.event_id)
        .filter(models.Event.cam_id == cam_id)
        .first()
        is not None
    )
    if has_jobs or has_events:
        raise HTTPException(
            status_code=409,
            detail=(
                "Không thể xóa camera đang có video hoặc sự kiện trong hệ thống. "
                "Vui lòng xóa các Batch liên quan trước."
            ),
        )

    db.query(models.CameraConfigVersion).filter(
        models.CameraConfigVersion.camera_id == cam_id
    ).delete(synchronize_session=False)
    db.query(models.FeatureVector).filter(
        models.FeatureVector.cam_id == cam_id
    ).delete(synchronize_session=False)
    db.delete(camera)
    log_audit(
        db,
        action="DELETE_CAMERA",
        user=current_user,
        target_type="camera",
        target_id=cam_id,
        request=request,
    )
    db.commit()
    return {"status": "success", "deleted_cam_id": cam_id}


def _camera_config_response(config):
    return {
        "id": config.id,
        "camera_id": config.camera_id,
        "version": config.version,
        "view": config.view,
        "frame_width": config.frame_width,
        "frame_height": config.frame_height,
        "roi": config.roi_json,
        "is_active": config.is_active,
        "created_at": to_vn_iso(config.created_at),
    }


@app.get("/api/v1/cameras/{camera_id}/configs", tags=["Cameras"])
def list_camera_configs(
    camera_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not db.query(models.Camera).filter(models.Camera.cam_id == camera_id).first():
        raise HTTPException(status_code=404, detail="Không tìm thấy camera")
    configs = (
        db.query(models.CameraConfigVersion)
        .filter(models.CameraConfigVersion.camera_id == camera_id)
        .order_by(models.CameraConfigVersion.version.desc())
        .all()
    )
    return {"data": [_camera_config_response(config) for config in configs]}


@app.post("/api/v1/cameras/{camera_id}/configs", tags=["Cameras"])
def create_camera_config(
    camera_id: str,
    req: schemas.CameraConfigCreate,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    camera = (
        db.query(models.Camera)
        .filter(models.Camera.cam_id == camera_id)
        .with_for_update()
        .first()
    )
    if not camera:
        raise HTTPException(status_code=404, detail="Không tìm thấy camera")
    previous = (
        db.query(models.CameraConfigVersion)
        .filter(
            models.CameraConfigVersion.camera_id == camera_id,
            models.CameraConfigVersion.is_active.is_(True),
        )
        .all()
    )
    version = (
        db.query(func.max(models.CameraConfigVersion.version))
        .filter(models.CameraConfigVersion.camera_id == camera_id)
        .scalar()
        or 0
    ) + 1
    for config in previous:
        config.is_active = False
    created = models.CameraConfigVersion(
        camera_id=camera_id,
        version=version,
        view=req.view,
        frame_width=req.frame_width,
        frame_height=req.frame_height,
        roi_json=[list(point) for point in req.roi] if req.roi is not None else None,
        is_active=True,
    )
    db.add(created)
    db.commit()
    db.refresh(created)
    return {"status": "success", "config": _camera_config_response(created)}


def _topology_response(topology):
    return {
        "id": topology.id,
        "site_id": topology.site_id,
        "version": topology.version,
        "routes": topology.routes_json,
        "overlap": topology.overlap_json,
        "is_active": topology.is_active,
        "created_at": to_vn_iso(topology.created_at),
    }


@app.get("/api/v1/sites/{site_id}/topologies", tags=["Topology"])
def list_topologies(
    site_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    topologies = (
        db.query(models.TopologyVersion)
        .filter(models.TopologyVersion.site_id == site_id)
        .order_by(models.TopologyVersion.version.desc())
        .all()
    )
    return {"data": [_topology_response(topology) for topology in topologies]}


@app.post("/api/v1/sites/{site_id}/topologies", tags=["Topology"])
def create_topology(
    site_id: str,
    req: schemas.TopologyCreate,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    site = (
        db.query(models.Site)
        .filter(models.Site.site_id == site_id)
        .with_for_update()
        .first()
    )
    if not site:
        site = models.Site(site_id=site_id, name=site_id)
        db.add(site)
        db.flush()
    previous = (
        db.query(models.TopologyVersion)
        .filter(
            models.TopologyVersion.site_id == site_id,
            models.TopologyVersion.is_active.is_(True),
        )
        .all()
    )
    version = (
        db.query(func.max(models.TopologyVersion.version))
        .filter(models.TopologyVersion.site_id == site_id)
        .scalar()
        or 0
    ) + 1
    for topology in previous:
        topology.is_active = False
    created = models.TopologyVersion(
        site_id=site_id,
        version=version,
        routes_json=[route.model_dump(by_alias=True) for route in req.routes],
        overlap_json=[list(pair) for pair in req.overlap],
        is_active=True,
    )
    db.add(created)
    db.commit()
    db.refresh(created)
    return {"status": "success", "topology": _topology_response(created)}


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
    pending_candidates = (
        db.query(models.MatchCandidate)
        .join(
            models.MatchRun,
            models.MatchCandidate.match_run_id == models.MatchRun.id,
        )
        .filter(
            models.MatchCandidate.status == "pending",
            models.MatchRun.is_active.is_(True),
        )
    )
    return {
        "total_cameras": db.query(models.Camera).count(),
        "total_batches": db.query(models.Batch).count(),
        "total_jobs": db.query(models.Job).count(),
        "pending_jobs": job_status_counts["pending"],
        "processing_jobs": job_status_counts["processing"],
        "done_jobs": job_status_counts["done"],
        "failed_jobs": job_status_counts["failed"],
        "total_events": db.query(models.Event).count(),
        "pending_candidates": pending_candidates.count(),
        "pending_candidate_batches": pending_candidates.with_entities(
            func.count(func.distinct(models.MatchCandidate.batch_id))
        ).scalar() or 0,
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
    last_seen = {}
    if batches:
        batch_ids = [batch.batch_id for batch in batches]
        job_stats = {
            batch_id: {
                "uploaded_jobs": uploaded_jobs,
                "done_jobs": done_jobs,
                "failed_jobs": failed_jobs,
                "camera_count": camera_count,
                "video_start": video_start,
            }
            for batch_id, uploaded_jobs, done_jobs, failed_jobs, camera_count, video_start in (
                db.query(
                    models.Job.batch_id,
                    func.count(models.Job.job_id),
                    func.sum(case((models.Job.status == "done", 1), else_=0)),
                    func.sum(case((models.Job.status == "failed", 1), else_=0)),
                    func.count(func.distinct(models.Job.camera_id)),
                    func.min(models.Job.start_time),
                )
                .filter(models.Job.batch_id.in_(batch_ids))
                .group_by(models.Job.batch_id)
                .all()
            )
        }
        # Video length is only in each job's raw JSON, so the clip ends at the
        # last moment a vehicle was seen.
        last_seen = dict(
            db.query(
                models.Event.batch_id,
                func.max(func.coalesce(models.Event.t_end, models.Event.timestamp)),
            )
            .filter(models.Event.batch_id.in_(batch_ids))
            .group_by(models.Event.batch_id)
            .all()
        )
    data = []
    for b in batches:
        stats = job_stats.get(
            b.batch_id,
            {"uploaded_jobs": 0, "done_jobs": 0, "failed_jobs": 0, "camera_count": 0, "video_start": None},
        )
        data.append(
            {
                "batch_id": b.batch_id,
                "name": b.name,
                "site_id": b.site_id,
                "topology_version_id": b.topology_version_id,
                "total_jobs": b.total_jobs,
                **stats,
                "is_sealed": b.is_sealed,
                "match_status": b.match_status,
                "match_summary": b.match_summary,
                "created_at": to_vn_iso(b.created_at),
                "video_end": _last_seen_iso(last_seen.get(b.batch_id)),
            }
        )
    return {"status": "success", "total": total, "limit": limit, "offset": offset, "data": data}


def _last_seen_iso(value):
    # SQLite returns func.max over DateTime columns as text.
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    return to_vn_iso(value)


@app.post("/api/v1/batches", tags=["Batches & Jobs"])
def create_batch(
    req: schemas.BatchCreate,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    batch_id = _clean_optional_str(req.batch_id) or f"batch_{uuid.uuid4().hex[:8]}"
    if db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first():
        raise HTTPException(status_code=409, detail=f"Batch {batch_id} đã tồn tại")
    if req.site_id and not db.query(models.Site).filter(models.Site.site_id == req.site_id).first():
        db.add(models.Site(site_id=req.site_id, name=req.site_id))
        db.flush()
    topology_version_id = req.topology_version_id
    if topology_version_id is not None:
        topology = (
            db.query(models.TopologyVersion)
            .filter(models.TopologyVersion.id == topology_version_id)
            .first()
        )
        if not topology or (req.site_id and topology.site_id != req.site_id):
            raise HTTPException(status_code=400, detail="topology_version_id không hợp lệ cho site")
        if not req.site_id:
            req.site_id = topology.site_id
    elif req.site_id:
        topology = (
            db.query(models.TopologyVersion)
            .filter(
                models.TopologyVersion.site_id == req.site_id,
                models.TopologyVersion.is_active.is_(True),
            )
            .order_by(models.TopologyVersion.version.desc())
            .first()
        )
        topology_version_id = topology.id if topology else None
    batch = models.Batch(
        batch_id=batch_id,
        site_id=req.site_id,
        topology_version_id=topology_version_id,
        name=_clean_optional_str(req.name) or batch_id,
        total_jobs=req.total_jobs,
        is_sealed=False,
        match_status="waiting",
        match_options=(
            req.match_options.model_dump(exclude_none=True)
            if req.match_options is not None
            else None
        ),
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
        "site_id": batch.site_id,
        "topology_version_id": batch.topology_version_id,
        "match_status": batch.match_status,
        "match_options": batch.match_options,
    }


@app.post("/api/v1/batches/{batch_id}/seal", tags=["Batches & Jobs"])
def seal_batch(
    batch_id: str,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    actual_jobs = db.query(models.Job).filter(models.Job.batch_id == batch_id).count()
    if actual_jobs != batch.total_jobs:
        raise HTTPException(
            status_code=409,
            detail=f"Batch khai báo {batch.total_jobs} job nhưng hiện có {actual_jobs}.",
        )
    batch.is_sealed = True
    log_audit(db, action="SEAL_BATCH", user=current_user, target_type="batch", target_id=batch_id, request=request)
    db.commit()
    triggered = _maybe_trigger_batch_matching(db, batch_id, background_tasks)
    return {
        "status": "success",
        "batch_id": batch_id,
        "total_jobs": batch.total_jobs,
        "site_id": batch.site_id,
        "topology_version_id": batch.topology_version_id,
        "uploaded_jobs": actual_jobs,
        "matching_triggered": triggered,
    }


@app.post("/api/v1/batches/{batch_id}/match", tags=["Batches & Jobs"])
def trigger_batch_match_manually(
    batch_id: str,
    request: Request,
    req: Optional[schemas.MatchRunRequest] = None,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _versioned_match_lock(batch_id):
        batch = (
            db.query(models.Batch)
            .filter(models.Batch.batch_id == batch_id)
            .with_for_update()
            .first()
        )
        if not batch:
            raise HTTPException(status_code=404, detail="Không tìm thấy batch")
        jobs = db.query(models.Job).filter(models.Job.batch_id == batch_id).all()
        if (
            not batch.total_jobs
            or len(jobs) != batch.total_jobs
            or sum(job.status == "done" for job in jobs) != batch.total_jobs
        ):
            raise HTTPException(
                status_code=409,
                detail="Chỉ có thể ghép khi số job hoàn tất bằng chính xác batch.total_jobs.",
            )
        if batch.match_status == "matching":
            raise HTTPException(status_code=409, detail="Batch đang được ghép.")
        batch.match_status = "matching"
        batch.match_error = None
        # No body: rerun with the batch's own options. A body replaces them, and is
        # stored in the same commit as the new run, so a failed run keeps the old ones.
        if req is None:
            match_options = dict(batch.match_options or {})
        else:
            match_options = req.model_dump(exclude_none=True)
            batch.match_options = match_options
        log_audit(
            db,
            action="MANUAL_MATCH_BATCH",
            user=current_user,
            target_type="batch",
            target_id=batch_id,
            detail={"match_options": match_options, "options_changed": req is not None},
            request=request,
        )
        try:
            result = _execute_versioned_matching(
                db,
                batch_id,
                match_options,
            )
        except ValueError as error:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(error)) from error
        except Exception:
            db.rollback()
            logger.exception("Manual matching failed for batch_id=%s", batch_id)
            raise HTTPException(status_code=500, detail="Lỗi nội bộ khi ghép batch.")
    return {
        "status": "success",
        "batch_id": batch_id,
        "match_status": "done",
        **result,
    }


@app.get("/api/v1/batches/{batch_id}/match-runs", tags=["Matching Review"])
def list_match_runs(
    batch_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not db.query(models.Batch.batch_id).filter(models.Batch.batch_id == batch_id).first():
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    runs = (
        db.query(models.MatchRun)
        .filter(models.MatchRun.batch_id == batch_id)
        .order_by(models.MatchRun.run_version.desc())
        .all()
    )
    assignments_by_run = {}
    if runs:
        for assignment in (
            db.query(models.MatchRunAssignment)
            .filter(models.MatchRunAssignment.match_run_id.in_([run.id for run in runs]))
            .all()
        ):
            assignments_by_run.setdefault(assignment.match_run_id, []).append(
                {
                    "tracklet_id": assignment.tracklet_id,
                    "global_id": assignment.global_id,
                    "vehicle_type": assignment.vehicle_type,
                    "plate_text": assignment.plate_text,
                    "min_score": assignment.min_score,
                    "method": assignment.method,
                }
            )
    return {
        "data": [
            {
                "id": run.id,
                "run_version": run.run_version,
                "topology_version_id": run.topology_version_id,
                "params": run.params_json,
                "summary": run.summary_json,
                "assignments": assignments_by_run.get(run.id, []),
                "is_active": run.is_active,
                "created_at": to_vn_iso(run.created_at),
            }
            for run in runs
        ]
    }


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
        "site_id": batch.site_id,
        "topology_version_id": batch.topology_version_id,
        "total_jobs": batch.total_jobs,
        "is_sealed": batch.is_sealed,
        "match_status": batch.match_status,
        "match_summary": batch.match_summary,
        "match_error": batch.match_error,
        "match_options": batch.match_options,
        "jobs": [
            {
                "job_id": j.job_id,
                "video_id": j.video_id,
                "original_filename": j.original_filename,
                "file_size_bytes": j.file_size_bytes,
                "camera_id": j.camera_id,
                "start_time": j.start_time,
                "start_time_source": j.start_time_source,
                "camera_config_version_id": j.camera_config_version_id,
                "status": j.status,
                "worker_id": j.worker_id,
                "progress": j.progress,
                "retry_count": j.retry_count,
                "error_message": j.error_message,
            }
            for j in jobs
        ],
    }


@app.get("/api/v1/batches/{batch_id}/video-overlays", tags=["Batches & Jobs"])
def get_batch_video_overlays(
    batch_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")

    jobs = (
        db.query(models.Job)
        .filter(models.Job.batch_id == batch_id)
        .order_by(models.Job.created_at.asc())
        .all()
    )
    events = (
        db.query(models.Event, models.Vehicle)
        .outerjoin(models.Vehicle, models.Event.vehicle_id == models.Vehicle.vehicle_id)
        .filter(models.Event.batch_id == batch_id)
        .order_by(models.Event.timestamp.asc(), models.Event.event_id.asc())
        .all()
    )

    events_by_job_tracklet = {}
    journey_groups = {}
    for event, vehicle in events:
        ev_info = {
            "event_id": event.event_id,
            "global_id": event.global_id,
            "vehicle_id": event.vehicle_id,
            "match_method": event.match_method,
            "crop_url": _to_crop_url(event.image_path),
            "plate_text": vehicle.plate_text if vehicle else None,
            "color": vehicle.color if vehicle else None,
            "color_conf": vehicle.color_conf if vehicle else None,
            "vehicle_type": vehicle.vehicle_type if vehicle else None,
            "camera_id": event.cam_id,
            "timestamp": to_vn_iso(event.timestamp),
            "t_end": to_vn_iso(event.t_end),
        }
        events_by_job_tracklet[(event.job_id, event.vehicle_id)] = ev_info

        journey_key = event.global_id or f"tracklet:{event.vehicle_id}"
        journey = journey_groups.setdefault(
            journey_key,
            {
                "global_id": event.global_id,
                "vehicle_id": event.vehicle_id,
                "cameras": [],
                "event_ids": [],
                "plate_text": None,
                "vehicle_type": None,
                "color": None,
                "events": [],
            },
        )
        if event.cam_id and event.cam_id not in journey["cameras"]:
            journey["cameras"].append(event.cam_id)
        journey["event_ids"].append(event.event_id)
        journey["events"].append(ev_info)
        journey["plate_text"] = journey["plate_text"] or ev_info["plate_text"]
        journey["vehicle_type"] = journey["vehicle_type"] or ev_info["vehicle_type"]
        journey["color"] = journey["color"] or ev_info["color"]

    jobs_out = []
    for job in jobs:
        config = (
            db.query(models.CameraConfigVersion)
            .filter(models.CameraConfigVersion.id == job.camera_config_version_id)
            .first()
            if job.camera_config_version_id
            else None
        )
        raw_path = _managed_file_to_delete(job.raw_json_path, RAW_JSON_DIR)
        payload = {}
        if raw_path and raw_path.is_file():
            try:
                with raw_path.open(encoding="utf-8") as source:
                    loaded = json.load(source)
                if isinstance(loaded, dict):
                    payload = loaded
            except (OSError, json.JSONDecodeError):
                logger.warning("Could not read video overlay JSON for job %s", job.job_id)

        video = payload.get("video")
        if not isinstance(video, dict):
            video = {}
        video_info = {
            key: video.get(key)
            for key in ("start_time", "fps", "width", "height", "n_frames", "duration_s")
        }
        tracklets_out = []
        tracklets = payload.get("tracklets")
        for tracklet in tracklets if isinstance(tracklets, list) else []:
            if not isinstance(tracklet, dict) or not tracklet.get("tracklet_id"):
                continue
            ev_info = events_by_job_tracklet.get((job.job_id, str(tracklet["tracklet_id"])))
            if not ev_info and not tracklet.get("is_moving", True):
                continue
            raw_boxes = tracklet.get("boxes")
            boxes = []
            if isinstance(raw_boxes, list):
                for box in raw_boxes:
                    if isinstance(box, (list, tuple)) and len(box) >= 5:
                        boxes.append(list(box[:5]))
            tracklet_info = {
                key: tracklet.get(key)
                for key in (
                    "tracklet_id",
                    "local_track_id",
                    "t_start",
                    "t_end",
                    "duration_s",
                    "n_frames",
                    "entry_edge",
                    "exit_edge",
                    "best_frame",
                    "best_box",
                )
            }
            tracklet_info["first_box"] = tracklet.get("first_box") or (
                boxes[0][1:5] if boxes else None
            )
            tracklet_info["last_box"] = tracklet.get("last_box") or (
                boxes[-1][1:5] if boxes else None
            )
            event_info = {
                "event_id": None,
                "global_id": None,
                "vehicle_id": None,
                "match_method": None,
                "crop_url": None,
                "plate_text": None,
                "color": None,
                "color_conf": None,
                "vehicle_type": None,
            }
            event_info.update(ev_info or {})
            tracklet_info.update(
                {
                    **event_info,
                    "has_boxes": bool(boxes),
                    "boxes": boxes,
                }
            )
            tracklets_out.append(tracklet_info)

        jobs_out.append(
            {
                "job_id": job.job_id,
                "video_id": job.video_id,
                "original_filename": job.original_filename,
                "file_size_bytes": job.file_size_bytes,
                "camera_id": job.camera_id,
                "start_time": job.start_time,
                "view": config.view if config else "unknown",
                "video": video_info,
                "has_boxes": any(
                    bool(tracklet.get("boxes")) for tracklet in tracklets_out
                ),
                "tracklets": tracklets_out,
            }
        )

    journeys = sorted(
        journey_groups.values(),
        key=lambda item: (
            item["events"][0]["timestamp"] or "",
            item["global_id"] or item["vehicle_id"] or "",
        ),
    )
    return {"batch_id": batch.batch_id, "jobs": jobs_out, "journeys": journeys}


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
    raw_json_paths = {job.raw_json_path for job in jobs if job.raw_json_path}
    match_run_ids = [
        row[0]
        for row in db.query(models.MatchRun.id)
        .filter(models.MatchRun.batch_id == batch_id)
        .all()
    ]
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
    if match_run_ids:
        db.query(models.MatchRunAssignment).filter(
            models.MatchRunAssignment.match_run_id.in_(match_run_ids)
        ).delete(synchronize_session=False)
    db.query(models.MatchDecision).filter(
        models.MatchDecision.batch_id == batch_id
    ).delete(synchronize_session=False)
    db.query(models.MatchRun).filter(
        models.MatchRun.batch_id == batch_id
    ).delete(synchronize_session=False)
    db.query(models.TrackletEmbedding).filter(
        models.TrackletEmbedding.batch_id == batch_id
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
    for raw_json_path in raw_json_paths:
        path = _managed_file_to_delete(raw_json_path, RAW_JSON_DIR)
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

def _probe_video_dimensions(path: Path):
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        logger.warning("ffprobe is unavailable; video dimensions were not checked")
        return None
    try:
        result = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=s=x:p=0",
                str(path),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=30,
        )
        width, height = (int(value) for value in result.stdout.strip().split("x", 1))
        return width, height
    except (OSError, ValueError, subprocess.SubprocessError):
        logger.exception("Could not probe uploaded video dimensions")
        return None


@app.post("/api/v1/jobs/check-duplicates", tags=["Batches & Jobs"])
def check_duplicate_videos(
    payload: dict = Body(...),
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    files = payload.get("files")
    if not isinstance(files, list):
        raise HTTPException(status_code=422, detail="Trường files phải là một danh sách.")

    target_batch_id = _clean_optional_str(payload.get("batch_id"))
    checked_files = []
    for file_info in files:
        if not isinstance(file_info, dict):
            raise HTTPException(status_code=422, detail="Mỗi phần tử files phải là một đối tượng.")
        filename = file_info.get("filename")
        size_bytes = file_info.get("size_bytes")
        if (
            not isinstance(filename, str)
            or not filename
            or not isinstance(size_bytes, int)
            or isinstance(size_bytes, bool)
            or size_bytes < 0
        ):
            raise HTTPException(
                status_code=422,
                detail="Mỗi tệp cần filename và size_bytes hợp lệ.",
            )
        clean_filename = Path(filename).name[:255]
        matching_jobs = (
            db.query(models.Job, models.Batch)
            .join(models.Batch, models.Job.batch_id == models.Batch.batch_id)
            .filter(
                models.Job.original_filename == clean_filename,
                models.Job.file_size_bytes == size_bytes,
            )
            .order_by(models.Job.created_at.asc())
            .all()
        )

        def duplicate_info(job, batch):
            return {
                "batch_id": batch.batch_id,
                "batch_name": batch.name,
                "camera_id": job.camera_id,
                "original_filename": job.original_filename,
            }

        checked_files.append(
            {
                "filename": filename,
                "size_bytes": size_bytes,
                "same_batch": [
                    duplicate_info(job, batch)
                    for job, batch in matching_jobs
                    if target_batch_id and job.batch_id == target_batch_id
                ],
                "other_batches": [
                    duplicate_info(job, batch)
                    for job, batch in matching_jobs
                    if job.batch_id != target_batch_id
                ],
            }
        )
    return {"files": checked_files}


@app.post("/api/v1/jobs/upload", tags=["Batches & Jobs"])
def upload_video_job(
    request: Request,
    video_file: UploadFile = File(..., description="Chỉ nhận file .mp4 (tối đa 2560 MB)"),
    camera_id: str = Form(..., description="Mã camera (VD: CAM_01)"),
    start_time: str = Form(..., description="Giờ bắt đầu quay chuẩn ISO +07:00"),
    start_time_source: str = Form("estimated"),
    batch_id: Optional[str] = Form(None),
    video_id: Optional[str] = Form(None),
    allow_duplicate: bool = Form(True),
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    batch_id_clean = _clean_optional_str(batch_id)
    if not batch_id_clean:
        video_file.file.close()
        raise HTTPException(status_code=400, detail="Thiếu batch_id.")
    batch = (
        db.query(models.Batch)
        .filter(models.Batch.batch_id == batch_id_clean)
        .with_for_update()
        .first()
    )
    if not batch:
        video_file.file.close()
        raise HTTPException(status_code=404, detail="Không tìm thấy batch.")
    if batch.is_sealed or batch.match_status in (
        "sealed",
        "matching",
        "matched",
        "completed",
        "done",
    ):
        video_file.file.close()
        raise HTTPException(status_code=409, detail="Batch đã khóa hoặc đã ghép, không nhận thêm video.")

    existing_jobs = (
        db.query(models.Job)
        .filter(models.Job.batch_id == batch_id_clean)
        .all()
    )
    if len(existing_jobs) >= batch.total_jobs:
        video_file.file.close()
        raise HTTPException(status_code=409, detail="Batch đã đủ số job đã khai báo.")
    cam_id_clean = camera_id.strip()
    if cam_id_clean and any(
        existing_job.camera_id == cam_id_clean for existing_job in existing_jobs
    ):
        video_file.file.close()
        raise HTTPException(status_code=409, detail="Camera này đã có job trong batch.")

    ext = Path(video_file.filename or "").suffix.lower()
    if ext != ".mp4":
        video_file.file.close()
        raise HTTPException(status_code=400, detail="Hệ thống chỉ chấp nhận định dạng video .mp4")

    cam_id_clean = camera_id.strip()
    start_time_clean = start_time.strip()
    if not cam_id_clean or not start_time_clean:
        video_file.file.close()
        raise HTTPException(status_code=400, detail="Thiếu camera_id hoặc start_time")
    if start_time_source not in ("clock_on_frame", "estimated"):
        video_file.file.close()
        raise HTTPException(
            status_code=422,
            detail="start_time_source phải là clock_on_frame hoặc estimated.",
        )

    clean_filename = Path(video_file.filename or "").name[:255] or None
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

    job_id = f"job_{uuid.uuid4().hex[:10]}"
    vid_id = _clean_optional_str(video_id) or f"vid_{cam_id_clean}_{uuid.uuid4().hex[:6]}"
    save_path = UPLOADS_DIR / f"{job_id}.mp4"
    active_camera_config = (
        db.query(models.CameraConfigVersion)
        .filter(
            models.CameraConfigVersion.camera_id == cam_id_clean,
            models.CameraConfigVersion.is_active.is_(True),
        )
        .order_by(models.CameraConfigVersion.version.desc())
        .first()
    )

    max_bytes = MAX_UPLOAD_MB * 1024 * 1024
    total_written = 0
    content_hash = hashlib.sha256()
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
                content_hash.update(chunk)
        if total_written == 0:
            save_path.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="File video rỗng (0 byte).")
    except HTTPException:
        save_path.unlink(missing_ok=True)
        raise
    except ClientDisconnect as error:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=499, detail="Client đã hủy tải video.") from error
    except Exception as e:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Lỗi lưu file video: {e}")
    finally:
        video_file.file.close()

    file_sha256 = content_hash.hexdigest()
    duplicate_jobs = (
        db.query(models.Job, models.Batch)
        .join(models.Batch, models.Job.batch_id == models.Batch.batch_id)
        .filter(models.Job.file_sha256 == file_sha256)
        .all()
    )
    same_batch_duplicate = next(
        (dup for dup, _ in duplicate_jobs if dup.batch_id == batch_id_clean),
        None,
    )
    other_batch_duplicate = next(
        (
            (dup, dup_batch)
            for dup, dup_batch in duplicate_jobs
            if dup.batch_id != batch_id_clean
        ),
        None,
    )
    if not allow_duplicate and same_batch_duplicate:
        save_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=409,
            detail=(
                "Video này đã có trong đợt hiện tại (trùng nội dung với "
                f"{same_batch_duplicate.camera_id} · "
                f"{same_batch_duplicate.original_filename or same_batch_duplicate.video_id})."
            ),
        )
    if not allow_duplicate and other_batch_duplicate:
        dup, dup_batch = other_batch_duplicate
        save_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=409,
            detail={
                "code": "DUPLICATE_VIDEO_OTHER_BATCH",
                "message": (
                    f"Video này đã từng được tải ở đợt "
                    f"'{dup_batch.name or dup.batch_id}' ({dup.camera_id})."
                ),
                "batch_id": dup.batch_id,
                "camera_id": dup.camera_id,
                "original_filename": dup.original_filename or dup.video_id,
            },
        )

    size_mb = round(total_written / (1024 * 1024), 2)
    video_dimensions = _probe_video_dimensions(save_path)
    resolution_warning = None
    if active_camera_config and video_dimensions and video_dimensions != (
        active_camera_config.frame_width,
        active_camera_config.frame_height,
    ):
        resolution_warning = (
            f"Video {video_dimensions[0]}x{video_dimensions[1]} khác ROI v"
            f"{active_camera_config.version} ({active_camera_config.frame_width}x"
            f"{active_camera_config.frame_height})"
        )
        logger.warning(
            "Video dimensions differ from active ROI config: camera_id=%s job_id=%s",
            cam_id_clean,
            job_id,
        )
    job = models.Job(
        job_id=job_id,
        batch_id=batch_id_clean,
        video_id=vid_id,
        original_filename=clean_filename,
        file_size_bytes=total_written,
        file_sha256=file_sha256,
        camera_id=cam_id_clean,
        camera_config_version_id=active_camera_config.id if active_camera_config else None,
        start_time=start_time_clean,
        start_time_source=start_time_source,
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

    response = {
        "status": "success",
        "job_id": job.job_id,
        "batch_id": job.batch_id,
        "video_id": job.video_id,
        "original_filename": job.original_filename,
        "file_size_bytes": job.file_size_bytes,
        "camera_id": job.camera_id,
        "start_time": job.start_time,
        "start_time_source": job.start_time_source,
        "camera_config_version_id": job.camera_config_version_id,
        "video_dimensions": list(video_dimensions) if video_dimensions else None,
        "resolution_warning": resolution_warning,
        "job_status": job.status,
        "size_mb": size_mb,
    }
    if other_batch_duplicate:
        dup, dup_batch = other_batch_duplicate
        response["duplicate_warning"] = {
            "code": "DUPLICATE_VIDEO_OTHER_BATCH",
            "message": (
                f"Video này đã từng được tải ở đợt "
                f"'{dup_batch.name or dup.batch_id}' ({dup.camera_id})."
            ),
            "batch_id": dup.batch_id,
            "camera_id": dup.camera_id,
            "original_filename": dup.original_filename or dup.video_id,
        }
    return response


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
        "original_filename": job.original_filename,
        "file_size_bytes": job.file_size_bytes,
        "camera_id": job.camera_id,
        "start_time": job.start_time,
        "start_time_source": job.start_time_source,
        "camera_config_version_id": job.camera_config_version_id,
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

    trigger = db.query(models.KaggleTrigger).filter(models.KaggleTrigger.id == 1).first()
    kaggle_state = "idle"
    triggered_at = trigger.triggered_at if trigger else None
    if any(worker["online"] for worker in active_workers):
        kaggle_state = "running"
    elif trigger and trigger.state == "failed":
        kaggle_state = "idle"
    elif triggered_at and (now - triggered_at).total_seconds() <= 180:
        kaggle_state = "waiting_kaggle"

    return {
        "online": any(w["online"] for w in active_workers),
        "offline_threshold_sec": HEARTBEAT_OFFLINE_SEC,
        "workers": active_workers,
        "kaggle_state": kaggle_state,
        "triggered_at": to_vn_iso(triggered_at),
        "kaggle_error": trigger.last_error if trigger and trigger.state == "failed" else None,
    }


def _run_kaggle_push(kernel_dir: str, kaggle_env: dict) -> None:
    try:
        with tempfile.TemporaryDirectory(prefix="kaggle-config-") as config_dir:
            kaggle_env["KAGGLE_CONFIG_DIR"] = config_dir
            subprocess.run(
                ["kaggle", "kernels", "push", "-p", kernel_dir],
                check=True,
                capture_output=True,
                text=True,
                timeout=180,
                env=kaggle_env,
            )
    except (OSError, subprocess.SubprocessError):
        logger.exception("Kaggle kernel push failed")
        with SessionLocal() as db:
            trigger = db.query(models.KaggleTrigger).filter(models.KaggleTrigger.id == 1).first()
            if trigger:
                trigger.state = "failed"
                trigger.last_error = "Không thể gửi notebook lên Kaggle; kiểm tra cấu hình và log máy chủ."
                db.commit()


def _load_kaggle_env_values(app_env_path: Path, backend_env_path: Path) -> dict:
    env_values = {}
    for env_path in (app_env_path, backend_env_path):
        if env_path.is_file():
            env_values.update(dotenv_values(env_path, interpolate=False))
    for key in (
        "KAGGLE_USERNAME",
        "KAGGLE_KEY",
        "KAGGLE_API_TOKEN",
        "KAGGLE_KERNEL_SLUG",
        "KAGGLE_KERNEL_DIR",
    ):
        if os.getenv(key) is not None:
            env_values[key] = os.environ[key]
    return env_values


@app.post("/api/v1/worker/trigger-kaggle", tags=["Worker Queue"])
def trigger_kaggle(
    background_tasks: BackgroundTasks,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    app_env_path = Path(__file__).resolve().parent / ".env"
    backend_env_path = app_env_path.parent.parent / ".env"
    env_values = _load_kaggle_env_values(app_env_path, backend_env_path)
    username = env_values.get("KAGGLE_USERNAME")
    api_key = env_values.get("KAGGLE_KEY")
    api_token = env_values.get("KAGGLE_API_TOKEN")
    kernel_slug = env_values.get("KAGGLE_KERNEL_SLUG")
    kernel_dir = env_values.get("KAGGLE_KERNEL_DIR")
    if not kernel_slug or not kernel_dir or not (api_token or (username and api_key)):
        raise HTTPException(
            status_code=503,
            detail="Thiếu cấu hình Kaggle trong Backend/.env hoặc Backend/App/.env",
        )
    if not shutil.which("kaggle") or not Path(kernel_dir).is_dir():
        raise HTTPException(
            status_code=503,
            detail="Không tìm thấy Kaggle CLI hoặc thư mục notebook đã cấu hình.",
        )
    metadata_path = Path(kernel_dir) / "kernel-metadata.json"
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="Thiếu hoặc sai kernel-metadata.json.")
    if metadata.get("id") != kernel_slug:
        raise HTTPException(
            status_code=409,
            detail="KAGGLE_KERNEL_SLUG không khớp với id trong kernel-metadata.json.",
        )

    trigger = (
        db.query(models.KaggleTrigger)
        .filter(models.KaggleTrigger.id == 1)
        .with_for_update()
        .first()
    )
    if not trigger:
        trigger = models.KaggleTrigger(id=1, state="idle")
        db.add(trigger)
        db.flush()
    now = now_vn_naive()
    cutoff = now - timedelta(seconds=180)
    worker_online = any(
        heartbeat.last_seen_at >= now - timedelta(seconds=HEARTBEAT_OFFLINE_SEC)
        for heartbeat in db.query(models.WorkerHeartbeat).all()
    )
    if worker_online:
        raise HTTPException(status_code=409, detail="Đã có worker online; không kích hoạt Kaggle.")
    if trigger.triggered_at and trigger.triggered_at >= cutoff:
        raise HTTPException(status_code=409, detail="Kaggle vừa được kích hoạt trong 180 giây gần nhất.")

    kaggle_env = os.environ.copy()
    for key in ("KAGGLE_USERNAME", "KAGGLE_KEY", "KAGGLE_API_TOKEN"):
        kaggle_env.pop(key, None)
    kaggle_env["KAGGLE_KERNEL_SLUG"] = str(kernel_slug)
    if api_token:
        kaggle_env["KAGGLE_API_TOKEN"] = str(api_token)
    else:
        kaggle_env["KAGGLE_USERNAME"] = str(username)
        kaggle_env["KAGGLE_KEY"] = str(api_key)
    trigger.triggered_at = now
    trigger.state = "waiting_kaggle"
    trigger.last_error = None
    db.commit()
    background_tasks.add_task(_run_kaggle_push, str(kernel_dir), kaggle_env)
    return {
        "status": "success",
        "kaggle_state": "waiting_kaggle",
        "triggered_at": to_vn_iso(now),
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
        .with_for_update(skip_locked=True)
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

    camera_config = None
    if job.camera_config_version_id:
        config = (
            db.query(models.CameraConfigVersion)
            .filter(models.CameraConfigVersion.id == job.camera_config_version_id)
            .first()
        )
        if config:
            camera_config = {
                "view": config.view,
                "frame_size": [config.frame_width, config.frame_height],
                "roi": config.roi_json,
                "roi_version": config.version,
            }
    return {
        "job_id": job.job_id,
        "video_id": job.video_id,
        "camera_id": job.camera_id,
        "start_time": job.start_time,
        "start_time_source": job.start_time_source,
        "camera_config": camera_config,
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


def _video_for_media(video_id: str, db: Session) -> Path:
    job = db.query(models.Job).filter(models.Job.video_id == video_id).first()
    if not job or not job.video_path:
        raise HTTPException(status_code=404, detail="Không tìm thấy video")
    path = _managed_file_to_delete(job.video_path, UPLOADS_DIR)
    if not path:
        raise HTTPException(status_code=404, detail="File video không còn trên máy chủ")
    if not path.exists() or not path.is_file():
        raise HTTPException(
            status_code=404,
            detail="Video gốc đã quá hạn lưu trữ 7 ngày",
        )
    return path


@app.get("/api/v1/videos/{video_id}/first-frame", tags=["Protected Media"])
def get_video_first_frame(
    video_id: str,
    current_user: models.User = Depends(get_current_user_for_media),
    db: Session = Depends(get_db),
):
    path = _video_for_media(video_id, db)
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise HTTPException(status_code=503, detail="Máy chủ chưa cài ffmpeg.")
    try:
        result = subprocess.run(
            [
                ffmpeg,
                "-v",
                "error",
                "-i",
                str(path),
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "pipe:1",
            ],
            check=True,
            capture_output=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        logger.exception("Could not extract first frame from video_id=%s", video_id)
        raise HTTPException(status_code=422, detail="Không thể trích xuất khung hình đầu tiên.")
    if not result.stdout:
        raise HTTPException(status_code=422, detail="Video không có khung hình đọc được.")
    return Response(content=result.stdout, media_type="image/jpeg")


@app.get("/api/v1/videos/{video_id}/stream-url", tags=["Protected Media"])
def create_video_stream_url(
    video_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _video_for_media(video_id, db)
    token = create_video_stream_token(current_user, video_id)
    return {
        "stream_url": f"/api/v1/videos/{video_id}/stream?token={token}",
        "expires_in": 300,
    }


@app.get("/api/v1/videos/{video_id}/stream", tags=["Protected Media"])
def stream_video(
    video_id: str,
    request: Request,
    current_user: models.User = Depends(get_current_user_for_video_stream),
    db: Session = Depends(get_db),
):
    path = _video_for_media(video_id, db)
    file_size = path.stat().st_size
    range_header = request.headers.get("range")
    if not range_header:
        return FileResponse(path=str(path), media_type="video/mp4", headers={"Accept-Ranges": "bytes"})
    try:
        unit, value = range_header.split("=", 1)
        start_text, end_text = value.split("-", 1)
        if unit.strip() != "bytes" or "," in value:
            raise ValueError
        if not start_text:
            suffix_length = int(end_text)
            if suffix_length <= 0:
                raise ValueError
            start = max(0, file_size - suffix_length)
            end = file_size - 1
        else:
            start = int(start_text)
            end = min(int(end_text), file_size - 1) if end_text else file_size - 1
        if start < 0 or start >= file_size or end < start:
            raise ValueError
    except (ValueError, TypeError):
        return Response(
            status_code=416,
            headers={"Content-Range": f"bytes */{file_size}", "Accept-Ranges": "bytes"},
        )

    content_length = end - start + 1

    def content():
        with path.open("rb") as source:
            source.seek(start)
            remaining = content_length
            while remaining:
                chunk = source.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        content(),
        status_code=206,
        media_type="video/mp4",
        headers={
            "Accept-Ranges": "bytes",
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(content_length),
        },
    )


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

    if req.retryable and (job.retry_count or 0) < JOB_MAX_RETRIES:
        job.retry_count = (job.retry_count or 0) + 1
        job.status = "pending"
        job.worker_id = None
    else:
        job.status = "failed"

    _upsert_worker_heartbeat(db, worker_id=req.worker_id, current_job_id=None, progress=None)
    db.commit()
    return {"job_id": job.job_id, "status": job.status, "retry_count": job.retry_count}


def _normalize_reid_models(pipeline: dict) -> list:
    raw_reid_models = pipeline.get("reid_models")
    normalized_models = []
    if raw_reid_models is not None:
        if not isinstance(raw_reid_models, list):
            raise ValueError("run.pipeline.reid_models phải là một mảng")
        for item in raw_reid_models:
            if isinstance(item, str) and item.strip():
                normalized_models.append(item.strip())
            elif isinstance(item, dict) and (item.get("name") or item.get("model")):
                model_name = str(item.get("name") or item.get("model")).strip()
                if not model_name:
                    raise ValueError("Phần tử trong run.pipeline.reid_models không hợp lệ")
                normalized_models.append(model_name)
            else:
                raise ValueError("Phần tử trong run.pipeline.reid_models không hợp lệ")
    elif pipeline.get("reid_model"):
        model_name = str(pipeline["reid_model"]).strip()
        if model_name:
            normalized_models.append(model_name)
    return normalized_models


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
        if not isinstance(payload, dict):
            raise ValueError("JSON gốc phải là một object")
    except Exception as e:
        json_file.file.close()
        if crops_zip is not None:
            crops_zip.file.close()
        raise HTTPException(status_code=400, detail=f"File JSON không hợp lệ: {e}")

    raw_json_path = RAW_JSON_DIR / (
        f"{clean_job_id}.json" if clean_job_id else f"result_{uuid.uuid4().hex}.json"
    )
    raw_json_committed = False
    try:
        raw_json_path.write_bytes(raw_bytes)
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

        if job:
            job.status = "done"
            job.progress = 100
            job.error_message = None
            job.error_log = None
            job.raw_json_path = str(raw_json_path)
            run_info = payload.get("run")
            if run_info is None:
                run_info = {}
            if not isinstance(run_info, dict):
                raise ValueError("run phải là một object")
            source = run_info.get("start_time_source")
            if source in ("clock_on_frame", "estimated"):
                job.start_time_source = source
            pipeline = run_info.get("pipeline")
            if pipeline is None:
                pipeline = {}
            if not isinstance(pipeline, dict):
                raise ValueError("run.pipeline phải là một object")
            job.reid_models = _normalize_reid_models(pipeline)
            roi_version = pipeline.get("roi_version")
            if type(roi_version) is not int or roi_version < 0:
                camera_config = (
                    db.query(models.CameraConfigVersion)
                    .filter(models.CameraConfigVersion.id == job.camera_config_version_id)
                    .first()
                    if job.camera_config_version_id else None
                )
                roi_version = camera_config.version if camera_config else None
            job.roi_version = roi_version
            _upsert_worker_heartbeat(db, worker_id=clean_worker_id, current_job_id=None, progress=None)

        db.commit()
        raw_json_committed = True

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
        db.rollback()
        if not raw_json_committed:
            raw_json_path.unlink(missing_ok=True)
        raise
    except ValueError as e:
        db.rollback()
        if not raw_json_committed:
            raw_json_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"Dữ liệu AI không hợp lệ: {e}")
    except Exception as e:
        db.rollback()
        if not raw_json_committed:
            raw_json_path.unlink(missing_ok=True)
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
    active_run = (
        db.query(models.MatchRun)
        .filter(
            models.MatchRun.batch_id == batch_id,
            models.MatchRun.is_active.is_(True),
        )
        .first()
    )
    q = db.query(models.MatchCandidate).filter(models.MatchCandidate.batch_id == batch_id)
    if active_run:
        q = q.filter(models.MatchCandidate.match_run_id == active_run.id)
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


@app.get("/api/v1/batches/{batch_id}/decisions", tags=["Matching Review"])
def list_match_decisions(
    batch_id: str,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first():
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    rows = (
        db.query(models.MatchDecision)
        .filter(models.MatchDecision.batch_id == batch_id)
        .order_by(models.MatchDecision.updated_at.desc())
        .all()
    )
    data = [
        {
            "id": row.id,
            "tracklet_a": row.tracklet_a,
            "tracklet_b": row.tracklet_b,
            "decision": row.decision,
            "decided_by": row.decided_by,
            "updated_at": to_vn_iso(row.updated_at),
        }
        for row in rows
    ]
    return {"status": "success", "total": len(rows), "data": data}


def _store_match_decision(
    db: Session,
    batch_id: str,
    tracklet_a: str,
    tracklet_b: str,
    decision: str,
    username: str,
):
    if tracklet_a == tracklet_b:
        raise HTTPException(status_code=400, detail="Hai tracklet phải khác nhau.")
    batch = (
        db.query(models.Batch)
        .filter(models.Batch.batch_id == batch_id)
        .with_for_update()
        .first()
    )
    if not batch:
        raise HTTPException(status_code=404, detail="Không tìm thấy batch")
    if batch.match_status == "matching":
        raise HTTPException(status_code=409, detail="Batch đang được ghép; quyết định chưa được lưu.")
    tracklet_ids = {tracklet_a, tracklet_b}
    event_rows = (
        db.query(models.Event.vehicle_id, models.Event.cam_id)
        .filter(
            models.Event.batch_id == batch_id,
            models.Event.vehicle_id.in_(tracklet_ids),
        )
        .all()
    )
    cameras_by_tracklet = {}
    for row in event_rows:
        cameras_by_tracklet.setdefault(row.vehicle_id, set()).add(row.cam_id)
    active_run = (
        db.query(models.MatchRun)
        .filter(
            models.MatchRun.batch_id == batch_id,
            models.MatchRun.is_active.is_(True),
        )
        .first()
    )
    assigned_tracklets = set()
    if active_run:
        assigned_tracklets = {
            row[0]
            for row in db.query(models.MatchRunAssignment.tracklet_id)
            .filter(
                models.MatchRunAssignment.match_run_id == active_run.id,
                models.MatchRunAssignment.tracklet_id.in_(tracklet_ids),
            )
            .all()
        }
    known_tracklets = set(cameras_by_tracklet) | assigned_tracklets
    if any(tracklet_id not in known_tracklets for tracklet_id in tracklet_ids):
        raise HTTPException(
            status_code=404,
            detail="Không tìm thấy một hoặc cả hai tracklet trong batch.",
        )
    if decision == "same" and any(
        tracklet_id not in cameras_by_tracklet for tracklet_id in tracklet_ids
    ):
        missing_camera_ids = {
            tracklet_id for tracklet_id in tracklet_ids
            if tracklet_id not in cameras_by_tracklet
        }
        for job in db.query(models.Job).filter(models.Job.batch_id == batch_id).all():
            raw_path = _managed_file_to_delete(job.raw_json_path, RAW_JSON_DIR)
            if not raw_path or not raw_path.is_file():
                continue
            with raw_path.open(encoding="utf-8") as source:
                payload = json.load(source)
            video = payload.get("video") or {}
            camera_id = video.get("camera_id") or job.camera_id
            for tracklet in payload.get("tracklets") or []:
                tracklet_id = tracklet.get("tracklet_id")
                if tracklet_id in missing_camera_ids:
                    cameras_by_tracklet.setdefault(tracklet_id, set()).add(camera_id)
        if any(not cameras_by_tracklet.get(tracklet_id) for tracklet_id in tracklet_ids):
            raise HTTPException(
                status_code=409,
                detail="Không thể xác minh camera của tracklet để xác nhận same.",
            )
    if decision == "same" and cameras_by_tracklet[tracklet_a] & cameras_by_tracklet[tracklet_b]:
        raise HTTPException(
            status_code=409,
            detail="Không thể xác nhận same cho hai tracklet thuộc cùng camera.",
        )
    left, right = sorted((tracklet_a, tracklet_b))
    saved = (
        db.query(models.MatchDecision)
        .filter(
            models.MatchDecision.batch_id == batch_id,
            models.MatchDecision.tracklet_a == left,
            models.MatchDecision.tracklet_b == right,
        )
        .first()
    )
    if saved:
        saved.decision = decision
        saved.decided_by = username
        saved.updated_at = now_vn_naive()
    else:
        saved = models.MatchDecision(
            batch_id=batch_id,
            tracklet_a=left,
            tracklet_b=right,
            decision=decision,
            decided_by=username,
        )
        db.add(saved)
    if active_run:
        db.query(models.MatchCandidate).filter(
            models.MatchCandidate.batch_id == batch_id,
            models.MatchCandidate.match_run_id == active_run.id,
            or_(
                and_(
                    models.MatchCandidate.tracklet_a == left,
                    models.MatchCandidate.tracklet_b == right,
                ),
                and_(
                    models.MatchCandidate.tracklet_a == right,
                    models.MatchCandidate.tracklet_b == left,
                ),
            ),
        ).update(
            {
                models.MatchCandidate.status: decision,
                models.MatchCandidate.updated_at: now_vn_naive(),
            },
            synchronize_session=False,
        )
    return saved


@app.put("/api/v1/batches/{batch_id}/decisions", tags=["Matching Review"])
def put_match_decision(
    batch_id: str,
    req: schemas.MatchDecisionRequest,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    decision = _store_match_decision(
        db, batch_id, req.tracklet_a, req.tracklet_b, req.decision, current_user.username
    )
    log_audit(
        db,
        action="SAVE_MATCH_DECISION",
        user=current_user,
        target_type="match_decision",
        target_id=f"{batch_id}:{decision.tracklet_a}:{decision.tracklet_b}",
        detail={"decision": decision.decision},
        request=request,
    )
    db.commit()
    return {
        "status": "success",
        "tracklet_a": decision.tracklet_a,
        "tracklet_b": decision.tracklet_b,
        "decision": decision.decision,
    }


@app.delete("/api/v1/batches/{batch_id}/decisions", tags=["Matching Review"])
def delete_match_decision(
    batch_id: str,
    request: Request,
    tracklet_a: str = Query(..., min_length=1, max_length=120),
    tracklet_b: str = Query(..., min_length=1, max_length=120),
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    left, right = sorted((tracklet_a, tracklet_b))
    decision = (
        db.query(models.MatchDecision)
        .filter(
            models.MatchDecision.batch_id == batch_id,
            models.MatchDecision.tracklet_a == left,
            models.MatchDecision.tracklet_b == right,
        )
        .first()
    )
    if not decision:
        raise HTTPException(status_code=404, detail="Không tìm thấy quyết định ghép.")
    log_audit(
        db,
        action="DELETE_MATCH_DECISION",
        user=current_user,
        target_type="match_decision",
        target_id=f"{batch_id}:{left}:{right}",
        request=request,
    )
    db.delete(decision)
    db.commit()
    return {"status": "success", "deleted": True}


@app.post("/api/v1/candidates/{candidate_id}/decide", tags=["Matching Review"])
def decide_candidate(
    candidate_id: int,
    req: schemas.CandidateDecisionRequest,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user: models.User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    cand = db.query(models.MatchCandidate).filter(models.MatchCandidate.id == candidate_id).first()
    if not cand:
        raise HTTPException(status_code=404, detail="Không tìm thấy cặp ứng viên")

    _store_match_decision(
        db, cand.batch_id, cand.tracklet_a, cand.tracklet_b, req.decision, current_user.username
    )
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

    background_tasks.add_task(_run_versioned_match_background, cand.batch_id)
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
    match_method: Optional[str] = Query(None),
    sort: Literal["asc", "desc"] = Query("asc"),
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
        if match_method is not None:
            query = query.filter(models.Event.match_method == match_method.strip())
        if start_time:
            query = query.filter(models.Event.timestamp >= parse_vn_naive(start_time))
        if end_time:
            query = query.filter(models.Event.timestamp <= parse_vn_naive(end_time))

        total = query.count()
        order_by = (
            models.Event.timestamp.desc()
            if sort == "desc"
            else models.Event.timestamp.asc()
        )
        results = query.order_by(order_by).offset(offset).limit(limit).all()

        filters = {
            k: v
            for k, v in {
                "plate_text": plate_text,
                "cam_id": cam_id,
                "global_id": global_id,
                "batch_id": batch_id,
                "vehicle_type": vehicle_type,
                "color": color,
                "match_method": match_method,
                "start_time": start_time.isoformat() if start_time else None,
                "end_time": end_time.isoformat() if end_time else None,
            }.items()
            if v is not None and (not isinstance(v, str) or v.strip())
        }
        if match_method is not None:
            filters["match_method"] = match_method.strip()
        if filters and offset == 0:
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

        if data.embedding_data:
            db.add(
                models.FeatureVector(
                    cam_id=data.cam_id,
                    vehicle_id=data.vehicle_id,
                    embedding_data=data.embedding_data,
                )
            )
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
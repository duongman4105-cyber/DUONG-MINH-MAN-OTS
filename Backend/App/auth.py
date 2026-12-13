from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

import models
from config import (
    DEFAULT_ADMIN_PASSWORD,
    DEFAULT_ADMIN_USERNAME,
    JWT_ALGORITHM,
    JWT_EXPIRE_MINUTES,
    JWT_SECRET_KEY,
)
from database import get_db

bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(plain_password: str) -> str:
    return bcrypt.hashpw(plain_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain_password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def create_access_token(user: models.User) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "iat": now,
        "exp": now + timedelta(minutes=JWT_EXPIRE_MINUTES),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def create_video_stream_token(user: models.User, video_id: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "scope": "video_stream",
        "video_id": video_id,
        "iat": now,
        "exp": now + timedelta(minutes=5),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def _decode_user_from_token(token: str, db: Session) -> models.User:
    try:
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        user_id = int(payload.get("sub"))
    except Exception:
        raise HTTPException(status_code=401, detail="Token không hợp lệ hoặc đã hết hạn")

    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Tài khoản không tồn tại hoặc đã bị khóa")
    return user


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> models.User:
    if not credentials or not credentials.credentials:
        raise HTTPException(status_code=401, detail="Yêu cầu đăng nhập (thiếu Bearer Token)")
    return _decode_user_from_token(credentials.credentials, db)


def get_current_user_for_media(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> models.User:
    raw_token = credentials.credentials if credentials and credentials.credentials else None
    if not raw_token:
        raise HTTPException(status_code=401, detail="Yêu cầu JWT để xem ảnh crop")
    return _decode_user_from_token(raw_token, db)


def get_current_user_for_video_stream(
    video_id: str,
    token: Optional[str] = Query(None),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> models.User:
    if token:
        try:
            payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
            if payload.get("scope") != "video_stream" or payload.get("video_id") != video_id:
                raise ValueError("Invalid video stream token scope")
            user_id = int(payload.get("sub"))
        except (jwt.PyJWTError, TypeError, ValueError):
            raise HTTPException(status_code=401, detail="Token xem video không hợp lệ hoặc đã hết hạn")
        user = db.query(models.User).filter(models.User.id == user_id).first()
        if not user or not user.is_active:
            raise HTTPException(status_code=401, detail="Tài khoản không tồn tại hoặc đã bị khóa")
        return user

    raw_token = credentials.credentials if credentials and credentials.credentials else None
    if not raw_token:
        raise HTTPException(status_code=401, detail="Yêu cầu JWT để xem video")
    return _decode_user_from_token(raw_token, db)


def require_admin(current_user: models.User = Depends(get_current_user)) -> models.User:
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Chỉ quản trị viên (admin) mới có quyền thực hiện")
    return current_user


def log_audit(
    db: Session,
    action: str,
    user: Optional[models.User] = None,
    username_fallback: Optional[str] = None,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    detail: Optional[Dict[str, Any]] = None,
    request: Optional[Request] = None,
) -> None:
    ip = None
    if request:
        forwarded = request.headers.get("x-forwarded-for")
        ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else None)
    db.add(
        models.AuditLog(
            user_id=user.id if user else None,
            username=user.username if user else username_fallback,
            action=action,
            target_type=target_type,
            target_id=str(target_id) if target_id is not None else None,
            detail=detail,
            ip_address=ip,
        )
    )


def ensure_default_admin(db: Session) -> None:
    if db.query(models.User).count() == 0:
        db.add(
            models.User(
                username=DEFAULT_ADMIN_USERNAME,
                password_hash=hash_password(DEFAULT_ADMIN_PASSWORD),
                full_name="Quản trị hệ thống G3.10",
                role="admin",
                is_active=True,
            )
        )
        db.commit()
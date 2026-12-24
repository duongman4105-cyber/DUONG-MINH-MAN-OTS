from datetime import datetime, timedelta, timezone

from sqlalchemy import (
    Boolean,
    BigInteger,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)

from database import Base

VN_TZ = timezone(timedelta(hours=7))


def now_vn_naive() -> datetime:
    return datetime.now(VN_TZ).replace(tzinfo=None)


class Camera(Base):
    __tablename__ = "Cameras"
    cam_id = Column(String(64), primary_key=True)
    site_id = Column(String(64), ForeignKey("Sites.site_id"), nullable=True, index=True)
    cam_name = Column(String(120), nullable=False)
    location = Column(String(255), nullable=True)
    rtsp_url = Column(String(255), nullable=True)
    status = Column(String(20), default="active")


class Site(Base):
    __tablename__ = "Sites"
    site_id = Column(String(64), primary_key=True)
    name = Column(String(120), nullable=True)


class CameraConfigVersion(Base):
    __tablename__ = "camera_config_versions"
    __table_args__ = (UniqueConstraint("camera_id", "version", name="uq_camera_config_version"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    camera_id = Column(String(64), ForeignKey("Cameras.cam_id"), nullable=False, index=True)
    version = Column(Integer, nullable=False)
    view = Column(String(20), nullable=False, default="unknown")
    frame_width = Column(Integer, nullable=False)
    frame_height = Column(Integer, nullable=False)
    roi_json = Column(JSON, nullable=True)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_at = Column(DateTime, default=now_vn_naive)


class TopologyVersion(Base):
    __tablename__ = "topology_versions"
    __table_args__ = (UniqueConstraint("site_id", "version", name="uq_topology_site_version"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    site_id = Column(String(64), ForeignKey("Sites.site_id"), nullable=False, index=True)
    version = Column(Integer, nullable=False)
    routes_json = Column(JSON, nullable=False, default=list)
    overlap_json = Column(JSON, nullable=False, default=list)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_at = Column(DateTime, default=now_vn_naive)


class Batch(Base):
    __tablename__ = "Batches"
    batch_id = Column(String(64), primary_key=True)
    site_id = Column(String(64), ForeignKey("Sites.site_id"), nullable=True, index=True)
    topology_version_id = Column(Integer, ForeignKey("topology_versions.id"), nullable=True)
    name = Column(String(150), nullable=True)
    total_jobs = Column(Integer, default=1, nullable=False)
    is_sealed = Column(Boolean, default=False, nullable=False)
    match_status = Column(String(20), default="waiting", index=True)  # waiting | matching | done | failed
    match_summary = Column(JSON, nullable=True)
    match_error = Column(Text, nullable=True)
    # Cross-camera matching options chosen for this batch; NULL means the backend defaults.
    match_options = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=now_vn_naive)
    updated_at = Column(DateTime, default=now_vn_naive, onupdate=now_vn_naive)


class Job(Base):
    __tablename__ = "Jobs"
    job_id = Column(String(64), primary_key=True)
    batch_id = Column(String(64), ForeignKey("Batches.batch_id"), index=True, nullable=False)
    video_id = Column(String(120), nullable=False)
    original_filename = Column(String(255), nullable=True)
    file_size_bytes = Column(BigInteger, nullable=True)
    file_sha256 = Column(String(64), nullable=True, index=True)
    camera_id = Column(String(64), ForeignKey("Cameras.cam_id"), index=True, nullable=False)
    camera_config_version_id = Column(
        Integer, ForeignKey("camera_config_versions.id"), nullable=True
    )
    start_time = Column(String(40), nullable=False)  # ISO giờ VN (+07:00)
    start_time_source = Column(String(20), nullable=False, default="estimated")
    video_path = Column(String(255), nullable=True)
    raw_json_path = Column(String(512), nullable=True)
    reid_models = Column(JSON, nullable=True)
    roi_version = Column(Integer, nullable=True)
    status = Column(String(20), default="pending", index=True)  # pending | processing | done | failed
    worker_id = Column(String(100), nullable=True, index=True)
    progress = Column(Integer, nullable=True)
    retry_count = Column(Integer, default=0, nullable=False)
    error_message = Column(String(500), nullable=True)
    error_log = Column(Text, nullable=True)
    started_at = Column(DateTime, nullable=True)
    last_heartbeat_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=now_vn_naive)
    updated_at = Column(DateTime, default=now_vn_naive, onupdate=now_vn_naive)


class WorkerHeartbeat(Base):
    __tablename__ = "WorkerHeartbeats"
    worker_id = Column(String(100), primary_key=True)
    current_job_id = Column(String(64), nullable=True)
    progress = Column(Integer, nullable=True)
    last_seen_at = Column(DateTime, nullable=False)


class Vehicle(Base):
    __tablename__ = "Vehicles"
    vehicle_id = Column(String(120), primary_key=True)
    plate_text = Column(String(30), nullable=True, index=True)
    plate_conf = Column(Float, nullable=True)
    color = Column(String(30), nullable=True)
    color_conf = Column(Float, nullable=True)
    vehicle_type = Column(String(50), nullable=True)
    type_conf = Column(Float, nullable=True)
    first_detected = Column(DateTime, default=now_vn_naive)


class Event(Base):
    __tablename__ = "Events"
    event_id = Column(Integer, primary_key=True, autoincrement=True)
    batch_id = Column(String(64), ForeignKey("Batches.batch_id"), nullable=True, index=True)
    job_id = Column(String(64), ForeignKey("Jobs.job_id"), nullable=True, index=True)
    video_id = Column(String(120), nullable=True)
    cam_id = Column(String(64), ForeignKey("Cameras.cam_id"), index=True)
    vehicle_id = Column(String(120), ForeignKey("Vehicles.vehicle_id"), index=True)
    global_id = Column(String(120), nullable=True, index=True)
    timestamp = Column(DateTime, index=True, default=now_vn_naive)  # t_start (giờ VN)
    t_end = Column(DateTime, nullable=True)
    entry_edge = Column(String(20), nullable=True)
    exit_edge = Column(String(20), nullable=True)
    is_moving = Column(Boolean, default=True)
    n_crops = Column(Integer, default=0)
    image_path = Column(String(255), nullable=True)
    confidence_score = Column(Float, nullable=True)
    match_method = Column(String(50), nullable=True)


class FeatureVector(Base):
    __tablename__ = "FeatureVectors"
    id = Column(Integer, primary_key=True, autoincrement=True)
    cam_id = Column(String(64), ForeignKey("Cameras.cam_id"), index=True)
    vehicle_id = Column(String(120), ForeignKey("Vehicles.vehicle_id"), index=True)
    embedding_data = Column(JSON, nullable=False)
    created_at = Column(DateTime, default=now_vn_naive)


class TrackletEmbedding(Base):
    __tablename__ = "tracklet_embeddings"

    id = Column(Integer, primary_key=True, autoincrement=True)
    tracklet_id = Column(String(120), nullable=False, index=True)
    batch_id = Column(String(64), ForeignKey("Batches.batch_id"), nullable=True, index=True)
    job_id = Column(String(64), ForeignKey("Jobs.job_id"), nullable=True, index=True)
    model_name = Column(String(120), nullable=False)
    dim = Column(Integer, nullable=False)
    n_crops = Column(Integer, nullable=False, default=0)
    vector_json = Column(JSON, nullable=False)
    created_at = Column(DateTime, default=now_vn_naive)


class MatchCandidate(Base):
    __tablename__ = "MatchCandidates"
    id = Column(Integer, primary_key=True, autoincrement=True)
    batch_id = Column(String(64), ForeignKey("Batches.batch_id"), index=True, nullable=False)
    match_run_id = Column(Integer, ForeignKey("match_runs.id"), nullable=True, index=True)
    tracklet_a = Column(String(120), nullable=False)
    tracklet_b = Column(String(120), nullable=False)
    camera_a = Column(String(64), nullable=False)
    camera_b = Column(String(64), nullable=False)
    crop_a = Column(String(255), nullable=True)
    crop_b = Column(String(255), nullable=True)
    score = Column(Float, nullable=False)
    gap_s = Column(Float, nullable=False)
    kind = Column(String(120), nullable=True)
    global_id_a = Column(String(120), nullable=True)
    global_id_b = Column(String(120), nullable=True)
    status = Column(String(20), default="pending", index=True)  # pending | same | different
    updated_at = Column(DateTime, default=now_vn_naive, onupdate=now_vn_naive)


class MatchDecision(Base):
    __tablename__ = "match_decisions"
    __table_args__ = (
        UniqueConstraint("batch_id", "tracklet_a", "tracklet_b", name="uq_match_decision_pair"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    batch_id = Column(String(64), ForeignKey("Batches.batch_id"), nullable=False, index=True)
    tracklet_a = Column(String(120), nullable=False)
    tracklet_b = Column(String(120), nullable=False)
    decision = Column(String(20), nullable=False)
    decided_by = Column(String(64), nullable=True)
    updated_at = Column(DateTime, default=now_vn_naive, onupdate=now_vn_naive)


class MatchRun(Base):
    __tablename__ = "match_runs"
    __table_args__ = (
        UniqueConstraint("batch_id", "run_version", name="uq_match_run_version"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    batch_id = Column(String(64), ForeignKey("Batches.batch_id"), nullable=False, index=True)
    run_version = Column(Integer, nullable=False)
    topology_version_id = Column(Integer, ForeignKey("topology_versions.id"), nullable=True)
    params_json = Column(JSON, nullable=False)
    summary_json = Column(JSON, nullable=False)
    decisions_snapshot_json = Column(JSON, nullable=False, default=list)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_at = Column(DateTime, default=now_vn_naive)


class MatchRunAssignment(Base):
    __tablename__ = "match_run_assignments"
    __table_args__ = (
        UniqueConstraint("match_run_id", "tracklet_id", name="uq_match_run_tracklet"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    match_run_id = Column(Integer, ForeignKey("match_runs.id"), nullable=False, index=True)
    tracklet_id = Column(String(120), nullable=False, index=True)
    global_id = Column(String(120), nullable=False)
    vehicle_type = Column(String(50), nullable=True)
    plate_text = Column(String(30), nullable=True)
    min_score = Column(Float, nullable=True)
    method = Column(String(50), nullable=True)


class KaggleTrigger(Base):
    __tablename__ = "kaggle_trigger_state"

    id = Column(Integer, primary_key=True)
    triggered_at = Column(DateTime, nullable=True)
    state = Column(String(30), nullable=False, default="idle")
    last_error = Column(Text, nullable=True)


class User(Base):
    __tablename__ = "Users"
    id = Column(Integer, primary_key=True, autoincrement=True)
    username = Column(String(64), unique=True, index=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    full_name = Column(String(120), nullable=True)
    role = Column(String(20), default="user", nullable=False)  # admin | user
    is_active = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime, default=now_vn_naive)


class AuditLog(Base):
    __tablename__ = "AuditLogs"
    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(Integer, ForeignKey("Users.id"), nullable=True, index=True)
    username = Column(String(64), nullable=True)
    action = Column(String(64), nullable=False, index=True)
    target_type = Column(String(40), nullable=True)
    target_id = Column(String(120), nullable=True)
    detail = Column(JSON, nullable=True)
    ip_address = Column(String(64), nullable=True)
    created_at = Column(DateTime, default=now_vn_naive, index=True)
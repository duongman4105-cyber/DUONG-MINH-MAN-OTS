import math
from typing import List, Literal, Optional
from pydantic import BaseModel, Field, field_validator, model_validator


class CameraCreate(BaseModel):
    cam_id: str = Field(..., min_length=1, max_length=64)
    cam_name: str = Field(..., min_length=1, max_length=120)
    location: Optional[str] = "Chưa cập nhật"
    rtsp_url: Optional[str] = None
    status: str = "active"


class CameraConfigCreate(BaseModel):
    view: Literal["front", "rear", "unknown"] = "unknown"
    frame_width: int = Field(..., ge=1, le=32768)
    frame_height: int = Field(..., ge=1, le=32768)
    roi: Optional[List[tuple[float, float]]] = None

    @field_validator("roi")
    @classmethod
    def validate_roi(cls, value):
        if value is not None and len(value) < 3:
            raise ValueError("ROI cần ít nhất 3 đỉnh hoặc để null để dùng toàn khung hình.")
        if value is not None and not all(math.isfinite(coord) for point in value for coord in point):
            raise ValueError("ROI không được chứa NaN hoặc Infinity.")
        return value

    @model_validator(mode="after")
    def validate_roi_frame_bounds(self):
        if self.roi is not None and any(
            x < 0 or y < 0 or x > self.frame_width or y > self.frame_height
            for x, y in self.roi
        ):
            raise ValueError("Tọa độ ROI phải nằm trong kích thước khung hình.")
        return self


class TopologyRoute(BaseModel):
    source: str = Field(..., alias="from", min_length=1, max_length=64)
    target: str = Field(..., alias="to", min_length=1, max_length=64)
    min_s: float
    max_s: float

    @model_validator(mode="after")
    def validate_bounds(self):
        if not math.isfinite(self.min_s) or not math.isfinite(self.max_s):
            raise ValueError("Thời gian tuyến đường phải hữu hạn.")
        if self.min_s > self.max_s:
            raise ValueError("min_s không được lớn hơn max_s.")
        return self

    model_config = {"populate_by_name": True}


class TopologyCreate(BaseModel):
    routes: List[TopologyRoute] = Field(default_factory=list)
    overlap: List[tuple[str, str]] = Field(default_factory=list)


class MatchDecisionRequest(BaseModel):
    tracklet_a: str = Field(..., min_length=1, max_length=120)
    tracklet_b: str = Field(..., min_length=1, max_length=120)
    decision: Literal["same", "different"]


class MatchRunRequest(BaseModel):
    mode: Literal["single", "hybrid"] = "hybrid"
    reid_model: Optional[str] = Field(default=None, min_length=1, max_length=120)
    plate_enabled: bool = False
    max_gap_s: Optional[int] = Field(default=None, ge=1, le=600)
    mutual_enabled: Optional[bool] = None
    type_mode: Optional[Literal["off", "coarse", "strict"]] = None
    same_view_thr_auto: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    same_view_thr_candidate: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    cross_view_thr_auto: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    cross_view_thr_candidate: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    # engine 0.3.5: None = tự động (bật Re-ID người + luật "max" nếu đợt có vector người, không thì như 0.3.3)
    person_enabled: Optional[bool] = None
    person_weight: Optional[float] = Field(default=None, ge=0.5, le=5.0)
    group_rule: Optional[Literal["mean", "max"]] = None

    @model_validator(mode="after")
    def validate_view_thresholds(self):
        for view_name in ("same_view", "cross_view"):
            auto = getattr(self, f"{view_name}_thr_auto")
            candidate = getattr(self, f"{view_name}_thr_candidate")
            if auto is not None and candidate is not None and candidate >= auto:
                raise ValueError(
                    f"{view_name}_thr_candidate phải nhỏ hơn {view_name}_thr_auto."
                )
        return self


class BatchCreate(BaseModel):
    batch_id: Optional[str] = None
    name: Optional[str] = None
    total_jobs: int = Field(default=3, ge=1, le=20)
    site_id: Optional[str] = Field(default=None, max_length=64)
    topology_version_id: Optional[int] = Field(default=None, ge=1)
    # Declared after MatchRunRequest so the same threshold checks apply.
    match_options: Optional[MatchRunRequest] = None


class JobNextRequest(BaseModel):
    worker_id: str = Field(..., min_length=1, max_length=100, description="Bắt buộc để định danh máy AI")


class JobFailRequest(BaseModel):
    worker_id: str = Field(..., min_length=1, max_length=100)
    error_message: str = Field(..., min_length=1, max_length=500)
    error_log: Optional[str] = None
    retryable: bool = False


class WorkerHeartbeatRequest(BaseModel):
    worker_id: str = Field(..., min_length=1, max_length=100)
    current_job_id: Optional[str] = None
    progress: Optional[int] = Field(default=None, ge=0, le=100)


class CandidateDecisionRequest(BaseModel):
    decision: Literal["same", "different"]


class EventData(BaseModel):
    cam_id: str
    vehicle_id: str
    plate_text: Optional[str] = None
    color: Optional[str] = None
    vehicle_type: Optional[str] = None
    global_id: Optional[str] = None
    image_path: Optional[str] = None
    confidence_score: Optional[float] = None


class FeatureData(BaseModel):
    cam_id: str
    vehicle_id: str
    plate_text: Optional[str] = None
    embedding_data: List[float] = Field(..., description="Vector Re-ID có số chiều linh hoạt")

    @field_validator("embedding_data")
    @classmethod
    def validate_embedding(cls, v: List[float]) -> List[float]:
        if not all(math.isfinite(x) for x in v):
            raise ValueError("Vector chứa giá trị NaN hoặc Infinity không hợp lệ.")
        if not v:
            return v
        norm = math.sqrt(sum(x * x for x in v))
        if abs(norm - 1.0) > 1e-2:
            raise ValueError(f"Vector chưa được chuẩn hóa L2 (norm = {norm:.4f}, yêu cầu ≈ 1.0).")
        return v


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class ChangePasswordRequest(BaseModel):
    old_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)


class OverviewStats(BaseModel):
    total_cameras: int
    total_batches: int
    total_jobs: int
    pending_jobs: int
    processing_jobs: int
    done_jobs: int
    failed_jobs: int
    total_events: int
    pending_candidates: int
    pending_candidate_batches: int = 0


class BatchDeleteResponse(BaseModel):
    status: str
    batch_id: str
    deleted_jobs: int
    deleted_events: int
    deleted_candidates: int
    deleted_feature_vectors: int
    deleted_files: int


class UserCreate(BaseModel):
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=6, max_length=128)
    full_name: Optional[str] = Field(default=None, max_length=120)
    role: Literal["admin", "user"] = "user"


class UserUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, max_length=120)
    role: Optional[Literal["admin", "user"]] = None
    is_active: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=6, max_length=128)
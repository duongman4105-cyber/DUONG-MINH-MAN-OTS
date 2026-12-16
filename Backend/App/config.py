import os
from pathlib import Path
from dotenv import load_dotenv

APP_DIR = Path(__file__).resolve().parent
BACKEND_DIR = APP_DIR.parent

# Tự động nạp file .env ở thư mục Backend/ hoặc Backend/App/
load_dotenv(BACKEND_DIR / ".env")
load_dotenv(APP_DIR / ".env")

STATIC_DIR = APP_DIR / "static"
CROPS_DIR = STATIC_DIR / "crops"
UPLOADS_DIR = STATIC_DIR / "uploads"
RAW_JSON_DIR = STATIC_DIR / "raw"

CROPS_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
RAW_JSON_DIR.mkdir(parents=True, exist_ok=True)

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "mysql+pymysql://root:password@127.0.0.1:3306/mtmct_db",
)

def _required_env(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise RuntimeError(f"{name} must be set in the environment")
    return value


WORKER_API_KEY = _required_env("WORKER_API_KEY")
JWT_SECRET_KEY = _required_env("JWT_SECRET_KEY")
JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
JWT_EXPIRE_MINUTES = int(os.getenv("JWT_EXPIRE_MINUTES", "480"))
DEFAULT_ADMIN_USERNAME = os.getenv("DEFAULT_ADMIN_USERNAME", "admin")
DEFAULT_ADMIN_PASSWORD = _required_env("DEFAULT_ADMIN_PASSWORD")

_raw_origins = os.getenv("CORS_ORIGINS", "*").strip()
CORS_ORIGINS = ["*"] if _raw_origins == "*" else [o.strip() for o in _raw_origins.split(",") if o.strip()]

MATCH_PLATE_ENABLED = os.getenv("MATCH_PLATE_ENABLED", "false").strip().lower() == "true"

MAX_CAMERAS = int(os.getenv("MAX_CAMERAS", "10"))
MAX_PENDING_JOBS = int(os.getenv("MAX_PENDING_JOBS", "10"))
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "2560"))

HEARTBEAT_OFFLINE_SEC = int(os.getenv("HEARTBEAT_OFFLINE_SEC", "90"))
JOB_TIMEOUT_SEC = int(os.getenv("JOB_TIMEOUT_SEC", "2700"))
JOB_MAX_RETRIES = int(os.getenv("JOB_MAX_RETRIES", "3"))

MATCH_THR_AUTO = float(os.getenv("MATCH_THR_AUTO", "0.50"))
MATCH_THR_CANDIDATE = float(os.getenv("MATCH_THR_CANDIDATE", "0.40"))
MATCH_MAX_GAP_S = int(os.getenv("MATCH_MAX_GAP_S", "30"))
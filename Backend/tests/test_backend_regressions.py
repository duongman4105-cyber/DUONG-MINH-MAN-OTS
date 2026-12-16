import io
import jwt
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException, Request
from starlette.datastructures import UploadFile
import numpy as np

APP_DIR = Path(__file__).resolve().parents[1] / "App"
sys.path.insert(0, str(APP_DIR))
os.environ.update(
    {
        "DATABASE_URL": "sqlite://",
        "WORKER_API_KEY": "test-worker-key",
        "JWT_SECRET_KEY": "test-jwt-secret-key-with-at-least-thirty-two-bytes",
        "JWT_ALGORITHM": "HS256",
        "DEFAULT_ADMIN_PASSWORD": "test-admin-password",
    }
)

import main
import models
import schemas
from auth import create_video_stream_token, get_current_user_for_video_stream
from database import SessionLocal, engine
from services.matching import Matcher
from services.tracking_logic import (
    HYBRID_033,
    MUTUAL_033,
    build_matching_config,
    now_vn_naive,
)


class BackendRegressionTests(unittest.TestCase):
    def test_match_run_request_defaults_to_hybrid_without_plate(self):
        request = schemas.MatchRunRequest()
        self.assertEqual(request.mode, "hybrid")
        self.assertIs(request.plate_enabled, False)

    def test_build_matching_config_uses_engine_033_defaults(self):
        config = build_matching_config(
            None,
            {"CAM1": "front", "CAM2": "rear"},
            [],
            [],
            ["fastreid_sbs_r50ibn_veri"],
        )

        self.assertEqual(config["mode"], "hybrid")
        self.assertEqual(config["hybrid"], HYBRID_033)
        self.assertEqual(config["mutual"], MUTUAL_033)
        self.assertEqual(config["plate"], {"enabled": False})
        self.assertEqual(config["color"], {"enabled": False})

    def test_matcher_runs_with_configured_fastreid_vector_only(self):
        model = "fastreid_sbs_r50ibn_veri"
        config = build_matching_config(
            None,
            {"CAM1": "front", "CAM2": "rear"},
            [],
            [],
            [model],
        )
        tracklets = [
            {
                "tracklet_id": "tracklet-a",
                "camera_id": "CAM1",
                "vehicle_type": "car",
                "color": None,
                "color_conf": None,
                "plate_text": None,
                "plate_conf": None,
                "entry_edge": None,
                "exit_edge": None,
                "crop_file": None,
                "is_moving": True,
                "video_id": "video-a",
                "src": None,
                "t_start": "2026-01-01T10:00:00+07:00",
                "t_end": "2026-01-01T10:00:01+07:00",
                "t0": 0.0,
                "t1": 1.0,
                "vec": np.array([1.0, 0.0], dtype=np.float32),
                "reid_model": model,
                "n_crops": 1,
            },
            {
                "tracklet_id": "tracklet-b",
                "camera_id": "CAM2",
                "vehicle_type": "car",
                "color": None,
                "color_conf": None,
                "plate_text": None,
                "plate_conf": None,
                "entry_edge": None,
                "exit_edge": None,
                "crop_file": None,
                "is_moving": True,
                "video_id": "video-b",
                "src": None,
                "t_start": "2026-01-01T10:00:02+07:00",
                "t_end": "2026-01-01T10:00:03+07:00",
                "t0": 2.0,
                "t1": 3.0,
                "vec": np.array([1.0, 0.0], dtype=np.float32),
                "reid_model": model,
                "n_crops": 1,
            },
        ]

        result = Matcher(config).run(tracklets)

        self.assertIn("cap_chon_nhau", result["summary"])

    def setUp(self):
        models.Base.metadata.drop_all(bind=engine)
        models.Base.metadata.create_all(bind=engine)
        self.db = SessionLocal()
        self.user = models.User(
            username="tester",
            password_hash="unused",
            role="user",
            is_active=True,
        )
        self.camera = models.Camera(cam_id="camera-1", cam_name="Camera 1")
        self.batch = models.Batch(batch_id="batch-1", total_jobs=2)
        self.db.add_all([self.user, self.camera, self.batch])
        self.db.commit()
        self.db.refresh(self.user)
        self.request = Request(
            {"type": "http", "headers": [], "client": ("127.0.0.1", 1234)}
        )

    def tearDown(self):
        self.db.close()

    def upload(self, batch_id, camera_id="camera-1"):
        return main.upload_video_job(
            request=self.request,
            video_file=UploadFile(file=io.BytesIO(b"video"), filename="clip.mp4"),
            camera_id=camera_id,
            start_time="2026-01-01T10:00:00+07:00",
            start_time_source="estimated",
            batch_id=batch_id,
            video_id=None,
            current_user=self.user,
            db=self.db,
        )

    def assert_upload_error(self, expected_status, batch_id, camera_id="camera-1"):
        with self.assertRaises(HTTPException) as raised:
            self.upload(batch_id, camera_id)
        self.assertEqual(raised.exception.status_code, expected_status)

    def test_upload_requires_existing_batch_and_rejects_closed_batches(self):
        self.assert_upload_error(400, None)
        self.assert_upload_error(404, "missing")

        self.batch.is_sealed = True
        self.db.commit()
        self.assert_upload_error(409, "batch-1")

        self.batch.is_sealed = False
        self.batch.match_status = "matched"
        self.db.commit()
        self.assert_upload_error(409, "batch-1")

    def test_upload_rejects_batch_capacity_and_duplicate_camera(self):
        self.batch.total_jobs = 1
        self.db.add(
            models.Job(
                job_id="job-capacity",
                batch_id=self.batch.batch_id,
                video_id="video-capacity",
                camera_id=self.camera.cam_id,
                start_time="2026-01-01T10:00:00+07:00",
            )
        )
        self.db.commit()
        self.assert_upload_error(409, "batch-1")

        self.batch.total_jobs = 2
        self.db.commit()
        self.assert_upload_error(409, "batch-1")

    def test_video_upload_audit_records_authenticated_user(self):
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                main, "_probe_video_dimensions", return_value=None
            ):
                result = self.upload("batch-1")

        audit = (
            self.db.query(models.AuditLog)
            .filter_by(action="UPLOAD_VIDEO", target_id=result["job_id"])
            .one()
        )
        self.assertEqual(audit.user_id, self.user.id)

    def add_processing_job(self, retry_count=0, last_heartbeat_at=None):
        job = models.Job(
            job_id="job-processing",
            batch_id=self.batch.batch_id,
            video_id="video-processing",
            camera_id=self.camera.cam_id,
            start_time="2026-01-01T10:00:00+07:00",
            status="processing",
            worker_id="worker-1",
            retry_count=retry_count,
            started_at=last_heartbeat_at or now_vn_naive(),
            last_heartbeat_at=last_heartbeat_at or now_vn_naive(),
        )
        self.db.add(job)
        self.db.commit()
        return job

    def fail_job(self, retryable):
        return main.fail_job(
            "job-processing",
            schemas.JobFailRequest(
                worker_id="worker-1",
                error_message="processing failed",
                retryable=retryable,
            ),
            self.db,
        )

    def test_retryable_failure_requeues_until_retry_limit(self):
        self.add_processing_job()
        with patch.object(main, "JOB_MAX_RETRIES", 2):
            first = self.fail_job(retryable=True)
            self.assertEqual((first["status"], first["retry_count"]), ("pending", 1))

            job = self.db.query(models.Job).filter_by(job_id="job-processing").one()
            job.status = "processing"
            job.worker_id = "worker-1"
            self.db.commit()
            second = self.fail_job(retryable=True)
            self.assertEqual((second["status"], second["retry_count"]), ("pending", 2))

            job.status = "processing"
            job.worker_id = "worker-1"
            self.db.commit()
            final = self.fail_job(retryable=True)
            self.assertEqual((final["status"], final["retry_count"]), ("failed", 2))

    def test_non_retryable_failure_is_permanent(self):
        self.add_processing_job()
        result = self.fail_job(retryable=False)
        self.assertEqual((result["status"], result["retry_count"]), ("failed", 0))

    def test_stale_job_recovery_requeues_then_fails_at_retry_limit(self):
        stale = now_vn_naive() - timedelta(hours=1)
        self.add_processing_job(last_heartbeat_at=stale)
        with patch.object(main, "JOB_TIMEOUT_SEC", 1800), patch.object(
            main, "JOB_MAX_RETRIES", 1
        ):
            self.assertEqual(main.reclaim_stale_jobs(self.db), 1)
            job = self.db.query(models.Job).filter_by(job_id="job-processing").one()
            self.assertEqual((job.status, job.retry_count), ("pending", 1))

            job.status = "processing"
            job.worker_id = "worker-1"
            job.last_heartbeat_at = stale
            self.db.commit()
            self.assertEqual(main.reclaim_stale_jobs(self.db), 1)
            self.assertEqual(job.status, "failed")

    def test_stream_token_is_short_lived_and_bound_to_video(self):
        token = create_video_stream_token(self.user, "video-1")
        authenticated = get_current_user_for_video_stream(
            "video-1", token=token, credentials=None, db=self.db
        )
        self.assertEqual(authenticated.id, self.user.id)

        with self.assertRaises(HTTPException) as raised:
            get_current_user_for_video_stream(
                "video-2", token=token, credentials=None, db=self.db
            )
        self.assertEqual(raised.exception.status_code, 401)

        expired_token = jwt.encode(
            {
                "sub": str(self.user.id),
                "scope": "video_stream",
                "video_id": "video-1",
                "exp": datetime.now(timezone.utc) - timedelta(seconds=1),
            },
            os.environ["JWT_SECRET_KEY"],
            algorithm="HS256",
        )
        with self.assertRaises(HTTPException) as raised:
            get_current_user_for_video_stream(
                "video-1", token=expired_token, credentials=None, db=self.db
            )
        self.assertEqual(raised.exception.status_code, 401)

    def test_stream_url_endpoint_issues_token_for_existing_video(self):
        with tempfile.TemporaryDirectory() as upload_dir:
            path = Path(upload_dir) / "video.mp4"
            path.write_bytes(b"video")
            self.db.add(
                models.Job(
                    job_id="job-stream-url",
                    batch_id=self.batch.batch_id,
                    video_id="video-stream-url",
                    camera_id=self.camera.cam_id,
                    start_time="2026-01-01T10:00:00+07:00",
                    video_path=str(path),
                )
            )
            self.db.commit()

            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)):
                response = main.create_video_stream_url(
                    "video-stream-url", current_user=self.user, db=self.db
                )

        self.assertEqual(response["expires_in"], 300)
        token = response["stream_url"].split("token=", 1)[1]
        authenticated = get_current_user_for_video_stream(
            "video-stream-url", token=token, credentials=None, db=self.db
        )
        self.assertEqual(authenticated.id, self.user.id)

    def test_pair_decision_audit_records_authenticated_user(self):
        camera_2 = models.Camera(cam_id="camera-2", cam_name="Camera 2")
        tracklet_a = models.Vehicle(vehicle_id="tracklet-a")
        tracklet_b = models.Vehicle(vehicle_id="tracklet-b")
        self.db.add_all([camera_2, tracklet_a, tracklet_b])
        self.db.flush()
        self.db.add_all(
            [
                models.Event(
                    batch_id=self.batch.batch_id,
                    cam_id=self.camera.cam_id,
                    vehicle_id=tracklet_a.vehicle_id,
                ),
                models.Event(
                    batch_id=self.batch.batch_id,
                    cam_id=camera_2.cam_id,
                    vehicle_id=tracklet_b.vehicle_id,
                ),
            ]
        )
        self.db.commit()

        result = main.put_match_decision(
            self.batch.batch_id,
            schemas.MatchDecisionRequest(
                tracklet_a=tracklet_a.vehicle_id,
                tracklet_b=tracklet_b.vehicle_id,
                decision="same",
            ),
            request=self.request,
            current_user=self.user,
            db=self.db,
        )
        audit = (
            self.db.query(models.AuditLog)
            .filter_by(action="SAVE_MATCH_DECISION")
            .one()
        )
        self.assertEqual(result["decision"], "same")
        self.assertEqual(audit.user_id, self.user.id)

    def test_expired_video_returns_storage_expiry_404_before_ffmpeg(self):
        self.db.add(
            models.Job(
                job_id="job-expired",
                batch_id=self.batch.batch_id,
                video_id="video-expired",
                camera_id=self.camera.cam_id,
                start_time="2026-01-01T10:00:00+07:00",
                video_path=str(main.UPLOADS_DIR / "expired-video.mp4"),
            )
        )
        self.db.commit()

        with patch.object(main.shutil, "which") as find_binary:
            with self.assertRaises(HTTPException) as raised:
                main.get_video_first_frame(
                    "video-expired", current_user=self.user, db=self.db
                )
        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(raised.exception.detail, "Video gốc đã quá hạn lưu trữ 7 ngày")
        find_binary.assert_not_called()

    def test_expired_video_stream_returns_storage_expiry_404(self):
        self.db.add(
            models.Job(
                job_id="job-expired-stream",
                batch_id=self.batch.batch_id,
                video_id="video-expired-stream",
                camera_id=self.camera.cam_id,
                start_time="2026-01-01T10:00:00+07:00",
                video_path=str(main.UPLOADS_DIR / "expired-stream.mp4"),
            )
        )
        self.db.commit()

        with self.assertRaises(HTTPException) as raised:
            main.stream_video(
                "video-expired-stream",
                request=self.request,
                current_user=self.user,
                db=self.db,
            )
        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(raised.exception.detail, "Video gốc đã quá hạn lưu trữ 7 ngày")


if __name__ == "__main__":
    unittest.main()

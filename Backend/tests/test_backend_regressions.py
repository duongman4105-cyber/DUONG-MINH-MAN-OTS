import asyncio
import hashlib
import io
import json
import jwt
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException, Request
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.datastructures import UploadFile
from starlette.requests import ClientDisconnect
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
import database
from auth import create_access_token, create_video_stream_token, get_current_user_for_video_stream
from database import SessionLocal, engine, get_db
from services.matching import Matcher
from services.tracking_logic import (
    HYBRID_033,
    MUTUAL_033,
    build_matching_config,
    now_vn_naive,
)


class BackendRegressionTests(unittest.TestCase):
    def test_migrate_v220_columns_matches_table_names_case_insensitively(self):
        test_engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(test_engine.dispose)
        with test_engine.begin() as connection:
            connection.execute(
                text("CREATE TABLE batches (batch_id VARCHAR(64) PRIMARY KEY)")
            )
            connection.execute(text("CREATE TABLE Jobs (job_id VARCHAR(64) PRIMARY KEY)"))

        with patch("database.engine", test_engine):
            database.migrate_v220_columns()

        columns = {
            column["name"] for column in inspect(test_engine).get_columns("batches")
        }
        self.assertIn("site_id", columns)
        self.assertIn("topology_version_id", columns)
        job_columns = {
            column["name"] for column in inspect(test_engine).get_columns("Jobs")
        }
        self.assertTrue(
            {"original_filename", "file_size_bytes", "file_sha256"}.issubset(job_columns)
        )
        indexes = inspect(test_engine).get_indexes("Jobs")
        self.assertTrue(
            any("file_sha256" in index.get("column_names", []) for index in indexes)
        )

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
        hybrid = dict(config["hybrid"])
        person = hybrid.pop("person")
        self.assertEqual(hybrid, HYBRID_033)
        # đợt chỉ có FastReID → giữ đúng hành vi 0.3.3
        self.assertIs(person["enabled"], False)
        self.assertEqual(config["group_rule"], "mean")
        self.assertEqual(config["mutual"], MUTUAL_033)
        self.assertEqual(config["plate"], {"enabled": False})
        self.assertEqual(config["color"], {"enabled": False})

    def test_build_matching_config_turns_on_person_reid_for_engine_035_batches(self):
        models_035 = ["fastreid_sbs_r50ibn_veri", "clipreid_person_vitb16"]
        config = build_matching_config(None, {"CAM1": "front"}, [], [], models_035)
        self.assertEqual(config["hybrid"]["person"],
                         {"enabled": True, "model": "clipreid_person_vitb16", "weight": 2.0})
        self.assertEqual(config["group_rule"], "max")
        config = build_matching_config(
            {"person_enabled": False, "group_rule": "mean", "person_weight": 3}, {}, [], [], models_035)
        self.assertIs(config["hybrid"]["person"]["enabled"], False)
        self.assertEqual(config["hybrid"]["person"]["weight"], 3.0)
        self.assertEqual(config["group_rule"], "mean")

    def test_match_run_advanced_options_override_copied_engine_config(self):
        config = build_matching_config(
            {
                "max_gap_s": 45,
                "mutual_enabled": False,
                "type_mode": "strict",
                "same_view_thr_auto": 0.72,
                "same_view_thr_candidate": 0.52,
                "cross_view_thr_auto": 0.81,
                "cross_view_thr_candidate": 0.61,
            },
            {},
            [],
            [],
            [],
        )

        self.assertEqual(config["max_gap_s"], 45)
        self.assertEqual(config["mutual"]["enabled"], False)
        self.assertEqual(config["type"], "strict")
        self.assertEqual(config["hybrid"]["same_view"]["thr_auto"], 0.72)
        self.assertEqual(config["hybrid"]["same_view"]["thr_candidate"], 0.52)
        self.assertEqual(config["hybrid"]["cross_view"]["thr_auto"], 0.81)
        self.assertEqual(config["hybrid"]["cross_view"]["thr_candidate"], 0.61)
        self.assertEqual(HYBRID_033["same_view"]["thr_auto"], 0.50)
        self.assertEqual(MUTUAL_033["enabled"], True)

        unchanged = build_matching_config(
            {
                "max_gap_s": None,
                "mutual_enabled": None,
                "type_mode": None,
                "same_view_thr_auto": None,
            },
            {},
            [],
            [],
            [],
        )
        self.assertIsNotNone(unchanged["max_gap_s"])
        self.assertTrue(unchanged["mutual"]["enabled"])
        self.assertNotIn("type", unchanged)
        self.assertEqual(unchanged["hybrid"]["same_view"]["thr_auto"], 0.50)

    def test_match_run_rejects_candidate_threshold_not_below_auto(self):
        with self.assertRaises(ValueError):
            schemas.MatchRunRequest(
                same_view_thr_auto=0.5,
                same_view_thr_candidate=0.5,
            )
        with self.assertRaises(ValueError):
            schemas.MatchRunRequest(
                cross_view_thr_auto=0.4,
                cross_view_thr_candidate=0.6,
            )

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

    def test_event_search_filters_method_sorts_desc_and_skips_audit_for_pages(self):
        vehicles = [
            models.Vehicle(vehicle_id="search-old"),
            models.Vehicle(vehicle_id="search-new"),
            models.Vehicle(vehicle_id="search-other"),
        ]
        self.db.add_all(vehicles)
        self.db.flush()
        self.db.add_all(
            [
                models.Event(
                    batch_id=self.batch.batch_id,
                    cam_id=self.camera.cam_id,
                    vehicle_id="search-old",
                    timestamp=datetime(2026, 1, 1, 10, 0),
                    match_method="fastreid",
                ),
                models.Event(
                    batch_id=self.batch.batch_id,
                    cam_id=self.camera.cam_id,
                    vehicle_id="search-new",
                    timestamp=datetime(2026, 1, 1, 11, 0),
                    match_method="fastreid",
                ),
                models.Event(
                    batch_id=self.batch.batch_id,
                    cam_id=self.camera.cam_id,
                    vehicle_id="search-other",
                    timestamp=datetime(2026, 1, 1, 12, 0),
                    match_method="plate",
                ),
            ]
        )
        self.db.commit()

        args = {
            "request": self.request,
            "plate_text": None,
            "cam_id": None,
            "global_id": None,
            "batch_id": None,
            "vehicle_type": None,
            "color": None,
            "match_method": " fastreid ",
            "sort": "desc",
            "start_time": None,
            "end_time": None,
            "limit": 50,
            "current_user": self.user,
            "db": self.db,
        }
        first_page = main.search_events(offset=0, **args)
        self.assertEqual(first_page["total"], 2)
        self.assertEqual(
            [row["vehicle_id"] for row in first_page["data"]],
            ["search-new", "search-old"],
        )

        with patch.object(main, "log_audit") as audit:
            later_page = main.search_events(offset=1, **args)
        self.assertEqual(later_page["total"], 2)
        audit.assert_not_called()

    def test_list_match_decisions_returns_latest_first(self):
        self.db.add_all(
            [
                models.MatchDecision(
                    batch_id=self.batch.batch_id,
                    tracklet_a="a",
                    tracklet_b="b",
                    decision="same",
                    decided_by="tester",
                    updated_at=datetime(2026, 1, 1, 10, 0),
                ),
                models.MatchDecision(
                    batch_id=self.batch.batch_id,
                    tracklet_a="c",
                    tracklet_b="d",
                    decision="different",
                    decided_by="reviewer",
                    updated_at=datetime(2026, 1, 1, 11, 0),
                ),
            ]
        )
        self.db.commit()

        result = main.list_match_decisions(
            self.batch.batch_id,
            current_user=self.user,
            db=self.db,
        )

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["data"][0]["tracklet_a"], "c")
        self.assertEqual(result["data"][0]["decided_by"], "reviewer")
        self.assertIn("updated_at", result["data"][0])

    def test_delete_user_preserves_audit_username_and_records_deletion(self):
        target = models.User(
            username="discarded-user",
            password_hash="unused",
            role="user",
            is_active=True,
        )
        self.db.add(target)
        self.db.flush()
        historical_log = models.AuditLog(
            user_id=target.id,
            username=target.username,
            action="LOGIN_SUCCESS",
        )
        self.db.add(historical_log)
        self.db.commit()
        target_id = target.id

        result = main.delete_user(
            target_id,
            request=self.request,
            current_user=self.admin,
            db=self.db,
        )

        self.assertEqual(result, {"status": "success", "deleted_user_id": target_id})
        self.assertIsNone(self.db.query(models.User).filter_by(id=target_id).first())
        self.db.refresh(historical_log)
        self.assertIsNone(historical_log.user_id)
        self.assertEqual(historical_log.username, "discarded-user")
        deletion_log = self.db.query(models.AuditLog).filter_by(action="DELETE_USER").one()
        self.assertEqual(
            deletion_log.detail,
            {"deleted_username": "discarded-user", "role": "user"},
        )

    def test_delete_user_rejects_self_and_last_active_admin(self):
        with self.assertRaises(HTTPException) as self_delete:
            main.delete_user(
                self.admin.id,
                request=self.request,
                current_user=self.admin,
                db=self.db,
            )
        self.assertEqual(self_delete.exception.status_code, 400)

        self.admin.is_active = False
        self.db.commit()
        target = models.User(
            username="last-admin",
            password_hash="unused",
            role="admin",
            is_active=True,
        )
        self.db.add(target)
        self.db.commit()
        with self.assertRaises(HTTPException) as last_admin:
            main.delete_user(
                target.id,
                request=self.request,
                current_user=self.admin,
                db=self.db,
            )
        self.assertEqual(last_admin.exception.status_code, 400)
        self.assertEqual(
            last_admin.exception.detail,
            "Không thể xóa quản trị viên hoạt động cuối cùng",
        )

    def test_delete_empty_camera_removes_config_and_feature_vectors(self):
        camera = models.Camera(cam_id="empty-camera", cam_name="Empty")
        vehicle = models.Vehicle(vehicle_id="empty-camera-vehicle")
        self.db.add_all([camera, vehicle])
        self.db.flush()
        self.db.add_all(
            [
                models.CameraConfigVersion(
                    camera_id=camera.cam_id,
                    version=1,
                    frame_width=1920,
                    frame_height=1080,
                ),
                models.FeatureVector(
                    cam_id=camera.cam_id,
                    vehicle_id=vehicle.vehicle_id,
                    embedding_data=[1.0, 0.0],
                ),
            ]
        )
        self.db.commit()

        result = main.delete_camera(
            camera.cam_id,
            request=self.request,
            current_user=self.admin,
            db=self.db,
        )

        self.assertEqual(
            result,
            {"status": "success", "deleted_cam_id": "empty-camera"},
        )
        self.assertIsNone(
            self.db.query(models.Camera).filter_by(cam_id="empty-camera").first()
        )
        self.assertEqual(
            self.db.query(models.CameraConfigVersion)
            .filter_by(camera_id="empty-camera")
            .count(),
            0,
        )
        self.assertEqual(
            self.db.query(models.FeatureVector).filter_by(cam_id="empty-camera").count(),
            0,
        )
        self.assertEqual(
            self.db.query(models.AuditLog)
            .filter_by(action="DELETE_CAMERA", target_id="empty-camera")
            .count(),
            1,
        )

    def test_delete_camera_rejects_camera_referenced_by_job_or_event(self):
        self.db.add(
            models.Job(
                job_id="camera-delete-job",
                batch_id=self.batch.batch_id,
                video_id="camera-delete-video",
                camera_id=self.camera.cam_id,
                start_time="2026-01-01T10:00:00+07:00",
            )
        )
        self.db.commit()
        with self.assertRaises(HTTPException) as job_conflict:
            main.delete_camera(
                self.camera.cam_id,
                request=self.request,
                current_user=self.admin,
                db=self.db,
            )
        self.assertEqual(job_conflict.exception.status_code, 409)

        config_camera = models.Camera(cam_id="config-camera", cam_name="Config")
        self.db.add(config_camera)
        self.db.flush()
        config_version = models.CameraConfigVersion(
            camera_id=config_camera.cam_id,
            version=1,
            frame_width=1920,
            frame_height=1080,
        )
        self.db.add(config_version)
        self.db.flush()
        self.db.add(
            models.Job(
                job_id="camera-config-reference-job",
                batch_id=self.batch.batch_id,
                video_id="camera-config-reference-video",
                camera_id=self.camera.cam_id,
                camera_config_version_id=config_version.id,
                start_time="2026-01-01T10:00:00+07:00",
            )
        )
        self.db.commit()
        with self.assertRaises(HTTPException) as config_job_conflict:
            main.delete_camera(
                config_camera.cam_id,
                request=self.request,
                current_user=self.admin,
                db=self.db,
            )
        self.assertEqual(config_job_conflict.exception.status_code, 409)

        event_camera = models.Camera(cam_id="event-camera", cam_name="Event")
        event_vehicle = models.Vehicle(vehicle_id="event-camera-vehicle")
        self.db.add_all([event_camera, event_vehicle])
        self.db.flush()
        self.db.add(
            models.Event(
                cam_id=event_camera.cam_id,
                vehicle_id=event_vehicle.vehicle_id,
            )
        )
        self.db.commit()
        with self.assertRaises(HTTPException) as event_conflict:
            main.delete_camera(
                event_camera.cam_id,
                request=self.request,
                current_user=self.admin,
                db=self.db,
            )
        self.assertEqual(event_conflict.exception.status_code, 409)
        self.assertIn("xóa các Batch liên quan", event_conflict.exception.detail)

    def test_upload_client_disconnect_cleans_partial_file_and_skips_job(self):
        class DisconnectingStream(io.BytesIO):
            def __init__(self):
                super().__init__(b"partial-video")
                self.read_count = 0

            def read(self, size=-1):
                self.read_count += 1
                if self.read_count == 1:
                    return super().read(size)
                raise ClientDisconnect()

        stream = DisconnectingStream()
        upload = UploadFile(file=stream, filename="clip.mp4")
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)):
                with self.assertRaises(HTTPException) as raised:
                    main.upload_video_job(
                        request=self.request,
                        video_file=upload,
                        camera_id=self.camera.cam_id,
                        start_time="2026-01-01T10:00:00+07:00",
                        start_time_source="estimated",
                        batch_id=self.batch.batch_id,
                        video_id=None,
                        current_user=self.admin,
                        db=self.db,
                    )

            self.assertEqual(raised.exception.status_code, 499)
            self.assertEqual(list(Path(upload_dir).iterdir()), [])
        self.assertTrue(stream.closed)
        self.assertEqual(
            self.db.query(models.Job).filter_by(batch_id=self.batch.batch_id).count(),
            0,
        )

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
        self.admin = models.User(
            username="admin-tester",
            password_hash="unused",
            role="admin",
            is_active=True,
        )
        self.camera = models.Camera(cam_id="camera-1", cam_name="Camera 1")
        self.batch = models.Batch(batch_id="batch-1", total_jobs=2)
        self.db.add_all([self.user, self.admin, self.camera, self.batch])
        self.db.commit()
        self.db.refresh(self.user)
        self.db.refresh(self.admin)
        self.request = Request(
            {"type": "http", "headers": [], "client": ("127.0.0.1", 1234)}
        )

    def tearDown(self):
        self.db.close()

    def upload(
        self,
        batch_id,
        camera_id="camera-1",
        content=b"video",
        filename="clip.mp4",
        allow_duplicate=True,
    ):
        return main.upload_video_job(
            request=self.request,
            video_file=UploadFile(file=io.BytesIO(content), filename=filename),
            camera_id=camera_id,
            start_time="2026-01-01T10:00:00+07:00",
            start_time_source="estimated",
            batch_id=batch_id,
            video_id=None,
            allow_duplicate=allow_duplicate,
            current_user=self.admin,
            db=self.db,
        )

    def test_upload_saves_original_file_metadata_and_exposes_it_in_batch_responses(self):
        content = b"metadata-video-content"
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                main, "_probe_video_dimensions", return_value=None
            ):
                uploaded = self.upload(
                    "batch-1",
                    content=content,
                    filename="camera-original.mp4",
                )

        expected_hash = hashlib.sha256(content).hexdigest()
        self.assertEqual(uploaded["original_filename"], "camera-original.mp4")
        self.assertEqual(uploaded["file_size_bytes"], len(content))
        job = self.db.query(models.Job).filter_by(job_id=uploaded["job_id"]).one()
        self.assertEqual(job.file_sha256, expected_hash)

        batch_status = main.get_batch_status(
            "batch-1", current_user=self.user, db=self.db
        )
        self.assertEqual(batch_status["jobs"][0]["original_filename"], "camera-original.mp4")
        self.assertEqual(batch_status["jobs"][0]["file_size_bytes"], len(content))
        overlays = main.get_batch_video_overlays(
            "batch-1", current_user=self.user, db=self.db
        )
        self.assertEqual(overlays["jobs"][0]["original_filename"], "camera-original.mp4")
        self.assertEqual(overlays["jobs"][0]["file_size_bytes"], len(content))
        job_status = main.get_job_status(
            uploaded["job_id"], current_user=self.user, db=self.db
        )
        self.assertEqual(job_status["original_filename"], "camera-original.mp4")
        self.assertEqual(job_status["file_size_bytes"], len(content))

    def test_upload_rejects_duplicate_content_in_same_batch_and_cleans_file(self):
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                main, "_probe_video_dimensions", return_value=None
            ):
                self.upload("batch-1", filename="original.mp4")
                with self.assertRaises(HTTPException) as raised:
                    self.upload(
                        "batch-1",
                        camera_id="camera-2",
                        filename="renamed.mp4",
                        allow_duplicate=False,
                    )

            self.assertEqual(raised.exception.status_code, 409)
            self.assertIn("đợt hiện tại", raised.exception.detail)
            self.assertEqual(len(list(Path(upload_dir).iterdir())), 1)
            self.assertEqual(
                self.db.query(models.Job).filter_by(batch_id="batch-1").count(), 1
            )

    def test_upload_rejects_duplicate_content_from_other_batch_and_cleans_file(self):
        self.db.add(models.Batch(batch_id="batch-2", name="Batch cũ", total_jobs=2))
        self.db.commit()
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                main, "_probe_video_dimensions", return_value=None
            ):
                self.upload("batch-1", filename="original.mp4")
                with self.assertRaises(HTTPException) as raised:
                    self.upload(
                        "batch-2",
                        camera_id="camera-2",
                        filename="renamed.mp4",
                        allow_duplicate=False,
                    )

            self.assertEqual(raised.exception.status_code, 409)
            self.assertEqual(
                raised.exception.detail["code"], "DUPLICATE_VIDEO_OTHER_BATCH"
            )
            self.assertEqual(len(list(Path(upload_dir).iterdir())), 1)
            self.assertEqual(
                self.db.query(models.Job).filter_by(batch_id="batch-2").count(), 0
            )

    def test_upload_allows_cross_batch_duplicate_when_explicitly_allowed(self):
        self.db.add(models.Batch(batch_id="batch-2", name="Batch cũ", total_jobs=2))
        self.db.commit()
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                main, "_probe_video_dimensions", return_value=None
            ):
                self.upload("batch-1", filename="original.mp4")
                uploaded = self.upload(
                    "batch-2",
                    camera_id="camera-2",
                    filename="renamed.mp4",
                    allow_duplicate=True,
                )

            self.assertEqual(uploaded["status"], "success")
            self.assertEqual(
                uploaded["duplicate_warning"]["code"], "DUPLICATE_VIDEO_OTHER_BATCH"
            )
            self.assertEqual(len(list(Path(upload_dir).iterdir())), 2)

    def test_check_duplicate_videos_matches_filename_and_size_by_batch(self):
        self.db.add(models.Batch(batch_id="batch-2", name="Batch mới", total_jobs=2))
        self.db.commit()
        with tempfile.TemporaryDirectory() as upload_dir:
            with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                main, "_probe_video_dimensions", return_value=None
            ):
                self.upload(
                    "batch-1",
                    filename="duplicate.mp4",
                    content=b"same-size",
                )
                self.upload(
                    "batch-2",
                    camera_id="camera-2",
                    filename="duplicate.mp4",
                    content=b"same-size",
                )

        result = main.check_duplicate_videos(
            {"batch_id": "batch-2", "files": [{
                "filename": "duplicate.mp4",
                "size_bytes": len(b"same-size"),
            }]},
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(len(result["files"][0]["same_batch"]), 1)
        self.assertEqual(len(result["files"][0]["other_batches"]), 1)
        self.assertEqual(result["files"][0]["other_batches"][0]["batch_id"], "batch-1")

    @staticmethod
    def asgi_request(path, method, token, body=b"", content_type="application/json"):
        sent = []
        request_sent = False
        path_only, _, query = path.partition("?")
        headers = [
            (b"host", b"testserver"),
            (b"authorization", f"Bearer {token}".encode()),
        ]
        if content_type:
            headers.append((b"content-type", content_type.encode()))
        if body:
            headers.append((b"content-length", str(len(body)).encode()))

        async def receive():
            nonlocal request_sent
            if request_sent:
                return {"type": "http.disconnect"}
            request_sent = True
            return {"type": "http.request", "body": body, "more_body": False}

        async def send(message):
            sent.append(message)

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": path_only,
            "raw_path": path_only.encode(),
            "query_string": query.encode(),
            "root_path": "",
            "headers": headers,
            "client": ("testclient", 50000),
            "server": ("testserver", 80),
        }
        asyncio.run(main.app(scope, receive, send))
        response_start = next(message for message in sent if message["type"] == "http.response.start")
        response_body = b"".join(
            message.get("body", b"")
            for message in sent
            if message["type"] == "http.response.body"
        )
        return response_start["status"], response_body

    def test_batch_video_overlays_include_boxes_journeys_and_legacy_tracklets(self):
        test_engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        models.Base.metadata.create_all(bind=test_engine)
        TestSession = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
        with tempfile.TemporaryDirectory() as raw_dir:
            raw_dir = Path(raw_dir)
            with TestSession() as seed_db:
                user = models.User(
                    username="overlay-user",
                    password_hash="unused",
                    role="user",
                    is_active=True,
                )
                camera = models.Camera(cam_id="overlay-cam", cam_name="Overlay camera")
                batch = models.Batch(batch_id="overlay-batch", total_jobs=2)
                config = models.CameraConfigVersion(
                    camera_id=camera.cam_id,
                    version=1,
                    view="front",
                    frame_width=1920,
                    frame_height=1080,
                    is_active=True,
                )
                vehicle = models.Vehicle(
                    vehicle_id="overlay-track",
                    plate_text="30A12345",
                    color="white",
                    color_conf=0.92,
                    vehicle_type="car",
                )
                seed_db.add_all([user, camera, batch, config, vehicle])
                seed_db.flush()
                current_json = {
                    "video": {
                        "start_time": "2026-01-01T10:00:00+07:00",
                        "fps": 25,
                        "width": 1920,
                        "height": 1080,
                        "n_frames": 100,
                        "duration_s": 4,
                    },
                    "tracklets": [
                        {
                            "tracklet_id": "overlay-track",
                            "local_track_id": 44,
                            "t_start": "2026-01-01T10:00:00+07:00",
                            "t_end": "2026-01-01T10:00:04+07:00",
                            "duration_s": 4,
                            "n_frames": 100,
                            "entry_edge": "top",
                            "exit_edge": "bottom",
                            "best_frame": 10,
                            "best_box": [10, 10, 20, 100, 120],
                            "boxes": [[10, 10, 20, 100, 120], [11, 12, 22, 102, 122]],
                            "embeddings": [{"vector": [0.1, 0.2]}],
                        }
                    ],
                }
                legacy_json = {
                    "video": {"fps": 30, "width": 1280, "height": 720},
                    "tracklets": [
                        {
                            "tracklet_id": "overlay-legacy-track",
                            "is_moving": True,
                            "best_frame": 15,
                            "best_box": [15, 30, 40, 90, 120],
                        }
                    ],
                }
                (raw_dir / "current.json").write_text(
                    json.dumps(current_json), encoding="utf-8"
                )
                (raw_dir / "legacy.json").write_text(
                    json.dumps(legacy_json), encoding="utf-8"
                )
                job = models.Job(
                    job_id="overlay-job",
                    batch_id=batch.batch_id,
                    video_id="overlay-video",
                    camera_id=camera.cam_id,
                    camera_config_version_id=config.id,
                    start_time="2026-01-01T10:00:00+07:00",
                    raw_json_path=str(raw_dir / "current.json"),
                )
                legacy_job = models.Job(
                    job_id="overlay-legacy-job",
                    batch_id=batch.batch_id,
                    video_id="overlay-legacy-video",
                    camera_id=camera.cam_id,
                    camera_config_version_id=config.id,
                    start_time="2026-01-01T10:01:00+07:00",
                    raw_json_path=str(raw_dir / "legacy.json"),
                )
                seed_db.add_all([job, legacy_job])
                seed_db.flush()
                seed_db.add(
                    models.Event(
                        batch_id=batch.batch_id,
                        job_id=job.job_id,
                        video_id=job.video_id,
                        cam_id=camera.cam_id,
                        vehicle_id=vehicle.vehicle_id,
                        global_id="G000052",
                        timestamp=datetime(2026, 1, 1, 3, 0, tzinfo=timezone.utc),
                        t_end=datetime(2026, 1, 1, 3, 0, 4, tzinfo=timezone.utc),
                        match_method="hybrid",
                        image_path="static/crops/overlay.jpg",
                    )
                )
                seed_db.commit()
                token = create_access_token(user)

            def override_get_db():
                with TestSession() as session:
                    yield session

            previous_overrides = main.app.dependency_overrides.copy()
            main.app.dependency_overrides[get_db] = override_get_db
            try:
                with patch.object(main, "RAW_JSON_DIR", raw_dir):
                    status_code, response_body = self.asgi_request(
                        "/api/v1/batches/overlay-batch/video-overlays",
                        "GET",
                        token,
                    )
            finally:
                main.app.dependency_overrides.clear()
                main.app.dependency_overrides.update(previous_overrides)
                test_engine.dispose()

        self.assertEqual(status_code, 200, response_body.decode())
        response = json.loads(response_body)
        by_job = {item["job_id"]: item for item in response["jobs"]}
        tracklet = by_job["overlay-job"]["tracklets"][0]
        self.assertEqual(by_job["overlay-job"]["view"], "front")
        self.assertTrue(by_job["overlay-job"]["has_boxes"])
        self.assertEqual(
            {
                key: by_job["overlay-job"]["video"][key]
                for key in ("fps", "width", "height", "start_time")
            },
            {
                "fps": 25,
                "width": 1920,
                "height": 1080,
                "start_time": "2026-01-01T10:00:00+07:00",
            },
        )
        self.assertEqual(
            tracklet["boxes"],
            [[10, 10, 20, 100, 120], [11, 12, 22, 102, 122]],
        )
        self.assertEqual(tracklet["first_box"], [10, 20, 100, 120])
        self.assertEqual(tracklet["last_box"], [12, 22, 102, 122])
        self.assertEqual(tracklet["global_id"], "G000052")
        self.assertEqual(tracklet["event_id"], 1)
        self.assertEqual(tracklet["vehicle_type"], "car")
        self.assertEqual(tracklet["color"], "white")
        self.assertEqual(tracklet["plate_text"], "30A12345")
        self.assertTrue(tracklet["has_boxes"])
        self.assertNotIn("embeddings", response_body.decode())
        self.assertEqual(response["journeys"][0]["global_id"], "G000052")
        self.assertEqual(response["journeys"][0]["cameras"], ["overlay-cam"])
        self.assertEqual(response["journeys"][0]["event_ids"], [tracklet["event_id"]])
        legacy_tracklet = by_job["overlay-legacy-job"]["tracklets"][0]
        self.assertFalse(by_job["overlay-legacy-job"]["has_boxes"])
        self.assertFalse(legacy_tracklet["has_boxes"])
        self.assertEqual(legacy_tracklet["boxes"], [])
        self.assertEqual(legacy_tracklet["best_frame"], 15)
        self.assertEqual(legacy_tracklet["best_box"], [15, 30, 40, 90, 120])

    def test_write_endpoints_require_admin_and_admin_token_can_write(self):
        test_engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        models.Base.metadata.create_all(bind=test_engine)
        TestSession = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
        with TestSession() as seed_db:
            user = models.User(
                username="api-user",
                password_hash="unused",
                role="user",
                is_active=True,
            )
            admin = models.User(
                username="api-admin",
                password_hash="unused",
                role="admin",
                is_active=True,
            )
            camera_a = models.Camera(cam_id="api-camera-a", cam_name="A")
            camera_b = models.Camera(cam_id="api-camera-b", cam_name="B")
            batch = models.Batch(batch_id="api-batch", total_jobs=1)
            vehicle_a = models.Vehicle(vehicle_id="api-tracklet-a")
            vehicle_b = models.Vehicle(vehicle_id="api-tracklet-b")
            seed_db.add_all([user, admin, camera_a, camera_b, batch, vehicle_a, vehicle_b])
            seed_db.flush()
            seed_db.add_all(
                [
                    models.Event(
                        batch_id=batch.batch_id,
                        cam_id=camera_a.cam_id,
                        vehicle_id=vehicle_a.vehicle_id,
                    ),
                    models.Event(
                        batch_id=batch.batch_id,
                        cam_id=camera_b.cam_id,
                        vehicle_id=vehicle_b.vehicle_id,
                    ),
                ]
            )
            seed_db.commit()
            user_token = create_access_token(user)
            admin_token = create_access_token(admin)

        def override_get_db():
            with TestSession() as session:
                yield session

        previous_overrides = main.app.dependency_overrides.copy()
        main.app.dependency_overrides[get_db] = override_get_db
        multipart_boundary = "backend-regression-boundary"
        upload_body = (
            f"--{multipart_boundary}\r\n"
            'Content-Disposition: form-data; name="video_file"; filename="clip.mp4"\r\n'
            "Content-Type: video/mp4\r\n\r\nvideo\r\n"
            f"--{multipart_boundary}\r\n"
            'Content-Disposition: form-data; name="camera_id"\r\n\r\napi-camera-a\r\n'
            f"--{multipart_boundary}\r\n"
            'Content-Disposition: form-data; name="start_time"\r\n\r\n'
            "2026-01-01T10:00:00+07:00\r\n"
            f"--{multipart_boundary}\r\n"
            'Content-Disposition: form-data; name="batch_id"\r\n\r\napi-batch\r\n'
            f"--{multipart_boundary}--\r\n"
        ).encode()
        try:
            create_body = json.dumps(
                {"batch_id": "api-created-batch", "total_jobs": 1}
            ).encode()
            decision_body = json.dumps(
                {
                    "tracklet_a": "api-tracklet-a",
                    "tracklet_b": "api-tracklet-b",
                    "decision": "same",
                }
            ).encode()
            forbidden_requests = [
                ("/api/v1/batches", "POST", create_body, "application/json"),
                (
                    "/api/v1/jobs/upload",
                    "POST",
                    upload_body,
                    f"multipart/form-data; boundary={multipart_boundary}",
                ),
                (
                    "/api/v1/batches/api-batch/decisions",
                    "PUT",
                    decision_body,
                    "application/json",
                ),
            ]
            for path, method, body, content_type in forbidden_requests:
                status_code, _ = self.asgi_request(
                    path, method, user_token, body, content_type
                )
                self.assertEqual(status_code, 403, f"{method} {path}")

            status_code, response_body = self.asgi_request(
                "/api/v1/batches",
                "POST",
                admin_token,
                create_body,
                "application/json",
            )
            self.assertEqual(status_code, 200, response_body.decode())

            with tempfile.TemporaryDirectory() as upload_dir:
                with patch.object(main, "UPLOADS_DIR", Path(upload_dir)), patch.object(
                    main, "_probe_video_dimensions", return_value=None
                ):
                    status_code, response_body = self.asgi_request(
                        "/api/v1/jobs/upload",
                        "POST",
                        admin_token,
                        upload_body,
                        f"multipart/form-data; boundary={multipart_boundary}",
                    )
            self.assertEqual(status_code, 200, response_body.decode())

            status_code, response_body = self.asgi_request(
                "/api/v1/batches/api-batch/decisions",
                "PUT",
                admin_token,
                decision_body,
                "application/json",
            )
            self.assertEqual(status_code, 200, response_body.decode())
        finally:
            main.app.dependency_overrides.clear()
            main.app.dependency_overrides.update(previous_overrides)
            test_engine.dispose()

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
        self.assertEqual(audit.user_id, self.admin.id)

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
            current_user=self.admin,
            db=self.db,
        )
        audit = (
            self.db.query(models.AuditLog)
            .filter_by(action="SAVE_MATCH_DECISION")
            .one()
        )
        self.assertEqual(result["decision"], "same")
        self.assertEqual(audit.user_id, self.admin.id)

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


class BatchSummaryTests(unittest.TestCase):
    def setUp(self):
        test_engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        models.Base.metadata.create_all(bind=test_engine)
        self.addCleanup(test_engine.dispose)
        self.db = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)()
        self.addCleanup(self.db.close)
        self.user = models.User(username="summary-user", password_hash="unused", role="user", is_active=True)
        self.db.add_all([
            self.user,
            models.Camera(cam_id="SUM1", cam_name="Camera 1"),
            models.Camera(cam_id="SUM2", cam_name="Camera 2"),
        ])
        self.db.flush()

    def add_batch(self, batch_id):
        self.db.add(models.Batch(batch_id=batch_id, total_jobs=2))
        self.db.flush()

    def add_run(self, batch_id, active=True):
        run = models.MatchRun(batch_id=batch_id, run_version=1, params_json={}, summary_json={}, is_active=active)
        self.db.add(run)
        self.db.flush()
        return run

    def add_candidate(self, run, status="pending"):
        self.db.add(models.MatchCandidate(
            batch_id=run.batch_id, match_run_id=run.id, tracklet_a=f"a{run.id}", tracklet_b=f"b{run.id}",
            camera_a="SUM1", camera_b="SUM2", score=0.5, gap_s=3, status=status,
        ))

    def test_overview_counts_batches_with_pending_pairs(self):
        for batch_id in ("sum-a", "sum-b", "sum-c", "sum-d"):
            self.add_batch(batch_id)
        run_a = self.add_run("sum-a")
        self.add_candidate(run_a)
        self.add_candidate(run_a)
        self.add_candidate(self.add_run("sum-b"))
        self.add_candidate(self.add_run("sum-c"), status="same")
        self.add_candidate(self.add_run("sum-d", active=False))
        self.db.commit()

        stats = main.get_overview_stats(current_user=self.user, db=self.db)

        self.assertEqual(stats["pending_candidates"], 3)
        self.assertEqual(stats["pending_candidate_batches"], 2)

    def test_batch_list_reports_clip_start_end_and_camera_count(self):
        self.add_batch("clip-batch")
        self.add_batch("empty-batch")
        for job_id, camera_id, start in (
            ("clip-job-2", "SUM2", "2026-11-26T13:09:30.000+07:00"),
            ("clip-job-1", "SUM1", "2026-11-26T13:09:00.000+07:00"),
        ):
            self.db.add(models.Job(
                job_id=job_id, batch_id="clip-batch", video_id=f"video-{job_id}",
                camera_id=camera_id, start_time=start, status="done",
            ))
        self.db.add_all([
            models.Event(batch_id="clip-batch", cam_id="SUM1", timestamp=datetime(2026, 11, 26, 13, 10),
                         t_end=datetime(2026, 11, 26, 13, 15, 40)),
            models.Event(batch_id="clip-batch", cam_id="SUM2", timestamp=datetime(2026, 11, 26, 13, 16, 5)),
        ])
        self.db.commit()

        response = main.list_batches(limit=30, offset=0, current_user=self.user, db=self.db)
        batches = {item["batch_id"]: item for item in response["data"]}

        clip = batches["clip-batch"]
        self.assertEqual(clip["video_start"], "2026-11-26T13:09:00.000+07:00")
        self.assertEqual(clip["video_end"], "2026-11-26T13:16:05.000+07:00")
        self.assertEqual(clip["camera_count"], 2)
        self.assertEqual(clip["uploaded_jobs"], 2)
        empty = batches["empty-batch"]
        self.assertIsNone(empty["video_start"])
        self.assertIsNone(empty["video_end"])
        self.assertEqual(empty["camera_count"], 0)


class BatchMatchOptionsTests(unittest.TestCase):
    def setUp(self):
        test_engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        models.Base.metadata.create_all(bind=test_engine)
        self.addCleanup(test_engine.dispose)
        self.Session = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
        self.db = self.Session()
        self.addCleanup(self.db.close)
        self.admin = models.User(username="options-admin", password_hash="unused", role="admin", is_active=True)
        self.db.add_all([self.admin, models.Camera(cam_id="OPT1", cam_name="Camera 1")])
        self.db.commit()
        self.request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1234)})

    def add_done_batch(self, batch_id, match_options=None, match_status="done"):
        self.db.add(models.Batch(
            batch_id=batch_id, total_jobs=1, is_sealed=True,
            match_status=match_status, match_options=match_options,
        ))
        self.db.add(models.Job(
            job_id=f"{batch_id}-job", batch_id=batch_id, video_id=f"{batch_id}-video",
            camera_id="OPT1", start_time="2026-11-26T13:09:00.000+07:00", status="done",
        ))
        self.db.commit()

    def capture_matching(self):
        calls = []

        def fake_execute(db, batch_id, match_options=None):
            calls.append(match_options)
            batch = db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first()
            batch.match_status = "done"
            db.commit()
            return {"match_run_id": 1, "run_version": 1, "summary": {}}

        patcher = patch("main._execute_versioned_matching", side_effect=fake_execute)
        patcher.start()
        self.addCleanup(patcher.stop)
        return calls

    def run_background(self, batch_id):
        with patch("main.SessionLocal", self.Session):
            main._run_versioned_match_background(batch_id)

    def stored_options(self, batch_id):
        with self.Session() as db:
            return db.query(models.Batch).filter(models.Batch.batch_id == batch_id).first().match_options

    def call_match_api(self, batch_id, body):
        """Send POST /batches/{id}/match through the ASGI app so request validation runs."""
        main.app.dependency_overrides[get_db] = lambda: (yield self.Session())
        main.app.dependency_overrides[main.require_admin] = lambda: self.admin
        self.addCleanup(main.app.dependency_overrides.clear)
        payload = b"" if body is None else json.dumps(body).encode()
        headers = [(b"host", b"testserver")]
        if body is not None:
            headers.append((b"content-type", b"application/json"))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
            "scheme": "http", "path": f"/api/v1/batches/{batch_id}/match", "raw_path": b"",
            "query_string": b"", "headers": headers, "client": ("127.0.0.1", 1234),
            "server": ("testserver", 80), "root_path": "",
        }
        messages = [{"type": "http.request", "body": payload, "more_body": False}]
        sent = []

        async def receive():
            return messages.pop(0) if messages else {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)

        asyncio.run(main.app(scope, receive, send))
        status = next(m["status"] for m in sent if m["type"] == "http.response.start")
        body_bytes = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
        return status, json.loads(body_bytes or b"null")

    def test_legacy_batch_without_options_matches_with_previous_parameters(self):
        self.add_done_batch("legacy-batch", match_options=None, match_status="matching")
        calls = self.capture_matching()

        self.run_background("legacy-batch")
        status, _ = self.call_match_api("legacy-batch", None)

        self.assertEqual(status, 200)
        self.assertEqual(calls, [{}, {}])
        views, routes, overlaps, models_used = {"OPT1": "front"}, [], [], ["fastreid_sbs_r50ibn_veri"]
        before_auto = build_matching_config({}, views, routes, overlaps, models_used)
        before_manual = build_matching_config(
            schemas.MatchRunRequest().model_dump(exclude_none=True), views, routes, overlaps, models_used
        )
        for options in calls:
            config = build_matching_config(options, views, routes, overlaps, models_used)
            self.assertEqual(config, before_auto)
            self.assertEqual(config, before_manual)
        self.assertIsNone(self.stored_options("legacy-batch"))

    def test_batch_options_are_saved_on_create_and_reach_auto_matching(self):
        options = {
            "mode": "hybrid", "type_mode": "strict", "max_gap_s": 45, "mutual_enabled": False,
            "plate_enabled": True, "same_view_thr_auto": 0.7, "same_view_thr_candidate": 0.5,
            "cross_view_thr_auto": 0.8, "cross_view_thr_candidate": 0.6,
        }
        created = main.create_batch(
            schemas.BatchCreate(batch_id="own-options", total_jobs=1, match_options=options),
            self.request, current_user=self.admin, db=self.db,
        )
        self.assertEqual(created["match_options"], options)
        self.assertEqual(self.stored_options("own-options"), options)
        without = main.create_batch(
            schemas.BatchCreate(batch_id="no-options", total_jobs=1),
            self.request, current_user=self.admin, db=self.db,
        )
        self.assertIsNone(without["match_options"])

        self.db.add(models.Job(
            job_id="own-job", batch_id="own-options", video_id="own-video",
            camera_id="OPT1", start_time="2026-11-26T13:09:00.000+07:00", status="done",
        ))
        batch = self.db.query(models.Batch).filter(models.Batch.batch_id == "own-options").first()
        batch.match_status = "matching"
        self.db.commit()
        calls = self.capture_matching()

        self.run_background("own-options")

        self.assertEqual(calls, [options])
        config = build_matching_config(calls[0], {}, [], [], [])
        self.assertEqual(config["max_gap_s"], 45)
        self.assertEqual(config["type"], "strict")
        self.assertIs(config["mutual"]["enabled"], False)
        self.assertIs(config["plate"]["enabled"], True)
        self.assertEqual(config["hybrid"]["cross_view"]["thr_candidate"], 0.6)
        detail = main.get_batch_status("own-options", current_user=self.admin, db=self.db)
        self.assertEqual(detail["match_options"], options)

    def test_manual_match_without_body_uses_batch_options_and_body_replaces_them(self):
        saved = {"mode": "hybrid", "plate_enabled": False, "max_gap_s": 40}
        self.add_done_batch("manual-batch", match_options=saved)
        calls = self.capture_matching()

        status, _ = self.call_match_api("manual-batch", None)
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1], saved)

        status, _ = self.call_match_api("manual-batch", {"max_gap_s": 50, "same_view_thr_auto": 0.6})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1]["max_gap_s"], 50)
        self.assertEqual(self.stored_options("manual-batch"), calls[-1])

        status, _ = self.call_match_api("manual-batch", None)
        self.assertEqual(calls[-1]["max_gap_s"], 50)

    def test_invalid_body_is_rejected_and_keeps_saved_options(self):
        saved = {"mode": "hybrid", "plate_enabled": False, "max_gap_s": 40}
        self.add_done_batch("invalid-body", match_options=saved)
        calls = self.capture_matching()

        status, _ = self.call_match_api(
            "invalid-body", {"same_view_thr_auto": 0.5, "same_view_thr_candidate": 0.5}
        )

        self.assertEqual(status, 422)
        self.assertEqual(calls, [])
        self.assertEqual(self.stored_options("invalid-body"), saved)

    def test_failed_run_with_new_body_keeps_saved_options(self):
        saved = {"mode": "hybrid", "plate_enabled": False, "max_gap_s": 40}
        self.add_done_batch("failed-run", match_options=saved)

        with patch("main._execute_versioned_matching", side_effect=ValueError("Thiếu JSON gốc")):
            status, _ = self.call_match_api("failed-run", {"max_gap_s": 90})

        self.assertEqual(status, 422)
        self.assertEqual(self.stored_options("failed-run"), saved)

    def test_create_batch_rejects_invalid_match_options(self):
        with self.assertRaises(ValueError):
            schemas.BatchCreate(match_options={"cross_view_thr_auto": 0.4, "cross_view_thr_candidate": 0.6})

    def test_match_options_migration_can_run_twice(self):
        test_engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(test_engine.dispose)
        with test_engine.begin() as connection:
            connection.execute(text("CREATE TABLE Batches (batch_id VARCHAR(64) PRIMARY KEY)"))
            connection.execute(text("INSERT INTO Batches (batch_id) VALUES ('old-batch')"))

        with patch("database.engine", test_engine):
            database.migrate_v220_columns()
            database.migrate_v220_columns()

        columns = {column["name"] for column in inspect(test_engine).get_columns("Batches")}
        self.assertIn("match_options", columns)
        with test_engine.connect() as connection:
            value = connection.execute(text("SELECT match_options FROM Batches WHERE batch_id = 'old-batch'")).scalar()
        self.assertIsNone(value)


if __name__ == "__main__":
    unittest.main()

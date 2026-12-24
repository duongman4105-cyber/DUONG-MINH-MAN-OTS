import json
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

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
from database import Base
from services.tracking_logic import prefilter_reason, run_engine_matching

MODEL = "fastreid_sbs_r50ibn_veri"
BATCH = "prefilter-batch"


def _vector(seed):
    values = [0.0] * 16
    values[seed] = 1.0
    return values


def _tracklet(tracklet_id, start_s, duration_s, seed, moving=True):
    start = datetime(2026, 1, 1, 10, 0, start_s)
    end = datetime(2026, 1, 1, 10, 0, start_s + int(duration_s) + 1)
    return {
        "tracklet_id": tracklet_id,
        "vehicle_type": "car",
        "t_start": start.isoformat() + "+07:00",
        "t_end": end.isoformat() + "+07:00",
        "duration_s": duration_s,
        "is_moving": moving,
        "crop_file": f"{tracklet_id}.jpg",
        "embeddings": [{"model": MODEL, "vector": _vector(seed), "n_crops": 3}],
    }


def _engine_json(camera_id, tracklets):
    return {
        "schema_version": "1.0",
        "video": {"camera_id": camera_id, "video_id": f"video-{camera_id}"},
        "tracklets": tracklets,
    }


class PrefilterReasonTests(unittest.TestCase):
    def test_same_rule_as_app(self):
        self.assertIsNone(prefilter_reason({"is_moving": True, "duration_s": 1.5}))
        self.assertEqual(prefilter_reason({"is_moving": True, "duration_s": 1.49}), "qua_ngan")
        self.assertEqual(prefilter_reason({"is_moving": True}), "qua_ngan")
        self.assertEqual(prefilter_reason({"is_moving": False, "duration_s": 30}), "dung_yen")
        self.assertEqual(prefilter_reason({"duration_s": 30}), "dung_yen")


class MatchPrefilterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.raw_dir = Path(self.tmp.name)
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)

        cam_a = [
            _tracklet("a-main", 0, 4, 0),
            _tracklet("a-short", 1, 1.0, 0),
            _tracklet("a-parked", 0, 20, 1, moving=False),
        ]
        cam_b = [_tracklet("b-main", 12, 4, 0)]
        self.paths = []
        with self.Session() as db:
            db.add(models.Batch(batch_id=BATCH, total_jobs=2, is_sealed=True, match_status="matching"))
            for camera_id, tracklets in (("CAMA", cam_a), ("CAMB", cam_b)):
                path = self.raw_dir / f"{camera_id}.json"
                path.write_text(json.dumps(_engine_json(camera_id, tracklets)), encoding="utf-8")
                self.paths.append(str(path))
                db.add(models.Camera(cam_id=camera_id, cam_name=camera_id))
                db.add(
                    models.Job(
                        job_id=f"job-{camera_id}",
                        batch_id=BATCH,
                        video_id=f"video-{camera_id}",
                        camera_id=camera_id,
                        start_time="2026-01-01T10:00:00+07:00",
                        status="done",
                        raw_json_path=str(path),
                        reid_models=[MODEL],
                    )
                )
                for tracklet in tracklets:
                    if not tracklet["is_moving"]:
                        continue
                    db.add(models.Vehicle(vehicle_id=tracklet["tracklet_id"], vehicle_type="car"))
                    db.add(
                        models.Event(
                            batch_id=BATCH,
                            job_id=f"job-{camera_id}",
                            video_id=f"video-{camera_id}",
                            cam_id=camera_id,
                            vehicle_id=tracklet["tracklet_id"],
                            global_id=f"{BATCH}_OLD",
                            match_method="old",
                            timestamp=datetime.fromisoformat(tracklet["t_start"][:19]),
                            is_moving=True,
                        )
                    )
            db.commit()

    def test_engine_matching_leaves_out_parked_and_short_tracklets(self):
        result = run_engine_matching(self.paths, {"max_gap_s": 30}, None)
        self.assertEqual(set(result["tracklet_to_global"]), {"a-main", "b-main"})
        self.assertEqual(result["summary"]["tracklets"], 2)
        self.assertEqual(result["summary"]["loc_dung_yen"], 1)
        self.assertEqual(result["summary"]["loc_qua_ngan"], 1)
        candidate_ids = {
            tracklet_id
            for candidate in result["candidates"]
            for tracklet_id in (candidate["tracklet_a"], candidate["tracklet_b"])
        }
        self.assertFalse(candidate_ids & {"a-short", "a-parked"})

    def test_batch_matching_resets_old_ids_and_keeps_short_tracklet_as_own_vehicle(self):
        with self.Session() as db, patch.object(main, "RAW_JSON_DIR", self.raw_dir):
            main._execute_versioned_matching(db, BATCH)

        with self.Session() as db:
            events = {event.vehicle_id: event for event in db.query(models.Event).all()}
            self.assertEqual(events["a-main"].global_id, events["b-main"].global_id)
            self.assertTrue(events["a-main"].global_id.startswith(f"{BATCH}_G"))
            self.assertEqual(events["a-short"].global_id, f"{BATCH}_L000001")
            self.assertEqual(events["a-short"].match_method, main.SINGLE_CAMERA_METHOD)
            self.assertNotIn(f"{BATCH}_OLD", {event.global_id for event in events.values()})

            run = db.query(models.MatchRun).filter(models.MatchRun.is_active.is_(True)).one()
            self.assertEqual(run.summary_json["loc_qua_ngan"], 1)
            assignments = {
                row.tracklet_id: row
                for row in db.query(models.MatchRunAssignment)
                .filter(models.MatchRunAssignment.match_run_id == run.id)
                .all()
            }
            self.assertEqual(set(assignments), {"a-main", "b-main", "a-short"})
            self.assertEqual(assignments["a-short"].global_id, f"{BATCH}_L000001")
            self.assertEqual(assignments["a-short"].vehicle_type, "car")
            self.assertEqual(db.query(models.Batch).one().match_status, "done")

    def test_rerun_gives_same_ids(self):
        with self.Session() as db, patch.object(main, "RAW_JSON_DIR", self.raw_dir):
            main._execute_versioned_matching(db, BATCH)
        with self.Session() as db:
            first = {event.vehicle_id: event.global_id for event in db.query(models.Event).all()}
        with self.Session() as db, patch.object(main, "RAW_JSON_DIR", self.raw_dir):
            main._execute_versioned_matching(db, BATCH)
        with self.Session() as db:
            second = {event.vehicle_id: event.global_id for event in db.query(models.Event).all()}
            self.assertEqual(first, second)
            self.assertEqual(db.query(models.MatchRun).count(), 2)


if __name__ == "__main__":
    unittest.main()

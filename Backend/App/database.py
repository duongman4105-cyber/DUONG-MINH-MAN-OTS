from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker

from config import DATABASE_URL

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,   # Tự nối lại nếu MySQL trên VPS ngắt kết nối idle
    pool_recycle=1800,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def migrate_v220_columns() -> None:
    """Add v2.2 columns to existing installations; new tables are created by metadata."""
    additions = {
        "Cameras": {"site_id": "VARCHAR(64) NULL"},
        "Batches": {
            "site_id": "VARCHAR(64) NULL",
            "topology_version_id": "INTEGER NULL",
            "match_options": "JSON NULL",
        },
        "Jobs": {
            "camera_config_version_id": "INTEGER NULL",
            "start_time_source": "VARCHAR(20) NOT NULL DEFAULT 'estimated'",
            "raw_json_path": "VARCHAR(512) NULL",
            "reid_models": "JSON NULL",
            "roi_version": "INTEGER NULL",
            "original_filename": "VARCHAR(255) NULL",
            "file_size_bytes": "BIGINT NULL",
            "file_sha256": "VARCHAR(64) NULL",
        },
        "MatchCandidates": {"match_run_id": "INTEGER NULL"},
    }

    inspector = inspect(engine)
    tables = {name.casefold(): name for name in inspector.get_table_names()}
    preparer = engine.dialect.identifier_preparer
    with engine.begin() as connection:
        for table_name, columns in additions.items():
            actual_table_name = tables.get(table_name.casefold())
            if actual_table_name is None:
                continue
            existing = {
                column["name"] for column in inspector.get_columns(actual_table_name)
            }
            for column_name, column_type in columns.items():
                if column_name not in existing:
                    quoted_table = preparer.quote(actual_table_name)
                    quoted_column = preparer.quote(column_name)
                    connection.execute(
                        text(
                            f"ALTER TABLE {quoted_table} ADD COLUMN "
                            f"{quoted_column} {column_type}"
                        )
                    )
        jobs_table = tables.get("jobs")
        if jobs_table is not None:
            jobs_indexes = inspect(connection).get_indexes(jobs_table)
            if not any(
                "file_sha256" in index.get("column_names", [])
                for index in jobs_indexes
            ):
                index_name = preparer.quote("ix_Jobs_file_sha256")
                quoted_table = preparer.quote(jobs_table)
                quoted_column = preparer.quote("file_sha256")
                connection.execute(
                    text(
                        f"CREATE INDEX {index_name} ON {quoted_table} "
                        f"({quoted_column})"
                    )
                )
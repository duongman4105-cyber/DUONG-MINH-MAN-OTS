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
        },
        "Jobs": {
            "camera_config_version_id": "INTEGER NULL",
            "start_time_source": "VARCHAR(20) NOT NULL DEFAULT 'estimated'",
            "raw_json_path": "VARCHAR(512) NULL",
            "reid_models": "JSON NULL",
            "roi_version": "INTEGER NULL",
        },
        "MatchCandidates": {"match_run_id": "INTEGER NULL"},
    }

    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    preparer = engine.dialect.identifier_preparer
    with engine.begin() as connection:
        for table_name, columns in additions.items():
            if table_name not in tables:
                continue
            existing = {column["name"] for column in inspector.get_columns(table_name)}
            for column_name, column_type in columns.items():
                if column_name not in existing:
                    quoted_table = preparer.quote(table_name)
                    quoted_column = preparer.quote(column_name)
                    connection.execute(
                        text(
                            f"ALTER TABLE {quoted_table} ADD COLUMN "
                            f"{quoted_column} {column_type}"
                        )
                    )
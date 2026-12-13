from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
import os

import paths

# Default: SQLite in paths.data_dir() (LOCALAPPDATA for the exe). Override with DATABASE_URL.
paths.migrate_legacy_db()
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{paths.db_path()}")

# SQLite needs connect_args={"check_same_thread": False}
if DATABASE_URL.startswith("sqlite"):
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _enable_sqlite_fks(dbapi_connection, _record):
        cur = dbapi_connection.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()
else:
    engine = create_engine(DATABASE_URL)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=engine)

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

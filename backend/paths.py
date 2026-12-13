"""Filesystem locations used by the backend (kept dependency-free so it can be imported first)."""
import os
import shutil
import sys

DB_FILENAME = "triangle_local.db"


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def data_dir() -> str:
    """Directory for the database and log file.

    - TRIANGLE_DATA_DIR env var overrides everything.
    - Frozen exe: %LOCALAPPDATA%\\TrianglePlanner (stable across rebuilds, outside cloud-sync folders).
    - Dev (python script): the backend folder, as before.
    """
    override = os.getenv("TRIANGLE_DATA_DIR")
    if override:
        path = override
    elif is_frozen():
        base = os.getenv("LOCALAPPDATA") or os.path.expanduser("~")
        path = os.path.join(base, "TrianglePlanner")
    else:
        path = os.path.dirname(os.path.abspath(__file__))
    os.makedirs(path, exist_ok=True)
    return path


def db_path() -> str:
    return os.path.join(data_dir(), DB_FILENAME)


def migrate_legacy_db() -> None:
    """One-time copy of a database that older builds left next to the exe."""
    if not is_frozen():
        return
    legacy = os.path.join(os.path.dirname(sys.executable), DB_FILENAME)
    target = db_path()
    if os.path.exists(legacy) and not os.path.exists(target):
        try:
            shutil.copy2(legacy, target)
        except OSError:
            pass

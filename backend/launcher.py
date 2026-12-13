import os
import sys

if "--appdata" in sys.argv:
    _base = os.getenv("LOCALAPPDATA") or os.path.expanduser("~")
    os.environ.setdefault("TRIANGLE_DATA_DIR", os.path.join(_base, "TrianglePlanner"))

import paths


def _ensure_streams():
    """A windowed PyInstaller exe has sys.stdout/sys.stderr == None, which makes uvicorn's
    logging crash on startup (isatty on None). Redirect them to a log file."""
    if sys.stdout is None or sys.stderr is None:
        log = open(os.path.join(paths.data_dir(), "triangle.log"), "a", buffering=1, encoding="utf-8")
        if sys.stdout is None:
            sys.stdout = log
        if sys.stderr is None:
            sys.stderr = log


_ensure_streams()

import socket
import threading
import time
import urllib.request
import webbrowser

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.staticfiles import StaticFiles

from main import app as api_app

PREFERRED_PORT = 8000
_server = None

# 1. Wrapper app
app = FastAPI()


# Must be declared before the /api mount, otherwise the mounted sub-app would swallow it.
@app.post("/api/shutdown")
def shutdown(request: Request):
    # A custom header forces a CORS preflight, so other websites cannot trigger this.
    if request.headers.get("x-triangle") != "1":
        raise HTTPException(status_code=403, detail="Forbidden")
    if _server is not None:
        _server.should_exit = True
    return {"status": "shutting down"}


# 2. Path to frontend assets
if paths.is_frozen():
    base_path = sys._MEIPASS
else:
    base_path = os.path.dirname(os.path.abspath(__file__))

frontend_path = os.path.join(base_path, "static")

# 3. Mount API and static files
app.mount("/api", api_app)

if os.path.exists(frontend_path):
    app.mount("/", StaticFiles(directory=frontend_path, html=True), name="static")


def _port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _is_ours(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=2) as r:
            return r.status == 200 and b"triangle" in r.read()
    except Exception:
        return False


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _open_when_ready(port: int):
    url = f"http://127.0.0.1:{port}"
    deadline = time.time() + 20
    while time.time() < deadline:
        if _is_ours(port):
            break
        time.sleep(0.3)
    webbrowser.open(url)


def run():
    global _server
    port = PREFERRED_PORT
    if _port_open(port):
        if _is_ours(port):
            # Already running: just bring the UI up and exit (single instance).
            webbrowser.open(f"http://127.0.0.1:{port}")
            return
        port = _free_port()

    print(f"Starting TrianglePlanner on http://127.0.0.1:{port}")
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="info")
    _server = uvicorn.Server(config)
    threading.Thread(target=_open_when_ready, args=(port,), daemon=True).start()
    _server.run()


if __name__ == "__main__":
    run()

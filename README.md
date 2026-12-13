# TrianglePlanner

A local-first Project Management tool focused on the **Golden Triangle** (Time, Effort/Scope, and Resource Capacity), with optional Jira Cloud synchronization.

---

## Architecture
- **Backend:** FastAPI + SQLAlchemy + SQLite (`backend/`).
- **Frontend:** React 19 + TypeScript + Vite (`frontend/`).
- **Standalone Packaging:** PyInstaller bundles the FastAPI server and compiled Vite assets into a single executable (`backend/dist/TrianglePlanner.exe`).
- **Data Storage:**
  - **Standalone `.exe`:** `%LOCALAPPDATA%\TrianglePlanner\triangle_local.db` (and `triangle.log`), keeping the SQLite database safe across rebuilds and outside cloud-synced folders. Any legacy `triangle_local.db` next to the `.exe` is migrated automatically on first launch.
  - **Development:** `backend/triangle_local.db` (override anytime via `TRIANGLE_DATA_DIR` or `DATABASE_URL`).

---

## Running in Development

### 1. Backend (FastAPI on port `8000`)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
python -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```
- API Docs: http://127.0.0.1:8000/docs

### 2. Frontend (Vite on port `5173`)
```powershell
cd frontend
npm install
npm run dev
```
- App UI: http://localhost:5173 (proxies `/api` to `http://127.0.0.1:8000`)

---

## Running Tests

### Backend unit & API tests
```powershell
cd backend
pytest
```

### Frontend type-check & production build
```powershell
cd frontend
npm run build
```

---

## Building the Standalone Executable (`TrianglePlanner.exe`)

From the project root, run the automated build script:
```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1
```
What `build.ps1` does:
1. Runs `npm ci` and `npm run build` in `frontend/`.
2. Copies the compiled static bundle into `backend/static/`.
3. Creates a clean virtualenv (`backend/.venv-build`) with only the production requirements and PyInstaller.
4. Builds `backend/dist/TrianglePlanner.exe` (`console=False`).

### Using the Executable
- Double-click `TrianglePlanner.exe` to start the local server and open your default browser automatically.
- Double-clicking it again while it is already running simply opens a browser tab to the existing server instance.
- To stop the background server, click the **⏻ (Quit)** button at the bottom of the left navigation bar in the UI.

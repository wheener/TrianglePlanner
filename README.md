# TrianglePlanner

A local-first Project Management tool focused on the **Golden Triangle** (Time, Effort/Scope, and Resource Capacity).

**Live App (GitHub Pages):** https://wheener.github.io/TrianglePlanner/

---

## How It Works

TrianglePlanner runs directly in the browser with **no backend required**:
- **Frontend & Planning Engine:** React 19, TypeScript, Vite ([frontend/src/localEngine.ts](frontend/src/localEngine.ts))
- **Private Local Storage:** Projects, tasks, dependencies, and team capacity stay in your browser (`localStorage`)
- **Backup & Sharing:** Export/Import projects as JSON or export task lists as CSV
- **Reset:** Restore the starter Demo Project anytime under **Project & Team Settings -> Reset Browser Data**

### Features
- Interactive Gantt chart with drag, resize, zoom, pan, milestones (`0h` tasks), and visual dependency linking
- Automatic Critical Path calculation, daily capacity allocation, and docked Resource Load over time panel
- Multi-project tabs, sub-task nesting with draggable parent bars, grouped Task Splitting, and Undo (`Ctrl+Z`)
- Off-screen task jump indicators, custom right-click context menu, and keyboard shortcuts (`N` new task, `T` today, `L` resource load, `W` weekends)
- Prepared Jira settings UI (see Cloudflare Worker setup below for live Jira sync on GitHub Pages)

---

## Local Development (Frontend Only)

```powershell
cd frontend
npm install
$env:VITE_STANDALONE="true"
npm run dev
```

Open http://localhost:5173 in your browser.

### Production Build (GitHub Pages)
GitHub Actions ([.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml)) automatically builds and deploys `frontend/` on every push to `main`.

---

## Optional: Live Jira Sync on GitHub Pages (Cloudflare Worker)

Jira Cloud blocks direct browser requests from GitHub Pages via CORS. A minimal proxy is prepared in `jira-worker/`:

1. Create a free Cloudflare account at https://dash.cloudflare.com
2. Deploy the worker once from `jira-worker/`:
   ```powershell
   cd jira-worker
   npx wrangler login
   npx wrangler deploy
   ```
3. Note the deployed `*.workers.dev` URL (and adjust `ALLOWED_ORIGINS` in `jira-worker/wrangler.toml` if using a custom domain)

---

## Optional: Local Python Backend (for Direct Jira Sync)

The `backend/` folder (FastAPI + SQLite) is **optional** and not needed for GitHub Pages. It is only kept for optional local desktop use or direct Jira Cloud sync without a Cloudflare Worker proxy.

```powershell
cd backend
pip install -r requirements-dev.txt
python -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

import os
import re
from datetime import date as date_type, datetime, time as time_type, timedelta, timezone
from typing import ClassVar, List, Literal, Optional
from urllib.parse import urlparse

import requests
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, func, insert, update
from sqlalchemy.orm import Session

import engine
import migrations
import models
import paths
from database import engine as db_engine, get_db

models.Base.metadata.create_all(bind=db_engine)
migrations.migrate(db_engine)

app = FastAPI(title="Project Triangle API")

# --- Local-only protection -------------------------------------------------
# The packaged app is same-origin, so CORS is intentionally NOT enabled: other websites must not
# be able to read/modify local data (incl. the Jira token). In dev (Vite proxy on another port)
# any localhost origin is accepted.
_DEV = os.getenv("TRIANGLE_DEV") == "1" or not paths.is_frozen()
_LOCAL_HOSTS = ("127.0.0.1", "localhost")


@app.middleware("http")
async def local_only(request: Request, call_next):
    host_header = request.headers.get("host") or ""
    if host_header.rsplit(":", 1)[0].lower() not in _LOCAL_HOSTS and host_header.lower() not in _LOCAL_HOSTS:
        return JSONResponse({"detail": "Forbidden host"}, status_code=403)
    origin = request.headers.get("origin")
    if origin:
        parsed = urlparse(origin)
        same_origin = parsed.netloc == host_header
        dev_ok = _DEV and (parsed.hostname or "").lower() in _LOCAL_HOSTS
        if not (same_origin or dev_ok):
            return JSONResponse({"detail": "Forbidden origin"}, status_code=403)
    return await call_next(request)


@app.get("/health")
def health():
    return {"app": "triangle", "status": "ok"}


# --- Helpers -----------------------------------------------------------------

def _iso(d) -> Optional[str]:
    return d.date().isoformat() if isinstance(d, datetime) else (d.isoformat() if d else None)


def _to_dt(d: date_type) -> datetime:
    return datetime.combine(d, time_type.min)


def serialize_project(p: models.Project) -> dict:
    # connection_config (Jira token!) is deliberately never included here.
    return {
        "id": p.id,
        "name": p.name,
        "source": p.source,
        "deadline": _iso(p.deadline),
        "max_legal_daily_hours": p.max_legal_daily_hours,
        "default_task_effort": p.default_task_effort,
        "default_task_duration_days": p.default_task_duration_days,
    }


def serialize_resource(r: models.Resource) -> dict:
    return {
        "id": r.id,
        "project_id": r.project_id,
        "name": r.name,
        "source": r.source,
        "external_id": r.external_id,
        "capacity_per_week": r.capacity_per_week,
        "working_days_per_week": r.working_days_per_week,
        "unproductivity_factor": r.unproductivity_factor,
    }


def serialize_task_basic(t: models.Task) -> dict:
    return {
        "id": t.id,
        "project_id": t.project_id,
        "title": t.title,
        "effort_hours": t.effort_hours,
        "start_date": _iso(t.start_date),
        "end_date": _iso(t.end_date),
        "assignee_id": t.assignee_id,
        "status": t.status or "TODO",
        "fixed_variable": t.fixed_variable,
        "parent_task_id": t.parent_task_id,
        "is_expanded": 0 if t.is_expanded == 0 else 1,
        "order": t.order,
        "source": t.source,
    }


def _get_project_or_404(db: Session, project_id: int) -> models.Project:
    project = db.query(models.Project).filter(models.Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def _get_task_or_404(db: Session, task_id: int) -> models.Task:
    task = db.query(models.Task).filter(models.Task.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


# --- Update schemas (explicit fields; explicit null is distinguishable via model_fields_set) ---

class _NoNulls(BaseModel):
    _non_nullable: ClassVar[tuple] = ()

    @model_validator(mode="after")
    def _reject_nulls(self):
        for f in self._non_nullable:
            if f in self.model_fields_set and getattr(self, f) is None:
                raise ValueError(f"{f} cannot be null")
        return self


class TaskUpdate(_NoNulls):
    _non_nullable: ClassVar[tuple] = (
        "title",
        "effort_hours",
        "start_date",
        "end_date",
        "fixed_variable",
        "order",
        "status",
        "is_expanded",
    )
    title: Optional[str] = Field(None, max_length=500)
    effort_hours: Optional[float] = Field(None, ge=0, le=100000)
    start_date: Optional[date_type] = None
    end_date: Optional[date_type] = None
    assignee_id: Optional[int] = None
    status: Optional[Literal["TODO", "IN_PROGRESS", "DONE"]] = None
    fixed_variable: Optional[Literal["effort", "time", "resource"]] = None
    parent_task_id: Optional[int] = None
    is_expanded: Optional[int] = Field(None, ge=0, le=1)
    order: Optional[int] = Field(None, ge=0)

    @model_validator(mode="after")
    def _title_not_blank(self):
        if "title" in self.model_fields_set and self.title is not None and not self.title.strip():
            raise ValueError("title cannot be empty")
        return self


class ResourceUpdate(_NoNulls):
    _non_nullable: ClassVar[tuple] = ("name", "capacity_per_week", "working_days_per_week", "unproductivity_factor")
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    capacity_per_week: Optional[float] = Field(None, ge=0, le=168)
    working_days_per_week: Optional[int] = Field(None, ge=1, le=7)
    unproductivity_factor: Optional[float] = Field(None, ge=0, lt=1)


class ProjectUpdate(_NoNulls):
    _non_nullable: ClassVar[tuple] = ("name", "max_legal_daily_hours", "default_task_effort", "default_task_duration_days")
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    deadline: Optional[date_type] = None
    max_legal_daily_hours: Optional[float] = Field(None, gt=0, le=24)
    default_task_effort: Optional[float] = Field(None, ge=0)
    default_task_duration_days: Optional[int] = Field(None, ge=1)


class ReorderItem(BaseModel):
    id: int
    order: int = Field(ge=0)


# --- Project Endpoints ---

@app.get("/projects")
def get_projects(db: Session = Depends(get_db)):
    return [serialize_project(p) for p in db.query(models.Project).order_by(models.Project.id).all()]


@app.post("/projects")
def create_project(
    name: str = Query(..., min_length=1, max_length=200),
    source: Literal["local", "jira", "asana"] = "local",
    db: Session = Depends(get_db),
):
    if not name.strip():
        raise HTTPException(status_code=422, detail="Project name cannot be empty.")
    new_p = models.Project(name=name.strip(), source=source)
    db.add(new_p)
    db.commit()
    db.refresh(new_p)
    return serialize_project(new_p)


@app.put("/projects/{project_id}")
def update_project(project_id: int, updates: ProjectUpdate, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    for key, value in updates.model_dump(exclude_unset=True).items():
        if key == "deadline" and value is not None:
            value = _to_dt(value)
        if key == "name":
            value = value.strip()
            if not value:
                raise HTTPException(status_code=422, detail="Project name cannot be empty.")
        setattr(project, key, value)
    db.commit()
    db.refresh(project)
    return serialize_project(project)


@app.delete("/projects/{project_id}")
def delete_project(project_id: int, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    task_ids = [t.id for t in db.query(models.Task.id).filter(models.Task.project_id == project_id).all()]
    if task_ids:
        db.execute(
            delete(models.task_dependencies).where(
                (models.task_dependencies.c.predecessor_id.in_(task_ids))
                | (models.task_dependencies.c.successor_id.in_(task_ids))
            )
        )
        db.query(models.Task).filter(models.Task.project_id == project_id).update(
            {"parent_task_id": None, "predecessor_id": None}, synchronize_session=False
        )
        db.execute(delete(models.Task).where(models.Task.project_id == project_id))
    db.execute(delete(models.Resource).where(models.Resource.project_id == project_id))
    db.delete(project)
    db.commit()
    return {"status": "deleted"}


@app.get("/projects/{project_id}/export")
def export_project(project_id: int, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    resources = db.query(models.Resource).filter(models.Resource.project_id == project_id).order_by(models.Resource.id).all()
    tasks = db.query(models.Task).filter(models.Task.project_id == project_id).order_by(models.Task.order, models.Task.id).all()
    task_ids = [t.id for t in tasks]
    dep_rows = []
    if task_ids:
        dep_rows = db.execute(
            models.task_dependencies.select().where(models.task_dependencies.c.successor_id.in_(task_ids))
        ).fetchall()
    return {
        "version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "project": serialize_project(project),
        "resources": [serialize_resource(r) for r in resources],
        "tasks": [serialize_task_basic(t) for t in tasks],
        "dependencies": [
            {
                "predecessor_id": d.predecessor_id,
                "successor_id": d.successor_id,
                "is_enforced": 1 if d.is_enforced is None or d.is_enforced else 0,
            }
            for d in dep_rows
        ],
    }


@app.post("/projects/import")
def import_project(payload: dict, db: Session = Depends(get_db)):
    proj_data = payload.get("project") if isinstance(payload, dict) else None
    if not isinstance(proj_data, dict):
        raise HTTPException(status_code=400, detail="Invalid backup file: missing 'project' section.")
    raw_name = (proj_data.get("name") or "Imported Project").strip()
    source = proj_data.get("source") if proj_data.get("source") in ("local", "jira", "asana") else "local"
    deadline_str = proj_data.get("deadline")
    deadline_dt = None
    if deadline_str:
        try:
            deadline_dt = _to_dt(date_type.fromisoformat(str(deadline_str)[:10]))
        except ValueError:
            deadline_dt = None

    def _float(val, default: float) -> float:
        if val is None or val == "":
            return default
        try:
            return float(val)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"Invalid numeric value in backup file: {val!r}")

    def _int(val, default: int) -> int:
        if val is None or val == "":
            return default
        try:
            return int(val)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"Invalid integer value in backup file: {val!r}")

    new_proj = models.Project(
        name=raw_name[:200] or "Imported Project",
        source=source,
        deadline=deadline_dt,
        max_legal_daily_hours=max(0.5, min(24.0, _float(proj_data.get("max_legal_daily_hours"), 10.0))),
        default_task_effort=max(0.0, _float(proj_data.get("default_task_effort"), 20.0)),
        default_task_duration_days=max(1, _int(proj_data.get("default_task_duration_days"), 10)),
    )
    db.add(new_proj)
    db.flush()

    res_id_map: dict[int, int] = {}
    for r in payload.get("resources") or []:
        if not isinstance(r, dict):
            continue
        r_name = (r.get("name") or "Team Member").strip()[:200] or "Team Member"
        new_r = models.Resource(
            project_id=new_proj.id,
            name=r_name,
            source=r.get("source") or "local",
            external_id=r.get("external_id"),
            capacity_per_week=max(0.0, min(168.0, _float(r.get("capacity_per_week"), 40.0))),
            working_days_per_week=max(1, min(7, _int(r.get("working_days_per_week"), 5))),
            unproductivity_factor=max(0.0, min(0.95, _float(r.get("unproductivity_factor"), 0.05))),
        )
        db.add(new_r)
        db.flush()
        if r.get("id") is not None:
            res_id_map[_int(r["id"], 0)] = new_r.id

    task_id_map: dict[int, models.Task] = {}
    raw_tasks = [t for t in (payload.get("tasks") or []) if isinstance(t, dict)]
    for idx, t in enumerate(raw_tasks):
        try:
            s_dt = _to_dt(date_type.fromisoformat(str(t.get("start_date"))[:10]))
            e_dt = _to_dt(date_type.fromisoformat(str(t.get("end_date"))[:10]))
        except (TypeError, ValueError):
            s_dt = _to_dt(date_type.today())
            e_dt = s_dt + timedelta(days=10)
        if e_dt < s_dt:
            e_dt = s_dt
        old_assignee = t.get("assignee_id")
        mapped_assignee = (
            res_id_map.get(_int(old_assignee, -1))
            if old_assignee is not None and _int(old_assignee, -1) in res_id_map
            else None
        )
        fv = t.get("fixed_variable") if t.get("fixed_variable") in ("effort", "time") else "effort"
        st = t.get("status") if t.get("status") in ("TODO", "IN_PROGRESS", "DONE") else "TODO"
        new_t = models.Task(
            project_id=new_proj.id,
            title=(t.get("title") or "Untitled Task").strip()[:500] or "Untitled Task",
            effort_hours=max(0.0, _float(t.get("effort_hours"), 0.0)),
            start_date=s_dt,
            end_date=e_dt,
            assignee_id=mapped_assignee,
            status=st,
            fixed_variable=fv,
            is_expanded=0 if t.get("is_expanded") == 0 else 1,
            order=max(0, _int(t.get("order"), idx)),
            source=t.get("source") or "local",
        )
        db.add(new_t)
        db.flush()
        if t.get("id") is not None:
            task_id_map[_int(t["id"], 0)] = new_t

    # Second pass: wire parent_task_id (skipping self-links or hierarchy cycles)
    wired_parents: dict[int, Optional[int]] = {t.id: None for t in task_id_map.values()}
    for t in raw_tasks:
        old_id = t.get("id")
        old_parent = t.get("parent_task_id")
        if old_id is not None and old_parent is not None:
            child_obj = task_id_map.get(_int(old_id, -1))
            parent_obj = task_id_map.get(_int(old_parent, -1))
            if child_obj and parent_obj and child_obj.id != parent_obj.id:
                # Check that parent_obj is not already a descendant of child_obj
                cur = parent_obj.id
                creates_cycle = False
                seen_p = set()
                while cur is not None and cur not in seen_p:
                    if cur == child_obj.id:
                        creates_cycle = True
                        break
                    seen_p.add(cur)
                    cur = wired_parents.get(cur)
                if not creates_cycle:
                    child_obj.parent_task_id = parent_obj.id
                    wired_parents[child_obj.id] = parent_obj.id
    db.flush()

    # Third pass: wire dependencies (skipping any invalid/cycle links)
    parent_map = {t.id: t.parent_task_id for t in task_id_map.values()}
    added_pairs: list[tuple[int, int]] = []
    for d in payload.get("dependencies") or []:
        if not isinstance(d, dict):
            continue
        p_old, s_old = d.get("predecessor_id"), d.get("successor_id")
        if p_old is None or s_old is None:
            continue
        p_obj = task_id_map.get(_int(p_old, -1))
        s_obj = task_id_map.get(_int(s_old, -1))
        if not p_obj or not s_obj:
            continue
        if (p_obj.id, s_obj.id) in added_pairs:
            continue
        if engine.has_dependency_loop(s_obj.id, p_obj.id, added_pairs, parent_map):
            continue
        enforced = 0 if d.get("is_enforced") == 0 else 1
        db.execute(
            insert(models.task_dependencies).values(
                predecessor_id=p_obj.id, successor_id=s_obj.id, is_enforced=enforced
            )
        )
        added_pairs.append((p_obj.id, s_obj.id))

    db.commit()
    db.refresh(new_proj)
    return serialize_project(new_proj)


# --- Task Endpoints ---

@app.get("/projects/{project_id}/tasks")
def get_project_tasks(project_id: int, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    tasks = (
        db.query(models.Task)
        .filter(models.Task.project_id == project_id)
        .order_by(models.Task.order, models.Task.start_date)
        .all()
    )
    resources = db.query(models.Resource).filter(models.Resource.project_id == project_id).all()
    res_map = {r.id: r for r in resources}
    task_map = {t.id: t for t in tasks}

    ids = [t.id for t in tasks]
    dep_rows = []
    if ids:
        dep_rows = db.execute(
            models.task_dependencies.select().where(models.task_dependencies.c.successor_id.in_(ids))
        ).fetchall()
    dep_list = [
        {
            "predecessor_id": d.predecessor_id,
            "successor_id": d.successor_id,
            "is_enforced": 1 if d.is_enforced is None or d.is_enforced else 0,
        }
        for d in dep_rows
    ]

    # Roll up parents + shift enforced successors, then PERSIST so DB, Jira push and UI agree.
    parent_ids = engine.apply_schedule(tasks, dep_list)
    db.commit()

    critical_ids = engine.find_critical_path(tasks, dep_list, parent_ids)
    allocations, unfinished = engine.allocate_daily(tasks, resources, dep_list, parent_ids)

    result = []
    for task in tasks:
        is_parent = task.id in parent_ids
        res = res_map.get(task.assignee_id)

        reasons = []
        if is_parent:
            stress, illegal = 0.0, False  # parents only aggregate their children
        else:
            stress, illegal = engine.calculate_task_stress(task, res, project)
            if illegal:
                reasons.append("Over capacity / legal limit")

        deps_out = []
        link_violation = False
        for d in dep_list:
            if d["successor_id"] != task.id:
                continue
            violated = engine.dependency_violated(task_map.get(d["predecessor_id"]), task)
            link_violation = link_violation or violated
            deps_out.append({**d, "is_violation": violated})
        if link_violation:
            reasons.append("Link violation")
        if task.id in unfinished:
            reasons.append("Not enough capacity to finish the effort")

        result.append({
            "id": task.id,
            "title": task.title,
            "effort_hours": task.effort_hours or 0.0,
            "start_date": _iso(task.start_date),
            "end_date": _iso(task.end_date),
            "stress": stress,
            "is_illegal": bool(illegal or link_violation or task.id in unfinished),
            "illegal_reason": "; ".join(reasons) if reasons else None,
            "source": task.source,
            "assignee_id": task.assignee_id,
            "status": task.status or "TODO",
            "fixed_variable": task.fixed_variable,
            "parent_task_id": task.parent_task_id,
            "is_parent": is_parent,
            "is_expanded": 0 if task.is_expanded == 0 else 1,
            "order": task.order,
            "is_critical": task.id in critical_ids,
            "dependencies": deps_out,
            "daily_allocations": {} if is_parent else allocations.get(task.id, {}),
        })
    return result


@app.put("/projects/{project_id}/tasks/reorder")
def reorder_tasks(project_id: int, items: List[ReorderItem], db: Session = Depends(get_db)):
    _get_project_or_404(db, project_id)
    by_id = {t.id: t for t in db.query(models.Task).filter(models.Task.project_id == project_id).all()}
    for item in items:
        task = by_id.get(item.id)
        if not task:
            raise HTTPException(status_code=404, detail=f"Task {item.id} not found in project")
        task.order = item.order
    db.commit()
    return {"status": "reordered", "count": len(items)}


# NOTE: must be declared BEFORE /tasks/{task_id}, otherwise "bulk-reassign" is parsed as a task id (422).
@app.put("/tasks/bulk-reassign")
def bulk_reassign_tasks(from_res_id: int, to_res_id: int, db: Session = Depends(get_db)):
    src = db.query(models.Resource).filter(models.Resource.id == from_res_id).first()
    dst = db.query(models.Resource).filter(models.Resource.id == to_res_id).first()
    if not src or not dst:
        raise HTTPException(status_code=404, detail="Resource not found")
    if src.project_id != dst.project_id:
        raise HTTPException(status_code=400, detail="Resources belong to different projects.")
    tasks_to_update = db.query(models.Task).filter(models.Task.assignee_id == from_res_id).all()
    for task in tasks_to_update:
        task.assignee_id = to_res_id
    db.commit()
    return {"count": len(tasks_to_update)}


def _is_descendant(db: Session, ancestor_id: int, node_id: Optional[int]) -> bool:
    """True if node_id is ancestor_id or lives somewhere below it."""
    seen = set()
    while node_id is not None and node_id not in seen:
        if node_id == ancestor_id:
            return True
        seen.add(node_id)
        node = db.query(models.Task.parent_task_id).filter(models.Task.id == node_id).first()
        node_id = node[0] if node else None
    return False


@app.put("/tasks/{task_id}")
def update_task(task_id: int, updates: TaskUpdate, db: Session = Depends(get_db)):
    task = _get_task_or_404(db, task_id)
    data = updates.model_dump(exclude_unset=True)

    if data.get("parent_task_id") is not None:
        parent = db.query(models.Task).filter(models.Task.id == data["parent_task_id"]).first()
        if not parent or parent.project_id != task.project_id:
            raise HTTPException(status_code=400, detail="Parent task not found in this project.")
        if _is_descendant(db, task_id, parent.id):
            raise HTTPException(status_code=400, detail="Cannot nest a task inside itself or its own descendant.")

    if data.get("assignee_id") is not None:
        res = db.query(models.Resource).filter(models.Resource.id == data["assignee_id"]).first()
        if not res or (res.project_id is not None and res.project_id != task.project_id):
            raise HTTPException(status_code=400, detail="Assignee not found in this project.")

    for key, value in data.items():
        if key in ("start_date", "end_date"):
            value = _to_dt(value)
        elif key == "title":
            value = value.strip()
        setattr(task, key, value)

    if task.start_date and task.end_date and task.end_date < task.start_date:
        db.rollback()
        raise HTTPException(status_code=422, detail="End date must be on or after the start date.")

    if "parent_task_id" in data and task.parent_task_id is not None:
        # Remove any dependency link between the moved subtree and its new ancestors
        proj_tasks = db.query(models.Task.id, models.Task.parent_task_id).filter(
            models.Task.project_id == task.project_id
        ).all()
        p_map = {tid: pid for tid, pid in proj_tasks}
        p_map[task.id] = task.parent_task_id
        ancestors = set()
        cur = task.parent_task_id
        while cur is not None and cur not in ancestors:
            ancestors.add(cur)
            cur = p_map.get(cur)
        kids: dict[int, list[int]] = {}
        for tid, pid in p_map.items():
            if pid is not None:
                kids.setdefault(pid, []).append(tid)
        sub = set()
        stack = [task.id]
        while stack:
            n = stack.pop()
            if n not in sub:
                sub.add(n)
                stack.extend(kids.get(n, ()))
        if ancestors and sub:
            db.execute(
                delete(models.task_dependencies).where(
                    ((models.task_dependencies.c.predecessor_id.in_(ancestors)) & (models.task_dependencies.c.successor_id.in_(sub)))
                    | ((models.task_dependencies.c.predecessor_id.in_(sub)) & (models.task_dependencies.c.successor_id.in_(ancestors)))
                )
            )

        # Reject reparenting if remaining dependencies would now form an indirect cycle through the new hierarchy
        proj_task_ids = list(p_map.keys())
        rem_deps = db.execute(
            models.task_dependencies.select().where(
                models.task_dependencies.c.predecessor_id.in_(proj_task_ids),
                models.task_dependencies.c.successor_id.in_(proj_task_ids),
            )
        ).fetchall()
        rem_pairs = [(d.predecessor_id, d.successor_id) for d in rem_deps]
        for idx, (pred_id, succ_id) in enumerate(rem_pairs):
            other_pairs = rem_pairs[:idx] + rem_pairs[idx + 1:]
            if engine.has_dependency_loop(succ_id, pred_id, other_pairs, p_map):
                db.rollback()
                raise HTTPException(
                    status_code=400,
                    detail="Cannot nest task here because existing dependencies would form a circular dependency.",
                )

    db.commit()
    return serialize_task_basic(task)


@app.post("/tasks/{succ_id}/dependencies/{pred_id}")
def add_dependency(succ_id: int, pred_id: int, enforced: int = Query(1, ge=0, le=1), db: Session = Depends(get_db)):
    if succ_id == pred_id:
        raise HTTPException(status_code=400, detail="A task cannot be its own predecessor.")
    succ = _get_task_or_404(db, succ_id)
    pred = _get_task_or_404(db, pred_id)
    if succ.project_id != pred.project_id:
        raise HTTPException(status_code=400, detail="Tasks belong to different projects.")
    if _is_descendant(db, succ_id, pred_id) or _is_descendant(db, pred_id, succ_id):
        raise HTTPException(status_code=400, detail="Cannot link a parent task with its own sub-task.")

    all_deps = db.execute(models.task_dependencies.select()).fetchall()
    if any(d.predecessor_id == pred_id and d.successor_id == succ_id for d in all_deps):
        # idempotent: just refresh the enforcement flag
        db.execute(
            update(models.task_dependencies)
            .where(models.task_dependencies.c.predecessor_id == pred_id,
                   models.task_dependencies.c.successor_id == succ_id)
            .values(is_enforced=enforced)
        )
        db.commit()
        return {"status": "already linked"}

    proj_tasks = db.query(models.Task.id, models.Task.parent_task_id).filter(
        models.Task.project_id == succ.project_id
    ).all()
    parent_map = {tid: pid for tid, pid in proj_tasks}
    dep_pairs = [(d.predecessor_id, d.successor_id) for d in all_deps]
    if engine.has_dependency_loop(succ_id, pred_id, dep_pairs, parent_map):
        raise HTTPException(status_code=400, detail="Circular dependency detected.")

    db.execute(insert(models.task_dependencies).values(predecessor_id=pred_id, successor_id=succ_id, is_enforced=enforced))
    db.commit()
    return {"status": "linked"}


@app.delete("/tasks/{succ_id}/dependencies/{pred_id}")
def remove_dependency(succ_id: int, pred_id: int, db: Session = Depends(get_db)):
    db.execute(delete(models.task_dependencies).where(
        models.task_dependencies.c.predecessor_id == pred_id,
        models.task_dependencies.c.successor_id == succ_id,
    ))
    db.commit()
    return {"status": "unlinked"}


@app.put("/tasks/{succ_id}/dependencies/{pred_id}")
def update_dependency(succ_id: int, pred_id: int, enforced: int = Query(..., ge=0, le=1), db: Session = Depends(get_db)):
    db.execute(
        update(models.task_dependencies)
        .where(models.task_dependencies.c.predecessor_id == pred_id,
               models.task_dependencies.c.successor_id == succ_id)
        .values(is_enforced=enforced)
    )
    db.commit()
    return {"status": "updated"}


@app.post("/projects/{project_id}/tasks")
def create_task(
    project_id: int,
    title: str = Query(..., min_length=1, max_length=500),
    effort: float = Query(..., ge=0, le=100000),
    start: date_type = Query(...),
    end: date_type = Query(...),
    parent_task_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
):
    _get_project_or_404(db, project_id)
    if end < start:
        raise HTTPException(status_code=422, detail="End date must be on or after the start date.")
    if not title.strip():
        raise HTTPException(status_code=422, detail="Title cannot be empty.")
    if parent_task_id is not None:
        parent = db.query(models.Task).filter(models.Task.id == parent_task_id).first()
        if not parent or parent.project_id != project_id:
            raise HTTPException(status_code=400, detail="Parent task not found in this project.")
    max_order = db.query(func.max(models.Task.order)).filter(models.Task.project_id == project_id).scalar()
    new_task = models.Task(
        project_id=project_id,
        parent_task_id=parent_task_id,
        title=title.strip(),
        effort_hours=effort,
        start_date=_to_dt(start),
        end_date=_to_dt(end),
        status="TODO",
        fixed_variable="effort",
        is_expanded=1,
        order=(max_order if max_order is not None else -1) + 1,
    )
    db.add(new_task)
    db.commit()
    db.refresh(new_task)
    return serialize_task_basic(new_task)


@app.delete("/tasks/{task_id}")
def delete_task(task_id: int, db: Session = Depends(get_db)):
    task = _get_task_or_404(db, task_id)
    # Children move up one level (kept, not deleted); dependency rows and legacy links are cleaned up.
    db.query(models.Task).filter(models.Task.parent_task_id == task_id).update(
        {"parent_task_id": task.parent_task_id}, synchronize_session=False)
    db.query(models.Task).filter(models.Task.predecessor_id == task_id).update(
        {"predecessor_id": None}, synchronize_session=False)
    db.execute(delete(models.task_dependencies).where(
        (models.task_dependencies.c.predecessor_id == task_id) | (models.task_dependencies.c.successor_id == task_id)))
    db.execute(delete(models.Task).where(models.Task.id == task_id))
    db.commit()
    return {"status": "deleted"}


# --- Resource Endpoints ---

@app.get("/projects/{project_id}/resources")
def get_project_resources(project_id: int, db: Session = Depends(get_db)):
    rows = db.query(models.Resource).filter(models.Resource.project_id == project_id).order_by(models.Resource.id).all()
    return [serialize_resource(r) for r in rows]


@app.post("/projects/{project_id}/resources")
def create_project_resource(
    project_id: int,
    name: str = Query(..., min_length=1, max_length=200),
    capacity: float = Query(40.0, ge=0, le=168),
    days: int = Query(5, ge=1, le=7),
    db: Session = Depends(get_db),
):
    _get_project_or_404(db, project_id)
    name = name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Name cannot be empty.")
    existing = db.query(models.Resource).filter(
        models.Resource.project_id == project_id, models.Resource.name == name).first()
    if existing:
        raise HTTPException(status_code=400, detail="Name already exists")
    new_res = models.Resource(project_id=project_id, name=name, capacity_per_week=capacity,
                              working_days_per_week=days, source="local")
    db.add(new_res)
    db.commit()
    db.refresh(new_res)
    return serialize_resource(new_res)


@app.put("/resources/{res_id}")
def update_resource(res_id: int, updates: ResourceUpdate, db: Session = Depends(get_db)):
    res = db.query(models.Resource).filter(models.Resource.id == res_id).first()
    if not res:
        raise HTTPException(status_code=404, detail="Resource not found")
    data = updates.model_dump(exclude_unset=True)
    if "name" in data:
        data["name"] = data["name"].strip()
        if not data["name"]:
            raise HTTPException(status_code=422, detail="Name cannot be empty.")
        existing = db.query(models.Resource).filter(
            models.Resource.project_id == res.project_id,
            models.Resource.name == data["name"],
            models.Resource.id != res_id).first()
        if existing:
            raise HTTPException(status_code=400, detail="Name already exists")
    for key, value in data.items():
        setattr(res, key, value)
    db.commit()
    db.refresh(res)
    return serialize_resource(res)


@app.delete("/resources/{res_id}")
def delete_resource(res_id: int, db: Session = Depends(get_db)):
    res = db.query(models.Resource).filter(models.Resource.id == res_id).first()
    if not res:
        raise HTTPException(status_code=404, detail="Resource not found")
    if db.query(models.Task).filter(models.Task.assignee_id == res_id).first():
        raise HTTPException(status_code=400, detail="Reassign tasks first.")  # frontend matches this text
    db.delete(res)
    db.commit()
    return {"status": "deleted"}


# --- Jira Integration Endpoints ---

_JIRA_KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
_DEFAULT_SP_FIELD = "customfield_10016"
_DEFAULT_HOURS_PER_SP = 8.0


def _mask_config(config: Optional[dict]) -> dict:
    cfg = dict(config or {})
    cfg["has_token"] = bool(cfg.get("api_token"))
    cfg["api_token"] = ""  # the token never leaves the server
    return cfg


def _clean_jira_url(url: Optional[str]) -> str:
    url = (url or "").strip().rstrip("/")
    if not url.lower().startswith(("https://", "http://")):
        raise HTTPException(status_code=400, detail="Jira URL must start with https://")
    return url


def _jira_error(resp: requests.Response, what: str) -> HTTPException:
    return HTTPException(status_code=502, detail=f"{what} (Jira HTTP {resp.status_code}): {resp.text[:300]}")


def _project_jira_config(project: models.Project) -> dict:
    config = project.connection_config
    if not config:
        raise HTTPException(status_code=400, detail="Project not configured for Jira sync.")
    return config


@app.get("/projects/{project_id}/jira-config")
def get_project_jira_config(project_id: int, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    return _mask_config(project.connection_config)


@app.put("/projects/{project_id}/jira-config")
def update_project_jira_config(project_id: int, config: dict, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    old = project.connection_config or {}
    new = {k: v for k, v in config.items() if k != "has_token"}
    if not new.get("api_token"):
        new["api_token"] = old.get("api_token", "")  # blank = keep the stored token
    if new.get("jira_url"):
        new["jira_url"] = _clean_jira_url(new["jira_url"])
    key = new.get("jira_project_key")
    if key and not _JIRA_KEY_RE.match(key):
        raise HTTPException(status_code=400, detail="Invalid Jira project key.")
    project.connection_config = new  # assign a new dict so the JSON change is detected
    db.commit()
    return _mask_config(new)


@app.post("/projects/{project_id}/jira-test")
def test_jira_connection(project_id: int, config: dict, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    stored = project.connection_config or {}
    url = _clean_jira_url(config.get("jira_url")) if config.get("jira_url") else ""
    email = config.get("username")
    token = config.get("api_token") or stored.get("api_token")
    if not url or not email or not token:
        raise HTTPException(status_code=400, detail="Missing required configuration fields.")
    try:
        resp = requests.get(f"{url}/rest/api/3/myself", auth=(email, token), timeout=10)
    except requests.RequestException as e:
        raise HTTPException(status_code=502, detail=f"Failed to connect: {e}")
    if resp.status_code != 200:
        raise _jira_error(resp, "Jira authentication failed")
    return {"status": "success", "user": resp.json().get("displayName")}


@app.post("/projects/{project_id}/jira-pull")
def pull_jira_issues(project_id: int, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    config = _project_jira_config(project)
    url = _clean_jira_url(config.get("jira_url"))
    email, token = config.get("username"), config.get("api_token")
    project_key = config.get("jira_project_key")
    if not email or not token or not project_key:
        raise HTTPException(status_code=400, detail="Incomplete Jira configuration.")
    if not _JIRA_KEY_RE.match(project_key):
        raise HTTPException(status_code=400, detail="Invalid Jira project key.")

    effort_field = config.get("effort_field", "Original Estimate")
    sp_field = config.get("story_points_field") or _DEFAULT_SP_FIELD
    try:
        hours_per_sp = float(config.get("hours_per_story_point") or _DEFAULT_HOURS_PER_SP)
    except (TypeError, ValueError):
        hours_per_sp = _DEFAULT_HOURS_PER_SP
    prefer_name = config.get("assignee_field") == "Display Name"

    try:
        issues = []
        page_token = None
        for _ in range(100):  # hard stop: 10 000 issues
            params = {
                "jql": f"project = '{project_key}'",
                "maxResults": 100,
                "fields": f"summary,timeoriginalestimate,{sp_field},assignee,duedate,status",
            }
            if page_token:
                params["nextPageToken"] = page_token
            resp = requests.get(f"{url}/rest/api/3/search/jql", auth=(email, token), params=params, timeout=20)
            if resp.status_code != 200:
                raise _jira_error(resp, "Jira query failed")
            data = resp.json()
            issues.extend(data.get("issues", []))
            page_token = data.get("nextPageToken")
            if not page_token or data.get("isLast"):
                break

        local_resources = db.query(models.Resource).filter(models.Resource.project_id == project_id).all()
        res_id_map = {r.external_id: r for r in local_resources if r.external_id}
        res_name_map = {r.name.lower(): r for r in local_resources}
        task_map = {t.external_id: t for t in
                    db.query(models.Task).filter(models.Task.project_id == project_id).all() if t.external_id}
        next_order = (db.query(func.max(models.Task.order))
                      .filter(models.Task.project_id == project_id).scalar())
        next_order = (next_order if next_order is not None else -1) + 1

        pulled = 0
        for issue in issues:
            key = issue["key"]
            fields = issue.get("fields", {})
            summary = fields.get("summary") or "No Title"

            effort = None  # None = Jira has no value -> never overwrite local effort with 0
            if effort_field == "Original Estimate":
                est = fields.get("timeoriginalestimate")
                if est:
                    effort = float(est) / 3600.0
            else:
                sp = fields.get(sp_field)
                if sp:
                    effort = float(sp) * hours_per_sp

            assignee_id = None
            assignee = fields.get("assignee")
            if assignee:
                ext_id = assignee.get("accountId")
                disp = assignee.get("displayName") or "Jira User"
                by_id, by_name = res_id_map.get(ext_id), res_name_map.get(disp.lower())
                res = (by_name or by_id) if prefer_name else (by_id or by_name)
                if not res:
                    res = models.Resource(
                        project_id=project_id, name=disp, external_id=ext_id, source="jira",
                        capacity_per_week=40.0, working_days_per_week=5, unproductivity_factor=0.05)
                    db.add(res)
                    db.flush()
                    res_name_map[disp.lower()] = res
                elif not res.external_id and ext_id:
                    res.external_id = ext_id
                if ext_id:
                    res_id_map[ext_id] = res
                assignee_id = res.id

            due = fields.get("duedate")
            default_days = project.default_task_duration_days or 10
            if due:
                end_dt = datetime.strptime(due, "%Y-%m-%d")
                start_dt = end_dt - timedelta(days=default_days)
            else:
                start_dt = _to_dt(date_type.today())
                end_dt = start_dt + timedelta(days=default_days)

            jira_status = fields.get("status") or {}
            cat_key = ((jira_status.get("statusCategory") or {}).get("key") or "").lower()
            st_name = (jira_status.get("name") or "").lower()
            if cat_key == "done" or "done" in st_name or "closed" in st_name or "resolved" in st_name:
                mapped_status = "DONE"
            elif cat_key == "indeterminate" or "progress" in st_name:
                mapped_status = "IN_PROGRESS"
            else:
                mapped_status = "TODO"

            t = task_map.get(key)
            if t:
                t.title = summary
                t.status = mapped_status
                if effort is not None:
                    t.effort_hours = effort
                if assignee_id:
                    t.assignee_id = assignee_id
                if not t.start_date:
                    t.start_date = start_dt
                if not t.end_date:
                    t.end_date = end_dt
            else:
                t = models.Task(
                    project_id=project_id, title=summary, effort_hours=effort or 0.0,
                    start_date=start_dt, end_date=end_dt, status=mapped_status, fixed_variable="effort",
                    order=next_order, source="jira", external_id=key, assignee_id=assignee_id)
                next_order += 1
                db.add(t)
                task_map[key] = t
            pulled += 1

        db.commit()  # single commit: a failure half-way leaves nothing partially synced
        return {"status": "success", "pulled_count": pulled}
    except HTTPException:
        db.rollback()
        raise
    except requests.RequestException as e:
        db.rollback()
        raise HTTPException(status_code=502, detail=f"Could not reach Jira: {e}")
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Jira sync failed: {e}")


@app.post("/projects/{project_id}/jira-push")
def push_jira_issues(project_id: int, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    config = _project_jira_config(project)
    url = _clean_jira_url(config.get("jira_url"))
    email, token = config.get("username"), config.get("api_token")
    if not email or not token:
        raise HTTPException(status_code=400, detail="Incomplete Jira configuration.")

    local_tasks = db.query(models.Task).filter(
        models.Task.project_id == project_id,
        models.Task.source == "jira",
        models.Task.external_id.isnot(None),
    ).all()

    effort_field = config.get("effort_field", "Original Estimate")
    sp_field = config.get("story_points_field") or _DEFAULT_SP_FIELD
    try:
        hours_per_sp = float(config.get("hours_per_story_point") or _DEFAULT_HOURS_PER_SP)
    except (TypeError, ValueError):
        hours_per_sp = _DEFAULT_HOURS_PER_SP
    if hours_per_sp <= 0:
        hours_per_sp = _DEFAULT_HOURS_PER_SP

    success_count, fail_count, errors = 0, 0, []
    for task in local_tasks:
        fields = {}
        if task.end_date:  # never send a null due date (it would CLEAR it in Jira)
            fields["duedate"] = task.end_date.date().isoformat()
        if task.effort_hours:
            if effort_field == "Story Points":
                fields[sp_field] = round(task.effort_hours / hours_per_sp, 2)
            else:
                fields["timetracking"] = {"originalEstimate": f"{round(task.effort_hours * 60)}m"}  # no truncation
        if not fields:
            continue
        try:
            resp = requests.put(f"{url}/rest/api/3/issue/{task.external_id}",
                                auth=(email, token), json={"fields": fields}, timeout=10)
            if resp.status_code in (200, 204):
                success_count += 1
            else:
                fail_count += 1
                errors.append(f"{task.external_id}: HTTP {resp.status_code} - {resp.text[:200]}")
        except requests.RequestException as e:
            fail_count += 1
            errors.append(f"{task.external_id}: {e}")

    return {"status": "completed", "success_count": success_count, "fail_count": fail_count, "errors": errors}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)

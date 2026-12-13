import os
import sys
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

# Ensure backend directory is on sys.path and use an isolated test database
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_triangle.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file}")

    # Re-create engine and bind to main/database for isolated test runs
    from sqlalchemy import create_engine, event
    from sqlalchemy.orm import sessionmaker
    import database
    import main
    import migrations
    import models

    test_engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})

    @event.listens_for(test_engine, "connect")
    def _fk(dbapi_conn, _rec):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()

    TestingSession = sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=test_engine)
    models.Base.metadata.create_all(bind=test_engine)
    migrations.migrate(test_engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    main.app.dependency_overrides[database.get_db] = override_get_db
    with TestClient(main.app, base_url="http://127.0.0.1:8000") as c:
        yield c
    main.app.dependency_overrides.clear()


# --- Engine unit tests ---

def test_working_days_6_and_7_day_weeks():
    import engine
    import models

    res5 = models.Resource(capacity_per_week=40.0, working_days_per_week=5, unproductivity_factor=0.0)
    res6 = models.Resource(capacity_per_week=48.0, working_days_per_week=6, unproductivity_factor=0.0)
    res7 = models.Resource(capacity_per_week=56.0, working_days_per_week=7, unproductivity_factor=0.0)

    # Mon 2026-11-02 to Sun 2026-11-08 (1 full week)
    start = datetime(2026, 11, 2)
    end = datetime(2026, 11, 8)
    assert engine.get_working_days_in_range(start, end, res5) == 5
    assert engine.get_working_days_in_range(start, end, res6) == 6
    assert engine.get_working_days_in_range(start, end, res7) == 7


def test_dependency_loop_detection():
    import engine

    deps = [(1, 2), (2, 3)]
    assert engine.has_dependency_loop(1, 3, deps) is True
    assert engine.has_dependency_loop(4, 3, deps) is False
    assert engine.has_dependency_loop(1, 1, deps) is True


# --- API & data-integrity tests ---

def test_null_numeric_and_date_fields_rejected(client):
    p = client.post("/projects", params={"name": "TestProj", "source": "local"}).json()
    pid = p["id"]
    res = client.post(f"/projects/{pid}/resources", params={"name": "Alice", "capacity": 40, "days": 5}).json()
    task = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Task A", "effort": 16, "start": "2026-11-02", "end": "2026-11-06"},
    ).json()

    # B3: null effort_hours must be rejected with 422
    r1 = client.put(f"/tasks/{task['id']}", json={"effort_hours": None})
    assert r1.status_code == 422

    # B4: null or empty start_date must be rejected with 422
    r2 = client.put(f"/tasks/{task['id']}", json={"start_date": None})
    assert r2.status_code == 422
    r3 = client.put(f"/tasks/{task['id']}", json={"start_date": ""})
    assert r3.status_code == 422

    # B3: null capacity on resource must be rejected with 422
    r4 = client.put(f"/resources/{res['id']}", json={"capacity_per_week": None})
    assert r4.status_code == 422

    # Project still loads cleanly
    tasks_resp = client.get(f"/projects/{pid}/tasks")
    assert tasks_resp.status_code == 200
    assert len(tasks_resp.json()) == 1


def test_unnest_to_root_and_parent_capacity_not_double_counted(client):
    p = client.post("/projects", params={"name": "Hierarchy", "source": "local"}).json()
    pid = p["id"]
    res = client.post(f"/projects/{pid}/resources", params={"name": "Bob", "capacity": 40, "days": 5}).json()

    parent = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Parent", "effort": 20, "start": "2026-11-02", "end": "2026-11-06"},
    ).json()
    child = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Child", "effort": 20, "start": "2026-11-02", "end": "2026-11-06"},
    ).json()

    client.put(f"/tasks/{parent['id']}", json={"assignee_id": res["id"]})
    client.put(f"/tasks/{child['id']}", json={"assignee_id": res["id"], "parent_task_id": parent["id"]})

    # F5: Parent must not consume Bob's capacity or be flagged illegal
    tasks = {t["id"]: t for t in client.get(f"/projects/{pid}/tasks").json()}
    assert tasks[parent["id"]]["is_parent"] is True
    assert tasks[parent["id"]]["is_illegal"] is False
    assert tasks[parent["id"]]["daily_allocations"] == {}
    assert tasks[child["id"]]["is_illegal"] is False

    # F1: Moving child back to root with explicit null parent_task_id
    r = client.put(f"/tasks/{child['id']}", json={"parent_task_id": None})
    assert r.status_code == 200
    assert r.json()["parent_task_id"] is None


def test_duplicate_link_idempotent_and_delete_cleans_up_orphans(client):
    p = client.post("/projects", params={"name": "Deps", "source": "local"}).json()
    pid = p["id"]
    t1 = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "T1", "effort": 8, "start": "2026-11-02", "end": "2026-11-03"},
    ).json()
    t2 = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "T2", "effort": 8, "start": "2026-11-02", "end": "2026-11-03"},
    ).json()

    # F9: Duplicate link does not 500
    assert client.post(f"/tasks/{t2['id']}/dependencies/{t1['id']}").status_code == 200
    assert client.post(f"/tasks/{t2['id']}/dependencies/{t1['id']}").status_code == 200

    # F11: Enforced link shifts T2 after T1 and persists it
    tasks = {t["id"]: t for t in client.get(f"/projects/{pid}/tasks").json()}
    assert tasks[t2["id"]]["start_date"] == "2026-11-04"

    # F8: Deleting T1 removes dependency rows and never leaves orphan links
    assert client.delete(f"/tasks/{t1['id']}").status_code == 200
    remaining = client.get(f"/projects/{pid}/tasks").json()
    assert len(remaining) == 1
    assert remaining[0]["dependencies"] == []


def test_jira_token_never_exposed_and_cross_origin_blocked(client):
    p = client.post("/projects", params={"name": "JiraProj", "source": "jira"}).json()
    pid = p["id"]

    # Save a Jira token
    r = client.put(
        f"/projects/{pid}/jira-config",
        json={
            "jira_url": "https://example.atlassian.net",
            "username": "user@example.com",
            "api_token": "super-secret-token",
            "jira_project_key": "PROJ",
        },
    )
    assert r.status_code == 200
    assert r.json()["api_token"] == ""
    assert r.json()["has_token"] is True

    # S2: GET /projects and GET /jira-config never leak the token
    projects_raw = client.get("/projects").text
    assert "super-secret-token" not in projects_raw
    cfg = client.get(f"/projects/{pid}/jira-config").json()
    assert cfg["api_token"] == ""
    assert cfg["has_token"] is True

    # S1: Requests from an external website origin are rejected with 403
    evil = client.get("/projects", headers={"Origin": "https://evil.example.com"})
    assert evil.status_code == 403


def test_parent_child_dependency_prevented_and_cleaned_on_nest(client):
    p = client.post("/projects", params={"name": "ParentChildDeps", "source": "local"}).json()
    pid = p["id"]
    t1 = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Parent", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"},
    ).json()
    t2 = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Child", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"},
    ).json()
    t3 = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "External", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"},
    ).json()

    # Link t1 -> t2 first, then nest t2 under t1: the self-referential link is cleaned up automatically
    assert client.post(f"/tasks/{t2['id']}/dependencies/{t1['id']}").status_code == 200
    assert client.put(f"/tasks/{t2['id']}", json={"parent_task_id": t1["id"]}).status_code == 200

    first_load = {t["id"]: t for t in client.get(f"/projects/{pid}/tasks").json()}
    second_load = {t["id"]: t for t in client.get(f"/projects/{pid}/tasks").json()}
    assert first_load[t2["id"]]["dependencies"] == []
    assert first_load[t2["id"]]["start_date"] == second_load[t2["id"]]["start_date"]

    # Direct link between parent and child is rejected in both directions
    assert client.post(f"/tasks/{t2['id']}/dependencies/{t1['id']}").status_code == 400
    assert client.post(f"/tasks/{t1['id']}/dependencies/{t2['id']}").status_code == 400

    # Indirect cycle through hierarchy (t1 -> t3 and t3 -> t2 where t2 is a child of t1) is rejected
    assert client.post(f"/tasks/{t3['id']}/dependencies/{t1['id']}").status_code == 200
    assert client.post(f"/tasks/{t2['id']}/dependencies/{t3['id']}").status_code == 400


def test_subtask_status_export_import_and_project_delete(client):
    p = client.post("/projects", params={"name": "Exportable", "source": "local"}).json()
    pid = p["id"]
    res = client.post(f"/projects/{pid}/resources", params={"name": "Carol", "capacity": 40, "days": 5}).json()

    root = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Root", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"},
    ).json()
    sub = client.post(
        f"/projects/{pid}/tasks",
        params={"title": "Sub", "effort": 12, "start": "2026-11-02", "end": "2026-11-04", "parent_task_id": root["id"]},
    ).json()
    assert sub["parent_task_id"] == root["id"]

    # Update status and collapse state
    upd = client.put(f"/tasks/{sub['id']}", json={"status": "DONE", "assignee_id": res["id"]}).json()
    assert upd["status"] == "DONE"
    assert client.put(f"/tasks/{root['id']}", json={"is_expanded": 0}).json()["is_expanded"] == 0

    # Export project and re-import as a new project
    exported = client.get(f"/projects/{pid}/export").json()
    assert exported["project"]["name"] == "Exportable"
    assert len(exported["tasks"]) == 2
    assert len(exported["resources"]) == 1

    imported = client.post("/projects/import", json=exported).json()
    assert imported["id"] != pid
    imp_tasks = client.get(f"/projects/{imported['id']}/tasks").json()
    assert len(imp_tasks) == 2
    imp_sub = next(t for t in imp_tasks if t["title"] == "Sub")
    assert imp_sub["status"] == "DONE"
    assert imp_sub["parent_task_id"] is not None

    # Delete original project
    assert client.delete(f"/projects/{pid}").status_code == 200
    assert client.get(f"/projects/{pid}/tasks").status_code == 404


def test_reparent_rejects_indirect_dependency_cycle(client):
    p = client.post("/projects", params={"name": "IndirectCycle", "source": "local"}).json()
    pid = p["id"]
    a = client.post(f"/projects/{pid}/tasks", params={"title": "A", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"}).json()
    b = client.post(f"/projects/{pid}/tasks", params={"title": "B", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"}).json()
    c = client.post(f"/projects/{pid}/tasks", params={"title": "C", "effort": 8, "start": "2026-11-02", "end": "2026-11-04"}).json()

    # A -> C -> B
    assert client.post(f"/tasks/{c['id']}/dependencies/{a['id']}").status_code == 200
    assert client.post(f"/tasks/{b['id']}/dependencies/{c['id']}").status_code == 200

    # Nesting B under A would create A -> C -> B -> A through hierarchy
    resp = client.put(f"/tasks/{b['id']}", json={"parent_task_id": a["id"]})
    assert resp.status_code == 400


def test_import_validation_and_parent_cycle_guard(client):
    # Invalid numeric field returns 400 instead of 500
    bad = client.post(
        "/projects/import",
        json={"project": {"name": "Bad", "default_task_effort": "not-a-number"}},
    )
    assert bad.status_code == 400

    # Zero default_task_effort is preserved and cyclic parent links are ignored
    ok = client.post(
        "/projects/import",
        json={
            "project": {"name": "ZeroEffort", "default_task_effort": 0},
            "resources": [],
            "tasks": [
                {"id": 1, "title": "T1", "start_date": "2026-11-02", "end_date": "2026-11-04", "parent_task_id": 2},
                {"id": 2, "title": "T2", "start_date": "2026-11-02", "end_date": "2026-11-04", "parent_task_id": 1},
            ],
            "dependencies": [],
        },
    )
    assert ok.status_code == 200
    assert ok.json()["default_task_effort"] == 0.0
    tasks = client.get(f"/projects/{ok.json()['id']}/tasks").json()
    assert len(tasks) == 2
    assert not (tasks[0]["parent_task_id"] == tasks[1]["id"] and tasks[1]["parent_task_id"] == tasks[0]["id"])

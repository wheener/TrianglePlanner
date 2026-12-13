"""Tiny SQLite schema/data migrations, tracked with PRAGMA user_version.

Add a new list of SQL statements to MIGRATIONS for every schema/data change; never edit old ones.
"""
from typing import List

MIGRATIONS: List[List[str]] = [
    # 1: repair legacy data (orphans from deletes, NULLs written by empty form fields)
    [
        "DELETE FROM task_dependencies WHERE predecessor_id NOT IN (SELECT id FROM tasks) "
        "OR successor_id NOT IN (SELECT id FROM tasks)",
        "UPDATE tasks SET parent_task_id = NULL WHERE parent_task_id IS NOT NULL "
        "AND parent_task_id NOT IN (SELECT id FROM tasks)",
        "UPDATE tasks SET predecessor_id = NULL WHERE predecessor_id IS NOT NULL "
        "AND predecessor_id NOT IN (SELECT id FROM tasks)",
        "UPDATE tasks SET assignee_id = NULL WHERE assignee_id IS NOT NULL "
        "AND assignee_id NOT IN (SELECT id FROM resources)",
        "UPDATE tasks SET effort_hours = 0 WHERE effort_hours IS NULL",
        "UPDATE resources SET capacity_per_week = 40 WHERE capacity_per_week IS NULL",
        "UPDATE resources SET working_days_per_week = 5 "
        "WHERE working_days_per_week IS NULL OR working_days_per_week < 1 OR working_days_per_week > 7",
        "UPDATE resources SET unproductivity_factor = 0.05 WHERE unproductivity_factor IS NULL",
    ],
    # 2: remove self/ancestor-descendant dependency links and normalize legacy fixed_variable values
    [
        "WITH RECURSIVE lineage(ancestor_id, descendant_id) AS ("
        "  SELECT parent_task_id, id FROM tasks WHERE parent_task_id IS NOT NULL "
        "  UNION "
        "  SELECT l.ancestor_id, t.id FROM tasks t JOIN lineage l ON t.parent_task_id = l.descendant_id"
        ") "
        "DELETE FROM task_dependencies WHERE predecessor_id = successor_id "
        "OR (predecessor_id, successor_id) IN (SELECT ancestor_id, descendant_id FROM lineage) "
        "OR (successor_id, predecessor_id) IN (SELECT ancestor_id, descendant_id FROM lineage)",
        "UPDATE tasks SET fixed_variable = 'effort' "
        "WHERE fixed_variable IS NULL OR fixed_variable NOT IN ('effort', 'time')",
    ],
    # 3: ensure status and is_expanded have non-null defaults on legacy rows
    [
        "UPDATE tasks SET status = 'TODO' WHERE status IS NULL OR status NOT IN ('TODO', 'IN_PROGRESS', 'DONE')",
        "UPDATE tasks SET is_expanded = 1 WHERE is_expanded IS NULL",
    ],
]


def migrate(engine) -> None:
    if engine.dialect.name != "sqlite":
        return
    with engine.begin() as conn:
        version = conn.exec_driver_sql("PRAGMA user_version").scalar() or 0
        for i in range(version, len(MIGRATIONS)):
            for statement in MIGRATIONS[i]:
                conn.exec_driver_sql(statement)
            conn.exec_driver_sql(f"PRAGMA user_version = {i + 1}")

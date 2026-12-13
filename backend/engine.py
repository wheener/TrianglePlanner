from datetime import datetime, timedelta, date, time
from typing import Dict, List, Optional, Set

import models

DEFAULT_UNPRODUCTIVITY = 0.05
DEFAULT_LEGAL_DAILY_HOURS = 10.0


# ---------------------------------------------------------------- helpers

def _d(value) -> Optional[date]:
    """Normalise datetime/date to date."""
    if value is None:
        return None
    return value.date() if isinstance(value, datetime) else value


def _midnight(d: date) -> datetime:
    return datetime.combine(d, time.min)


def working_days_of(resource) -> int:
    """Working days per week (1-7). Week = Mon..Sun, a resource works the first N days.
    No resource -> standard 5-day week."""
    if resource is None:
        return 5
    n = getattr(resource, "working_days_per_week", None)
    if n is None:
        return 5
    try:
        return max(0, min(7, int(n)))
    except (TypeError, ValueError):
        return 5


def is_working_day(d, resource=None) -> bool:
    """Single source of truth for working-day logic (stress + scheduling)."""
    return _d(d).weekday() < working_days_of(resource)


def calculate_daily_resource_capacity(resource) -> float:
    n = working_days_of(resource)
    if n <= 0:
        return 0.0
    weekly = getattr(resource, "capacity_per_week", None) or 0.0
    unproductivity = getattr(resource, "unproductivity_factor", None)
    if unproductivity is None:
        unproductivity = DEFAULT_UNPRODUCTIVITY
    unproductivity = max(0.0, min(0.95, unproductivity))
    # People are not machines, reduce by unproductivity factor
    return (weekly / n) * (1.0 - unproductivity)


def get_working_days_in_range(start, end, resource=None) -> int:
    start, end = _d(start), _d(end)
    if not start or not end:
        return 0
    count = 0
    curr = start
    while curr <= end:
        if is_working_day(curr, resource):
            count += 1
        curr += timedelta(days=1)
    return count


def check_illegal_constraints(resource, project):
    daily_cap = calculate_daily_resource_capacity(resource)
    if daily_cap > 24.0:
        return "Daily capacity exceeds 24 hours."
    legal = (getattr(project, "max_legal_daily_hours", None) or DEFAULT_LEGAL_DAILY_HOURS) if project else None
    if legal is not None and daily_cap > legal:
        return f"Daily capacity exceeds legal limit ({legal}h)."
    return None


def calculate_task_stress(task, resource=None, project=None):
    effort = task.effort_hours or 0.0
    if not task.start_date or not task.end_date or not effort:
        return 0.0, False

    if resource and project:
        if check_illegal_constraints(resource, project):
            return 0.0, True

    working_days = get_working_days_in_range(task.start_date, task.end_date, resource)
    if working_days <= 0:
        return 2.0, True  # Cannot finish if no working days in range

    daily_capacity = calculate_daily_resource_capacity(resource) if resource else 8.0
    if daily_capacity <= 0:
        return 2.0, True

    stress = effort / (working_days * daily_capacity)

    legal = (getattr(project, "max_legal_daily_hours", None) or DEFAULT_LEGAL_DAILY_HOURS) if project else None
    if legal is not None and (effort / max(1, working_days)) > legal:
        return stress, True

    return stress, False


def dependency_violated(pred, succ) -> bool:
    """Finish-to-start: the successor must start AFTER the predecessor's end day."""
    if not pred or not succ or not pred.end_date or not succ.start_date:
        return False
    return _d(succ.start_date) <= _d(pred.end_date)


# ---------------------------------------------------------------- scheduling / rollups

def _children_map(tasks, task_map) -> Dict[int, list]:
    children: Dict[int, list] = {}
    for t in tasks:
        pid = t.parent_task_id
        if pid and pid != t.id and pid in task_map:
            children.setdefault(pid, []).append(t)
    return children


def _subtree_ids(task_id: int, children_map: Dict[int, list], seen: Optional[Set[int]] = None) -> Set[int]:
    """Returns {task_id} union all descendant task ids."""
    out: Set[int] = set() if seen is None else seen
    if task_id in out:
        return out
    out.add(task_id)
    for c in children_map.get(task_id, ()):
        _subtree_ids(c.id, children_map, out)
    return out


def tree_order(tasks) -> list:
    """Orders tasks in the exact depth-first pre-order shown in the Explorer tree."""
    task_map = {t.id: t for t in tasks}
    children_map = _children_map(tasks, task_map)
    sort_key = lambda t: (t.order or 0, t.id or 0)
    roots = sorted([t for t in tasks if not t.parent_task_id or t.parent_task_id not in task_map], key=sort_key)
    ordered = []
    seen: Set[int] = set()

    def visit(node):
        if node.id in seen:
            return
        seen.add(node.id)
        ordered.append(node)
        for child in sorted(children_map.get(node.id, ()), key=sort_key):
            visit(child)

    for r in roots:
        visit(r)
    for t in sorted(tasks, key=sort_key):
        if t.id not in seen:
            visit(t)
    return ordered


def _rollup(tasks, task_map) -> Set[int]:
    """Recursively rolls effort/start/end up into parents. Returns the set of parent ids."""
    children_map = _children_map(tasks, task_map)
    done: Set[int] = set()

    def process(node_id: int, stack: frozenset):
        if node_id in done or node_id in stack:
            return
        stack = stack | {node_id}
        children = children_map.get(node_id, [])
        for child in children:
            process(child.id, stack)
        done.add(node_id)
        if not children:
            return
        node = task_map[node_id]
        node.effort_hours = sum((c.effort_hours or 0.0) for c in children)
        starts = [c.start_date for c in children if c.start_date]
        ends = [c.end_date for c in children if c.end_date]
        if starts:
            node.start_date = min(starts)
        if ends:
            node.end_date = max(ends)

    for pid in list(children_map.keys()):
        process(pid, frozenset())

    for t in tasks:
        t.is_parent = 1 if t.id in children_map else 0
    return set(children_map.keys())


def _enforced_pass(deps, task_map, parent_ids) -> bool:
    """Moves successors (fixed-effort leaf tasks) behind their enforced predecessors."""
    children_map = _children_map(list(task_map.values()), task_map)
    changed = False
    for dep in deps:
        if not dep.get("is_enforced"):
            continue
        pred = task_map.get(dep["predecessor_id"])
        succ = task_map.get(dep["successor_id"])
        if not pred or not succ or not pred.end_date:
            continue
        if _subtree_ids(pred.id, children_map) & _subtree_ids(succ.id, children_map):
            continue
        earliest = _d(pred.end_date) + timedelta(days=1)
        for leaf_id in _leaf_descendants(succ.id, children_map, task_map):
            leaf = task_map.get(leaf_id)
            if not leaf or leaf.id in parent_ids or not (leaf.start_date and leaf.end_date):
                continue
            if _d(leaf.start_date) < earliest and leaf.fixed_variable == "effort":
                duration = _d(leaf.end_date) - _d(leaf.start_date)
                leaf.start_date = _midnight(earliest)
                leaf.end_date = _midnight(earliest + duration)
                changed = True
    return changed


def apply_schedule(tasks, dependencies: Optional[List[dict]] = None) -> Set[int]:
    """Rolls up parents and applies enforced dependencies (mutates the ORM objects).
    Returns the ids of parent tasks. Callers decide whether to commit."""
    if not tasks:
        return set()
    task_map = {t.id: t for t in tasks}
    parent_ids: Set[int] = set()
    for _ in range(len(tasks) + 2):  # bounded: tolerates legacy cyclic data
        parent_ids = _rollup(tasks, task_map)
        if not dependencies or not _enforced_pass(dependencies, task_map, parent_ids):
            break
    return parent_ids


# kept for backwards compatibility
def apply_rollups(tasks, dependencies=None):
    return apply_schedule(tasks, dependencies)


def _leaf_descendants(task_id, children_map, task_map, seen=None) -> List[int]:
    seen = seen or set()
    if task_id in seen:
        return []
    seen.add(task_id)
    kids = children_map.get(task_id)
    if not kids:
        return [task_id]
    out: List[int] = []
    for k in kids:
        out.extend(_leaf_descendants(k.id, children_map, task_map, seen))
    return out


def find_critical_path(tasks, dependencies: List[dict], parent_ids: Optional[Set[int]] = None) -> Set[int]:
    """Critical path method on the scheduled dates: a task is critical when it has zero float,
    i.e. delaying it would delay the project end. Parents are critical if any child is."""
    if not tasks:
        return set()
    task_map = {t.id: t for t in tasks}
    children_map = _children_map(tasks, task_map)
    if parent_ids is None:
        parent_ids = set(children_map.keys())

    leaves = {t.id: t for t in tasks if t.id not in parent_ids and t.start_date and t.end_date}
    if not leaves:
        return set()
    project_end = max(_d(t.end_date) for t in leaves.values())

    # leaf-level successor map (dependencies on parents are expanded to their leaves)
    succs: Dict[int, Set[int]] = {}
    for dep in dependencies:
        if dep["predecessor_id"] not in task_map or dep["successor_id"] not in task_map:
            continue
        if _subtree_ids(dep["predecessor_id"], children_map) & _subtree_ids(dep["successor_id"], children_map):
            continue
        preds = _leaf_descendants(dep["predecessor_id"], children_map, task_map)
        sucs = _leaf_descendants(dep["successor_id"], children_map, task_map)
        for p in preds:
            for s in sucs:
                if p in leaves and s in leaves and p != s:
                    succs.setdefault(p, set()).add(s)

    memo: Dict[int, date] = {}

    def latest_finish(tid: int, stack: frozenset) -> date:
        if tid in memo:
            return memo[tid]
        limit = project_end
        for s in succs.get(tid, ()):
            if s in stack:
                continue  # cycle guard
            st = leaves[s]
            latest_start = latest_finish(s, stack | {tid}) - (_d(st.end_date) - _d(st.start_date))
            limit = min(limit, latest_start - timedelta(days=1))
        memo[tid] = limit
        return limit

    critical: Set[int] = set()
    for tid, t in leaves.items():
        if latest_finish(tid, frozenset()) <= _d(t.end_date):
            critical.add(tid)

    # propagate to parents
    for pid in children_map:
        if any(l in critical for l in _leaf_descendants(pid, children_map, task_map)):
            critical.add(pid)
    return critical


# ---------------------------------------------------------------- capacity allocation

def allocate_daily(tasks, resources, dependencies: List[dict], parent_ids: Set[int]):
    """Spreads each resource's daily capacity over their (leaf) tasks in Explorer tree priority order.
    Returns (allocations {task_id: {iso_date: fraction_of_day}}, unfinished_task_ids)."""
    ordered_tasks = tree_order(tasks)
    task_map = {t.id: t for t in ordered_tasks}
    children_map = _children_map(ordered_tasks, task_map)
    allocations: Dict[int, Dict[str, float]] = {t.id: {} for t in ordered_tasks}
    unfinished: Set[int] = set()

    # earliest allowed start per leaf task from enforced predecessors
    earliest: Dict[int, date] = {}
    for dep in dependencies:
        if not dep.get("is_enforced"):
            continue
        pred = task_map.get(dep["predecessor_id"])
        succ = task_map.get(dep["successor_id"])
        if not pred or not succ or not pred.end_date:
            continue
        if _subtree_ids(pred.id, children_map) & _subtree_ids(succ.id, children_map):
            continue
        e = _d(pred.end_date) + timedelta(days=1)
        for leaf_id in _leaf_descendants(succ.id, children_map, task_map):
            cur = earliest.get(leaf_id)
            if cur is None or e > cur:
                earliest[leaf_id] = e

    for res in resources:
        res_tasks = [t for t in ordered_tasks
                     if t.assignee_id == res.id and t.id not in parent_ids and t.start_date and t.end_date]
        if not res_tasks:
            continue

        remaining = {t.id: (t.effort_hours or 0.0) for t in res_tasks}
        daily_cap = calculate_daily_resource_capacity(res)
        if daily_cap <= 0:
            unfinished.update(tid for tid, r in remaining.items() if r > 0.01)
            continue

        day = min(_d(t.start_date) for t in res_tasks)
        last = max(_d(t.end_date) for t in res_tasks)
        while day <= last:
            if is_working_day(day, res):
                capacity_left = daily_cap
                for t in res_tasks:
                    if capacity_left <= 1e-9:
                        break
                    if remaining[t.id] <= 0:
                        continue
                    if not (_d(t.start_date) <= day <= _d(t.end_date)):
                        continue
                    if day < earliest.get(t.id, date.min):
                        continue
                    amount = min(remaining[t.id], capacity_left)
                    allocations[t.id][day.isoformat()] = amount / daily_cap
                    remaining[t.id] -= amount
                    capacity_left -= amount
            day += timedelta(days=1)

        unfinished.update(tid for tid, r in remaining.items() if r > 0.01)

    return allocations, unfinished


# ---------------------------------------------------------------- dependency graph

def has_dependency_loop(
    task_id: int,
    predecessor_id: int,
    dependencies: List[tuple],
    parent_map: Optional[Dict[int, Optional[int]]] = None,
) -> bool:
    """Detects if adding a link predecessor_id -> task_id would create a direct or hierarchy cycle."""
    if task_id == predecessor_id:
        return True

    kids: Dict[int, List[int]] = {}
    if parent_map:
        for tid, pid in parent_map.items():
            if pid and pid != tid and pid in parent_map:
                kids.setdefault(pid, []).append(tid)

    def subtree(nid: int) -> Set[int]:
        out: Set[int] = set()
        stack = [nid]
        while stack:
            cur = stack.pop()
            if cur not in out:
                out.add(cur)
                stack.extend(kids.get(cur, ()))
        return out

    succ_sub = subtree(task_id)
    pred_sub = subtree(predecessor_id)
    if succ_sub & pred_sub:
        return True

    adj: Dict[int, Set[int]] = {}
    for pred, succ in dependencies:
        p_sub = subtree(pred)
        s_sub = subtree(succ)
        if p_sub & s_sub:
            continue
        for p in p_sub:
            adj.setdefault(p, set()).update(s_sub)

    visited: Set[int] = set()
    queue = list(succ_sub)
    while queue:
        curr = queue.pop(0)
        if curr in pred_sub:
            return True
        if curr not in visited:
            visited.add(curr)
            for succ in adj.get(curr, ()):
                if succ not in visited:
                    queue.append(succ)

    return False

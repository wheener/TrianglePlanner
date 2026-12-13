import type { Dependency, Project, Resource, TaskStatus } from './types';

export const DEFAULT_UNPRODUCTIVITY = 0.05;
export const DEFAULT_LEGAL_DAILY_HOURS = 10.0;

export interface StoredTask {
  id: number;
  project_id: number;
  parent_task_id: number | null;
  title: string;
  effort_hours: number;
  start_date: string | null;
  end_date: string | null;
  assignee_id: number | null;
  status: TaskStatus;
  fixed_variable: 'effort' | 'time' | 'resource';
  is_parent: boolean;
  is_expanded: number;
  order: number;
  source: 'local' | 'jira' | 'asana';
}

export interface StoredResource extends Resource {
  project_id: number;
  source: 'local' | 'jira';
  external_id: string | null;
}

export interface StoredProject extends Project {
  connection_config?: Record<string, unknown> | null;
}

// --- Pure YYYY-MM-DD UTC date helpers (DST-safe) ---

export function toIsoDay(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDay(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

export function addDaysIso(iso: string, delta: number): string {
  const dt = parseIsoDay(iso);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return toIsoDay(dt);
}

export function diffDaysIso(startIso: string, endIso: string): number {
  const ms = parseIsoDay(endIso).getTime() - parseIsoDay(startIso).getTime();
  return Math.round(ms / 86_400_000);
}

/** 0 = Monday .. 6 = Sunday (matches Python date.weekday()). */
export function weekdayMon0(iso: string): number {
  return (parseIsoDay(iso).getUTCDay() + 6) % 7;
}

// --- Capacity & Stress ---

export function workingDaysOf(resource?: StoredResource | null): number {
  if (!resource) return 5;
  const n = resource.working_days_per_week;
  if (n === undefined || n === null || Number.isNaN(n)) return 5;
  return Math.max(0, Math.min(7, Math.trunc(n)));
}

export function isWorkingDay(iso: string, resource?: StoredResource | null): boolean {
  return weekdayMon0(iso) < workingDaysOf(resource);
}

export function calculateDailyResourceCapacity(resource: StoredResource): number {
  const n = workingDaysOf(resource);
  if (n <= 0) return 0;
  const weekly = resource.capacity_per_week || 0;
  const unprod = Math.max(0, Math.min(0.95, resource.unproductivity_factor ?? DEFAULT_UNPRODUCTIVITY));
  return (weekly / n) * (1 - unprod);
}

export function getWorkingDaysInRange(
  startIso: string | null,
  endIso: string | null,
  resource?: StoredResource | null
): number {
  if (!startIso || !endIso || endIso < startIso) return 0;
  let count = 0;
  let curr = startIso.slice(0, 10);
  const end = endIso.slice(0, 10);
  while (curr <= end) {
    if (isWorkingDay(curr, resource)) count++;
    curr = addDaysIso(curr, 1);
  }
  return count;
}

export function checkIllegalConstraints(
  resource: StoredResource,
  project?: StoredProject | null
): string | null {
  const dailyCap = calculateDailyResourceCapacity(resource);
  if (dailyCap > 24.0) return 'Daily capacity exceeds 24 hours.';
  const legal = project ? (project.max_legal_daily_hours ?? DEFAULT_LEGAL_DAILY_HOURS) : null;
  if (legal !== null && dailyCap > legal) {
    return `Daily capacity exceeds legal limit (${legal}h).`;
  }
  return null;
}

export function calculateTaskStress(
  task: StoredTask,
  resource?: StoredResource | null,
  project?: StoredProject | null
): [number, boolean] {
  const effort = task.effort_hours || 0;
  if (!task.start_date || !task.end_date || !effort) return [0, false];

  if (resource && project && checkIllegalConstraints(resource, project)) {
    return [0, true];
  }

  const workingDays = getWorkingDaysInRange(task.start_date, task.end_date, resource);
  if (workingDays <= 0) return [2.0, true];

  const dailyCapacity = resource ? calculateDailyResourceCapacity(resource) : 8.0;
  if (dailyCapacity <= 0) return [2.0, true];

  const stress = effort / (workingDays * dailyCapacity);
  const legal = project ? (project.max_legal_daily_hours ?? DEFAULT_LEGAL_DAILY_HOURS) : null;
  if (legal !== null && effort / Math.max(1, workingDays) > legal) {
    return [stress, true];
  }
  return [stress, false];
}

export function dependencyViolated(pred?: StoredTask | null, succ?: StoredTask | null): boolean {
  if (!pred || !succ || !pred.end_date || !succ.start_date) return false;
  return succ.start_date.slice(0, 10) <= pred.end_date.slice(0, 10);
}

// --- Scheduling, Rollups & Critical Path ---

function childrenMapOf(tasks: StoredTask[], taskMap: Map<number, StoredTask>): Map<number, StoredTask[]> {
  const map = new Map<number, StoredTask[]>();
  for (const t of tasks) {
    const pid = t.parent_task_id;
    if (pid && pid !== t.id && taskMap.has(pid)) {
      const list = map.get(pid);
      if (list) list.push(t);
      else map.set(pid, [t]);
    }
  }
  return map;
}

function subtreeIds(taskId: number, childrenMap: Map<number, StoredTask[]>, out = new Set<number>()): Set<number> {
  if (out.has(taskId)) return out;
  out.add(taskId);
  for (const c of childrenMap.get(taskId) ?? []) {
    subtreeIds(c.id, childrenMap, out);
  }
  return out;
}

function setsIntersect(a: Set<number>, b: Set<number>): boolean {
  for (const x of a) {
    if (b.has(x)) return true;
  }
  return false;
}

function leafDescendants(taskId: number, childrenMap: Map<number, StoredTask[]>, seen = new Set<number>()): number[] {
  if (seen.has(taskId)) return [];
  seen.add(taskId);
  const kids = childrenMap.get(taskId);
  if (!kids || kids.length === 0) return [taskId];
  const out: number[] = [];
  for (const k of kids) {
    out.push(...leafDescendants(k.id, childrenMap, seen));
  }
  return out;
}

export function treeOrder(tasks: StoredTask[]): StoredTask[] {
  const taskMap = new Map(tasks.map(t => [t.id, t]));
  const childrenMap = childrenMapOf(tasks, taskMap);
  const byOrder = (a: StoredTask, b: StoredTask) => (a.order || 0) - (b.order || 0) || a.id - b.id;
  const roots = tasks.filter(t => !t.parent_task_id || !taskMap.has(t.parent_task_id)).sort(byOrder);
  const ordered: StoredTask[] = [];
  const seen = new Set<number>();

  const visit = (node: StoredTask) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    ordered.push(node);
    for (const child of [...(childrenMap.get(node.id) ?? [])].sort(byOrder)) {
      visit(child);
    }
  };

  for (const r of roots) visit(r);
  for (const t of [...tasks].sort(byOrder)) {
    if (!seen.has(t.id)) visit(t);
  }
  return ordered;
}

function rollup(tasks: StoredTask[], taskMap: Map<number, StoredTask>): Set<number> {
  const childrenMap = childrenMapOf(tasks, taskMap);
  const done = new Set<number>();

  const process = (nodeId: number, stack: Set<number>) => {
    if (done.has(nodeId) || stack.has(nodeId)) return;
    const nextStack = new Set(stack);
    nextStack.add(nodeId);
    const children = childrenMap.get(nodeId) ?? [];
    for (const child of children) {
      process(child.id, nextStack);
    }
    done.add(nodeId);
    if (children.length === 0) return;
    const node = taskMap.get(nodeId)!;
    node.effort_hours = children.reduce((sum, c) => sum + (c.effort_hours || 0), 0);
    const starts = children.map(c => c.start_date).filter((d): d is string => Boolean(d));
    const ends = children.map(c => c.end_date).filter((d): d is string => Boolean(d));
    if (starts.length > 0) node.start_date = starts.reduce((a, b) => (a < b ? a : b));
    if (ends.length > 0) node.end_date = ends.reduce((a, b) => (a > b ? a : b));
  };

  for (const pid of childrenMap.keys()) {
    process(pid, new Set());
  }
  for (const t of tasks) {
    t.is_parent = childrenMap.has(t.id);
  }
  return new Set(childrenMap.keys());
}

function enforcedPass(
  deps: Dependency[],
  taskMap: Map<number, StoredTask>,
  parentIds: Set<number>
): boolean {
  const childrenMap = childrenMapOf([...taskMap.values()], taskMap);
  let changed = false;
  for (const dep of deps) {
    if (!dep.is_enforced) continue;
    const pred = taskMap.get(dep.predecessor_id);
    const succ = taskMap.get(dep.successor_id);
    if (!pred || !succ || !pred.end_date) continue;
    if (setsIntersect(subtreeIds(pred.id, childrenMap), subtreeIds(succ.id, childrenMap))) continue;
    const earliest = addDaysIso(pred.end_date, 1);
    for (const leafId of leafDescendants(succ.id, childrenMap)) {
      const leaf = taskMap.get(leafId);
      if (!leaf || parentIds.has(leaf.id) || !leaf.start_date || !leaf.end_date) continue;
      if (leaf.start_date < earliest && leaf.fixed_variable === 'effort') {
        const duration = diffDaysIso(leaf.start_date, leaf.end_date);
        leaf.start_date = earliest;
        leaf.end_date = addDaysIso(earliest, duration);
        changed = true;
      }
    }
  }
  return changed;
}

export function applySchedule(tasks: StoredTask[], dependencies: Dependency[] = []): Set<number> {
  if (tasks.length === 0) return new Set();
  const taskMap = new Map(tasks.map(t => [t.id, t]));
  let parentIds = new Set<number>();
  for (let i = 0; i < tasks.length + 2; i++) {
    parentIds = rollup(tasks, taskMap);
    if (dependencies.length === 0 || !enforcedPass(dependencies, taskMap, parentIds)) {
      break;
    }
  }
  return parentIds;
}

export function findCriticalPath(
  tasks: StoredTask[],
  dependencies: Dependency[],
  parentIds?: Set<number>
): Set<number> {
  if (tasks.length === 0) return new Set();
  const taskMap = new Map(tasks.map(t => [t.id, t]));
  const childrenMap = childrenMapOf(tasks, taskMap);
  const pIds = parentIds ?? new Set(childrenMap.keys());

  const leaves = new Map<number, StoredTask>();
  for (const t of tasks) {
    if (!pIds.has(t.id) && t.start_date && t.end_date) {
      leaves.set(t.id, t);
    }
  }
  if (leaves.size === 0) return new Set();

  let projectEnd = '';
  for (const t of leaves.values()) {
    if (!projectEnd || t.end_date! > projectEnd) projectEnd = t.end_date!;
  }

  const succs = new Map<number, Set<number>>();
  for (const dep of dependencies) {
    if (!taskMap.has(dep.predecessor_id) || !taskMap.has(dep.successor_id)) continue;
    if (setsIntersect(subtreeIds(dep.predecessor_id, childrenMap), subtreeIds(dep.successor_id, childrenMap))) {
      continue;
    }
    const preds = leafDescendants(dep.predecessor_id, childrenMap);
    const sucs = leafDescendants(dep.successor_id, childrenMap);
    for (const p of preds) {
      for (const s of sucs) {
        if (leaves.has(p) && leaves.has(s) && p !== s) {
          let set = succs.get(p);
          if (!set) {
            set = new Set();
            succs.set(p, set);
          }
          set.add(s);
        }
      }
    }
  }

  const memo = new Map<number, string>();
  const latestFinish = (tid: number, stack: Set<number>): string => {
    const cached = memo.get(tid);
    if (cached !== undefined) return cached;
    let limit = projectEnd;
    for (const s of succs.get(tid) ?? []) {
      if (stack.has(s)) continue;
      const st = leaves.get(s)!;
      const nextStack = new Set(stack);
      nextStack.add(tid);
      const duration = diffDaysIso(st.start_date!, st.end_date!);
      const latestStart = addDaysIso(latestFinish(s, nextStack), -duration);
      const candidate = addDaysIso(latestStart, -1);
      if (candidate < limit) limit = candidate;
    }
    memo.set(tid, limit);
    return limit;
  };

  const critical = new Set<number>();
  for (const [tid, t] of leaves.entries()) {
    if (latestFinish(tid, new Set()) <= t.end_date!) {
      critical.add(tid);
    }
  }

  for (const pid of childrenMap.keys()) {
    if (leafDescendants(pid, childrenMap).some(l => critical.has(l))) {
      critical.add(pid);
    }
  }
  return critical;
}

// --- Capacity Allocation ---

export function allocateDaily(
  tasks: StoredTask[],
  resources: StoredResource[],
  dependencies: Dependency[],
  parentIds: Set<number>
): { allocations: Map<number, Record<string, number>>; unfinished: Set<number> } {
  const ordered = treeOrder(tasks);
  const taskMap = new Map(ordered.map(t => [t.id, t]));
  const childrenMap = childrenMapOf(ordered, taskMap);
  const allocations = new Map<number, Record<string, number>>(ordered.map(t => [t.id, {}]));
  const unfinished = new Set<number>();

  const earliest = new Map<number, string>();
  for (const dep of dependencies) {
    if (!dep.is_enforced) continue;
    const pred = taskMap.get(dep.predecessor_id);
    const succ = taskMap.get(dep.successor_id);
    if (!pred || !succ || !pred.end_date) continue;
    if (setsIntersect(subtreeIds(pred.id, childrenMap), subtreeIds(succ.id, childrenMap))) continue;
    const e = addDaysIso(pred.end_date, 1);
    for (const leafId of leafDescendants(succ.id, childrenMap)) {
      const cur = earliest.get(leafId);
      if (!cur || e > cur) earliest.set(leafId, e);
    }
  }

  for (const res of resources) {
    const resTasks = ordered.filter(
      t => t.assignee_id === res.id && !parentIds.has(t.id) && t.start_date && t.end_date
    );
    if (resTasks.length === 0) continue;

    const remaining = new Map<number, number>(resTasks.map(t => [t.id, t.effort_hours || 0]));
    const dailyCap = calculateDailyResourceCapacity(res);
    if (dailyCap <= 0) {
      for (const [tid, r] of remaining.entries()) {
        if (r > 0.01) unfinished.add(tid);
      }
      continue;
    }

    let day = resTasks.reduce((a, b) => (a.start_date! < b.start_date! ? a : b)).start_date!;
    const last = resTasks.reduce((a, b) => (a.end_date! > b.end_date! ? a : b)).end_date!;
    while (day <= last) {
      if (isWorkingDay(day, res)) {
        let capacityLeft = dailyCap;
        for (const t of resTasks) {
          if (capacityLeft <= 1e-9) break;
          const rem = remaining.get(t.id) ?? 0;
          if (rem <= 0) continue;
          if (day < t.start_date! || day > t.end_date!) continue;
          const minDay = earliest.get(t.id);
          if (minDay && day < minDay) continue;
          const amount = Math.min(rem, capacityLeft);
          allocations.get(t.id)![day] = amount / dailyCap;
          remaining.set(t.id, rem - amount);
          capacityLeft -= amount;
        }
      }
      day = addDaysIso(day, 1);
    }

    for (const [tid, r] of remaining.entries()) {
      if (r > 0.01) unfinished.add(tid);
    }
  }

  return { allocations, unfinished };
}

// --- Dependency Cycle Detection ---

export function hasDependencyLoop(
  taskId: number,
  predecessorId: number,
  dependencies: Array<[number, number]>,
  parentMap?: Map<number, number | null>
): boolean {
  if (taskId === predecessorId) return true;

  const kids = new Map<number, number[]>();
  if (parentMap) {
    for (const [tid, pid] of parentMap.entries()) {
      if (pid && pid !== tid && parentMap.has(pid)) {
        const list = kids.get(pid);
        if (list) list.push(tid);
        else kids.set(pid, [tid]);
      }
    }
  }

  const subtree = (nid: number): Set<number> => {
    const out = new Set<number>();
    const stack = [nid];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (!out.has(cur)) {
        out.add(cur);
        for (const k of kids.get(cur) ?? []) stack.push(k);
      }
    }
    return out;
  };

  const succSub = subtree(taskId);
  const predSub = subtree(predecessorId);
  if (setsIntersect(succSub, predSub)) return true;

  const adj = new Map<number, Set<number>>();
  for (const [pred, succ] of dependencies) {
    const pSub = subtree(pred);
    const sSub = subtree(succ);
    if (setsIntersect(pSub, sSub)) continue;
    for (const p of pSub) {
      let set = adj.get(p);
      if (!set) {
        set = new Set();
        adj.set(p, set);
      }
      for (const s of sSub) set.add(s);
    }
  }

  const visited = new Set<number>();
  const queue = [...succSub];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (predSub.has(curr)) return true;
    if (!visited.has(curr)) {
      visited.add(curr);
      for (const next of adj.get(curr) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }
  }

  return false;
}

import {
  addDaysIso,
  allocateDaily,
  applySchedule,
  calculateTaskStress,
  dependencyViolated,
  findCriticalPath,
  hasDependencyLoop,
  todayIso,
  type StoredProject,
  type StoredResource,
  type StoredTask,
} from './localEngine';
import type { Dependency, Project, Resource, Task, TaskStatus } from './types';

const STORAGE_KEY = 'triangle_planner_db_v1';

interface LocalDb {
  nextProjectId: number;
  nextResourceId: number;
  nextTaskId: number;
  projects: StoredProject[];
  resources: StoredResource[];
  tasks: StoredTask[];
  dependencies: Dependency[];
}

export class LocalApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function createDemoDb(): LocalDb {
  const start = todayIso();
  return {
    nextProjectId: 2,
    nextResourceId: 3,
    nextTaskId: 6,
    projects: [
      {
        id: 1,
        name: 'Demo Project',
        source: 'local',
        deadline: addDaysIso(start, 28),
        max_legal_daily_hours: 10,
        default_task_effort: 20,
        default_task_duration_days: 10,
      },
    ],
    resources: [
      {
        id: 1,
        project_id: 1,
        name: 'Alex',
        source: 'local',
        external_id: null,
        capacity_per_week: 40,
        working_days_per_week: 5,
        unproductivity_factor: 0.05,
      },
      {
        id: 2,
        project_id: 1,
        name: 'Sam',
        source: 'local',
        external_id: null,
        capacity_per_week: 32,
        working_days_per_week: 4,
        unproductivity_factor: 0.05,
      },
    ],
    tasks: [
      {
        id: 1,
        project_id: 1,
        parent_task_id: null,
        title: 'Phase 1: Concept & Design',
        effort_hours: 40,
        start_date: start,
        end_date: addDaysIso(start, 10),
        assignee_id: null,
        status: 'IN_PROGRESS',
        fixed_variable: 'effort',
        is_parent: true,
        is_expanded: 1,
        order: 0,
        source: 'local',
      },
      {
        id: 2,
        project_id: 1,
        parent_task_id: 1,
        title: 'Requirements Workshop',
        effort_hours: 16,
        start_date: start,
        end_date: addDaysIso(start, 4),
        assignee_id: 1,
        status: 'DONE',
        fixed_variable: 'effort',
        is_parent: false,
        is_expanded: 1,
        order: 0,
        source: 'local',
      },
      {
        id: 3,
        project_id: 1,
        parent_task_id: 1,
        title: 'UI Wireframes',
        effort_hours: 24,
        start_date: addDaysIso(start, 5),
        end_date: addDaysIso(start, 10),
        assignee_id: 2,
        status: 'IN_PROGRESS',
        fixed_variable: 'effort',
        is_parent: false,
        is_expanded: 1,
        order: 1,
        source: 'local',
      },
      {
        id: 4,
        project_id: 1,
        parent_task_id: null,
        title: 'Implementation',
        effort_hours: 48,
        start_date: addDaysIso(start, 11),
        end_date: addDaysIso(start, 21),
        assignee_id: 1,
        status: 'TODO',
        fixed_variable: 'effort',
        is_parent: false,
        is_expanded: 1,
        order: 1,
        source: 'local',
      },
      {
        id: 5,
        project_id: 1,
        parent_task_id: null,
        title: 'Testing & Launch',
        effort_hours: 20,
        start_date: addDaysIso(start, 22),
        end_date: addDaysIso(start, 27),
        assignee_id: 2,
        status: 'TODO',
        fixed_variable: 'time',
        is_parent: false,
        is_expanded: 1,
        order: 2,
        source: 'local',
      },
    ],
    dependencies: [
      { predecessor_id: 2, successor_id: 3, is_enforced: 1 },
      { predecessor_id: 1, successor_id: 4, is_enforced: 1 },
      { predecessor_id: 4, successor_id: 5, is_enforced: 1 },
    ],
  };
}

function loadDb(): LocalDb {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LocalDb;
      if (parsed && Array.isArray(parsed.projects)) return parsed;
    }
  } catch {
    /* ignore corrupted localStorage and recreate demo */
  }
  const demo = createDemoDb();
  saveDb(demo);
  return demo;
}

function saveDb(db: LocalDb): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

export function resetLocalWorkspace(): void {
  const demo = createDemoDb();
  saveDb(demo);
}

function serializeProject(p: StoredProject): Project {
  return {
    id: p.id,
    name: p.name,
    source: p.source,
    deadline: p.deadline ?? null,
    max_legal_daily_hours: p.max_legal_daily_hours ?? 10,
    default_task_effort: p.default_task_effort ?? 20,
    default_task_duration_days: p.default_task_duration_days ?? 10,
  };
}

function serializeResource(r: StoredResource): Resource {
  return {
    id: r.id,
    name: r.name,
    capacity_per_week: r.capacity_per_week,
    working_days_per_week: r.working_days_per_week,
    unproductivity_factor: r.unproductivity_factor,
  };
}

function isDescendant(tasks: StoredTask[], ancestorId: number, nodeId: number | null): boolean {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const seen = new Set<number>();
  let cur = nodeId;
  while (cur !== null && !seen.has(cur)) {
    if (cur === ancestorId) return true;
    seen.add(cur);
    cur = byId.get(cur)?.parent_task_id ?? null;
  }
  return false;
}

type Params = Record<string, string | number | boolean | null | undefined>;

export async function handleLocalApi<T = unknown>(
  path: string,
  method: string = 'GET',
  json?: unknown,
  params?: Params
): Promise<T> {
  const db = loadDb();
  const m = method.toUpperCase();

  // --- Health ---
  if (path === '/health' && m === 'GET') {
    return { app: 'triangle', status: 'ok', mode: 'browser' } as T;
  }

  // --- Projects ---
  if (path === '/projects' && m === 'GET') {
    return db.projects.sort((a, b) => a.id - b.id).map(serializeProject) as T;
  }

  if (path === '/projects' && m === 'POST') {
    const name = String(params?.name ?? '').trim();
    if (!name) throw new LocalApiError(422, 'Project name cannot be empty.');
    const rawSource = String(params?.source ?? 'local');
    const source: Project['source'] = rawSource === 'jira' || rawSource === 'asana' ? rawSource : 'local';
    const proj: StoredProject = {
      id: db.nextProjectId++,
      name: name.slice(0, 200),
      source,
      deadline: null,
      max_legal_daily_hours: 10,
      default_task_effort: 20,
      default_task_duration_days: 10,
    };
    db.projects.push(proj);
    saveDb(db);
    return serializeProject(proj) as T;
  }

  if (path === '/projects/import' && m === 'POST') {
    const payload = json as Record<string, unknown> | null;
    const projData = payload && typeof payload === 'object' ? (payload.project as Record<string, unknown> | null) : null;
    if (!projData || typeof projData !== 'object') {
      throw new LocalApiError(400, "Invalid backup file: missing 'project' section.");
    }
    const asNum = (v: unknown, def: number): number => {
      if (v === null || v === undefined || v === '') return def;
      const n = Number(v);
      if (Number.isNaN(n)) throw new LocalApiError(400, `Invalid numeric value: ${String(v)}`);
      return n;
    };
    const rawName = String(projData.name ?? 'Imported Project').trim() || 'Imported Project';
    const rawSource = String(projData.source ?? 'local');
    const source: Project['source'] = rawSource === 'jira' || rawSource === 'asana' ? rawSource : 'local';
    const deadlineRaw = projData.deadline ? String(projData.deadline).slice(0, 10) : null;
    const newProj: StoredProject = {
      id: db.nextProjectId++,
      name: rawName.slice(0, 200),
      source,
      deadline: deadlineRaw && /^\d{4}-\d{2}-\d{2}$/.test(deadlineRaw) ? deadlineRaw : null,
      max_legal_daily_hours: Math.max(0.5, Math.min(24, asNum(projData.max_legal_daily_hours, 10))),
      default_task_effort: Math.max(0, asNum(projData.default_task_effort, 20)),
      default_task_duration_days: Math.max(1, Math.round(asNum(projData.default_task_duration_days, 10))),
    };
    db.projects.push(newProj);

    const resMap = new Map<number, number>();
    for (const r of (Array.isArray(payload?.resources) ? payload.resources : []) as Record<string, unknown>[]) {
      if (!r || typeof r !== 'object') continue;
      const newR: StoredResource = {
        id: db.nextResourceId++,
        project_id: newProj.id,
        name: String(r.name ?? 'Team Member').trim().slice(0, 200) || 'Team Member',
        source: r.source === 'jira' ? 'jira' : 'local',
        external_id: r.external_id ? String(r.external_id) : null,
        capacity_per_week: Math.max(0, Math.min(168, asNum(r.capacity_per_week, 40))),
        working_days_per_week: Math.max(1, Math.min(7, Math.round(asNum(r.working_days_per_week, 5)))),
        unproductivity_factor: Math.max(0, Math.min(0.95, asNum(r.unproductivity_factor, 0.05))),
      };
      db.resources.push(newR);
      if (r.id !== undefined && r.id !== null) resMap.set(Number(r.id), newR.id);
    }

    const taskMap = new Map<number, StoredTask>();
    const rawTasks = (Array.isArray(payload?.tasks) ? payload.tasks : []).filter(
      (t): t is Record<string, unknown> => Boolean(t && typeof t === 'object')
    );
    rawTasks.forEach((t, idx) => {
      const sRaw = t.start_date ? String(t.start_date).slice(0, 10) : todayIso();
      const s = /^\d{4}-\d{2}-\d{2}$/.test(sRaw) ? sRaw : todayIso();
      const eRaw = t.end_date ? String(t.end_date).slice(0, 10) : addDaysIso(s, 10);
      const e = /^\d{4}-\d{2}-\d{2}$/.test(eRaw) && eRaw >= s ? eRaw : s;
      const oldAss = t.assignee_id !== undefined && t.assignee_id !== null ? Number(t.assignee_id) : null;
      const fv = t.fixed_variable === 'time' ? 'time' : 'effort';
      const st: TaskStatus = t.status === 'IN_PROGRESS' || t.status === 'DONE' ? t.status : 'TODO';
      const newT: StoredTask = {
        id: db.nextTaskId++,
        project_id: newProj.id,
        parent_task_id: null,
        title: String(t.title ?? 'Untitled Task').trim().slice(0, 500) || 'Untitled Task',
        effort_hours: Math.max(0, asNum(t.effort_hours, 0)),
        start_date: s,
        end_date: e,
        assignee_id: oldAss !== null ? (resMap.get(oldAss) ?? null) : null,
        status: st,
        fixed_variable: fv,
        is_parent: false,
        is_expanded: t.is_expanded === 0 ? 0 : 1,
        order: Math.max(0, Math.round(asNum(t.order, idx))),
        source: t.source === 'jira' || t.source === 'asana' ? t.source : 'local',
      };
      db.tasks.push(newT);
      if (t.id !== undefined && t.id !== null) taskMap.set(Number(t.id), newT);
    });

    // Wire parents (cycle-safe)
    const wiredParents = new Map<number, number | null>([...taskMap.values()].map(t => [t.id, null]));
    for (const t of rawTasks) {
      if (t.id === undefined || t.id === null || t.parent_task_id === undefined || t.parent_task_id === null) continue;
      const child = taskMap.get(Number(t.id));
      const parent = taskMap.get(Number(t.parent_task_id));
      if (!child || !parent || child.id === parent.id) continue;
      let cur: number | null = parent.id;
      let cycle = false;
      const seen = new Set<number>();
      while (cur !== null && !seen.has(cur)) {
        if (cur === child.id) {
          cycle = true;
          break;
        }
        seen.add(cur);
        cur = wiredParents.get(cur) ?? null;
      }
      if (!cycle) {
        child.parent_task_id = parent.id;
        wiredParents.set(child.id, parent.id);
      }
    }

    // Wire dependencies (cycle-safe)
    const addedPairs: Array<[number, number]> = [];
    for (const d of (Array.isArray(payload?.dependencies) ? payload.dependencies : []) as Record<string, unknown>[]) {
      if (!d || typeof d !== 'object') continue;
      const pObj = d.predecessor_id != null ? taskMap.get(Number(d.predecessor_id)) : undefined;
      const sObj = d.successor_id != null ? taskMap.get(Number(d.successor_id)) : undefined;
      if (!pObj || !sObj) continue;
      if (addedPairs.some(([p, s]) => p === pObj.id && s === sObj.id)) continue;
      if (hasDependencyLoop(sObj.id, pObj.id, addedPairs, wiredParents)) continue;
      db.dependencies.push({
        predecessor_id: pObj.id,
        successor_id: sObj.id,
        is_enforced: d.is_enforced === 0 ? 0 : 1,
      });
      addedPairs.push([pObj.id, sObj.id]);
    }

    saveDb(db);
    return serializeProject(newProj) as T;
  }

  let match: RegExpMatchArray | null;

  // PUT /projects/{id}
  if ((match = path.match(/^\/projects\/(\d+)$/)) && m === 'PUT') {
    const pid = Number(match[1]);
    const proj = db.projects.find(p => p.id === pid);
    if (!proj) throw new LocalApiError(404, 'Project not found');
    const body = (json ?? {}) as Partial<Project>;
    if ('name' in body) {
      const trimmed = String(body.name ?? '').trim();
      if (!trimmed) throw new LocalApiError(422, 'Project name cannot be empty.');
      proj.name = trimmed.slice(0, 200);
    }
    if ('deadline' in body) proj.deadline = body.deadline ?? null;
    if ('max_legal_daily_hours' in body && body.max_legal_daily_hours !== undefined) {
      proj.max_legal_daily_hours = body.max_legal_daily_hours;
    }
    if ('default_task_effort' in body && body.default_task_effort !== undefined) {
      proj.default_task_effort = body.default_task_effort;
    }
    if ('default_task_duration_days' in body && body.default_task_duration_days !== undefined) {
      proj.default_task_duration_days = body.default_task_duration_days;
    }
    saveDb(db);
    return serializeProject(proj) as T;
  }

  // DELETE /projects/{id}
  if ((match = path.match(/^\/projects\/(\d+)$/)) && m === 'DELETE') {
    const pid = Number(match[1]);
    const idx = db.projects.findIndex(p => p.id === pid);
    if (idx === -1) throw new LocalApiError(404, 'Project not found');
    const taskIds = new Set(db.tasks.filter(t => t.project_id === pid).map(t => t.id));
    db.dependencies = db.dependencies.filter(d => !taskIds.has(d.predecessor_id) && !taskIds.has(d.successor_id));
    db.tasks = db.tasks.filter(t => t.project_id !== pid);
    db.resources = db.resources.filter(r => r.project_id !== pid);
    db.projects.splice(idx, 1);
    saveDb(db);
    return { status: 'deleted' } as T;
  }

  // GET /projects/{id}/export
  if ((match = path.match(/^\/projects\/(\d+)\/export$/)) && m === 'GET') {
    const pid = Number(match[1]);
    const proj = db.projects.find(p => p.id === pid);
    if (!proj) throw new LocalApiError(404, 'Project not found');
    const resources = db.resources.filter(r => r.project_id === pid).sort((a, b) => a.id - b.id);
    const tasks = db.tasks
      .filter(t => t.project_id === pid)
      .sort((a, b) => a.order - b.order || a.id - b.id);
    const taskIds = new Set(tasks.map(t => t.id));
    const deps = db.dependencies.filter(d => taskIds.has(d.successor_id));
    return {
      version: 1,
      exported_at: new Date().toISOString(),
      project: serializeProject(proj),
      resources,
      tasks,
      dependencies: deps,
    } as T;
  }

  // GET /projects/{id}/tasks
  if ((match = path.match(/^\/projects\/(\d+)\/tasks$/)) && m === 'GET') {
    const pid = Number(match[1]);
    const proj = db.projects.find(p => p.id === pid);
    if (!proj) throw new LocalApiError(404, 'Project not found');
    const tasks = db.tasks
      .filter(t => t.project_id === pid)
      .sort((a, b) => a.order - b.order || (a.start_date ?? '').localeCompare(b.start_date ?? ''));
    const resources = db.resources.filter(r => r.project_id === pid);
    const resMap = new Map(resources.map(r => [r.id, r]));
    const taskMap = new Map(tasks.map(t => [t.id, t]));
    const taskIds = new Set(tasks.map(t => t.id));
    const depList = db.dependencies.filter(d => taskIds.has(d.successor_id));

    const parentIds = applySchedule(tasks, depList);
    saveDb(db);

    const criticalIds = findCriticalPath(tasks, depList, parentIds);
    const { allocations, unfinished } = allocateDaily(tasks, resources, depList, parentIds);

    const result: Task[] = tasks.map(task => {
      const isParent = parentIds.has(task.id);
      const res = task.assignee_id ? resMap.get(task.assignee_id) : undefined;
      const reasons: string[] = [];
      let stress = 0;
      let illegal = false;
      if (!isParent) {
        [stress, illegal] = calculateTaskStress(task, res, proj);
        if (illegal) reasons.push('Over capacity / legal limit');
      }

      let linkViolation = false;
      const depsOut: Dependency[] = [];
      for (const d of depList) {
        if (d.successor_id !== task.id) continue;
        const violated = dependencyViolated(taskMap.get(d.predecessor_id), task);
        linkViolation = linkViolation || violated;
        depsOut.push({ ...d, is_violation: violated });
      }
      if (linkViolation) reasons.push('Link violation');
      if (unfinished.has(task.id)) reasons.push('Not enough capacity to finish the effort');

      return {
        id: task.id,
        title: task.title,
        effort_hours: task.effort_hours || 0,
        start_date: task.start_date,
        end_date: task.end_date,
        stress,
        is_illegal: Boolean(illegal || linkViolation || unfinished.has(task.id)),
        illegal_reason: reasons.length > 0 ? reasons.join('; ') : null,
        source: task.source,
        assignee_id: task.assignee_id,
        status: task.status ?? 'TODO',
        fixed_variable: task.fixed_variable,
        parent_task_id: task.parent_task_id,
        is_parent: isParent,
        is_expanded: task.is_expanded === 0 ? 0 : 1,
        order: task.order,
        is_critical: criticalIds.has(task.id),
        dependencies: depsOut,
        daily_allocations: isParent ? {} : (allocations.get(task.id) ?? {}),
      };
    });
    return result as T;
  }

  // POST /projects/{id}/tasks
  if ((match = path.match(/^\/projects\/(\d+)\/tasks$/)) && m === 'POST') {
    const pid = Number(match[1]);
    if (!db.projects.some(p => p.id === pid)) throw new LocalApiError(404, 'Project not found');
    const title = String(params?.title ?? '').trim();
    if (!title) throw new LocalApiError(422, 'Title cannot be empty.');
    const effort = Number(params?.effort ?? 0);
    const start = String(params?.start ?? todayIso()).slice(0, 10);
    const end = String(params?.end ?? start).slice(0, 10);
    if (end < start) throw new LocalApiError(422, 'End date must be on or after the start date.');
    const parentId =
      params?.parent_task_id !== undefined && params.parent_task_id !== null && params.parent_task_id !== ''
        ? Number(params.parent_task_id)
        : null;
    if (parentId !== null && !db.tasks.some(t => t.id === parentId && t.project_id === pid)) {
      throw new LocalApiError(400, 'Parent task not found in this project.');
    }
    const maxOrder = db.tasks
      .filter(t => t.project_id === pid)
      .reduce((mx, t) => Math.max(mx, t.order), -1);
    const newTask: StoredTask = {
      id: db.nextTaskId++,
      project_id: pid,
      parent_task_id: parentId,
      title: title.slice(0, 500),
      effort_hours: Math.max(0, effort),
      start_date: start,
      end_date: end,
      assignee_id: null,
      status: 'TODO',
      fixed_variable: 'effort',
      is_parent: false,
      is_expanded: 1,
      order: maxOrder + 1,
      source: 'local',
    };
    db.tasks.push(newTask);
    saveDb(db);
    return newTask as T;
  }

  // PUT /projects/{id}/tasks/reorder
  if ((match = path.match(/^\/projects\/(\d+)\/tasks\/reorder$/)) && m === 'PUT') {
    const pid = Number(match[1]);
    const items = (Array.isArray(json) ? json : []) as Array<{ id: number; order: number }>;
    for (const item of items) {
      const t = db.tasks.find(x => x.id === item.id && x.project_id === pid);
      if (!t) throw new LocalApiError(404, `Task ${item.id} not found in project`);
      t.order = item.order;
    }
    saveDb(db);
    return { status: 'reordered', count: items.length } as T;
  }

  // PUT /tasks/bulk-reassign
  if (path === '/tasks/bulk-reassign' && m === 'PUT') {
    const fromId = Number(params?.from_res_id);
    const toId = Number(params?.to_res_id);
    const src = db.resources.find(r => r.id === fromId);
    const dst = db.resources.find(r => r.id === toId);
    if (!src || !dst) throw new LocalApiError(404, 'Resource not found');
    if (src.project_id !== dst.project_id) throw new LocalApiError(400, 'Resources belong to different projects.');
    let count = 0;
    for (const t of db.tasks) {
      if (t.assignee_id === fromId) {
        t.assignee_id = toId;
        count++;
      }
    }
    saveDb(db);
    return { count } as T;
  }

  // PUT /tasks/{id}
  if ((match = path.match(/^\/tasks\/(\d+)$/)) && m === 'PUT') {
    const tid = Number(match[1]);
    const task = db.tasks.find(t => t.id === tid);
    if (!task) throw new LocalApiError(404, 'Task not found');
    const body = (json ?? {}) as Record<string, unknown>;
    const projTasks = db.tasks.filter(t => t.project_id === task.project_id);

    if ('parent_task_id' in body && body.parent_task_id !== null) {
      const pid = Number(body.parent_task_id);
      const parent = projTasks.find(t => t.id === pid);
      if (!parent) throw new LocalApiError(400, 'Parent task not found in this project.');
      if (isDescendant(projTasks, tid, pid)) {
        throw new LocalApiError(400, 'Cannot nest a task inside itself or its own descendant.');
      }
    }
    if ('assignee_id' in body && body.assignee_id !== null) {
      const rid = Number(body.assignee_id);
      if (!db.resources.some(r => r.id === rid && r.project_id === task.project_id)) {
        throw new LocalApiError(400, 'Assignee not found in this project.');
      }
    }

    const nextStart = 'start_date' in body ? String(body.start_date).slice(0, 10) : task.start_date;
    const nextEnd = 'end_date' in body ? String(body.end_date).slice(0, 10) : task.end_date;
    if (nextStart && nextEnd && nextEnd < nextStart) {
      throw new LocalApiError(422, 'End date must be on or after the start date.');
    }

    if ('title' in body) {
      const trimmed = String(body.title ?? '').trim();
      if (!trimmed) throw new LocalApiError(422, 'title cannot be empty');
      task.title = trimmed.slice(0, 500);
    }
    if ('effort_hours' in body) task.effort_hours = Math.max(0, Number(body.effort_hours));
    if ('start_date' in body) task.start_date = nextStart;
    if ('end_date' in body) task.end_date = nextEnd;
    if ('assignee_id' in body) task.assignee_id = body.assignee_id === null ? null : Number(body.assignee_id);
    if ('status' in body) task.status = body.status as TaskStatus;
    if ('fixed_variable' in body) task.fixed_variable = body.fixed_variable as StoredTask['fixed_variable'];
    if ('is_expanded' in body) task.is_expanded = body.is_expanded === 0 ? 0 : 1;
    if ('order' in body) task.order = Math.max(0, Number(body.order));

    if ('parent_task_id' in body) {
      const newPid = body.parent_task_id === null ? null : Number(body.parent_task_id);
      const oldPid = task.parent_task_id;
      task.parent_task_id = newPid;

      if (newPid !== null) {
        const pMap = new Map(projTasks.map(t => [t.id, t.parent_task_id]));
        pMap.set(task.id, newPid);
        const ancestors = new Set<number>();
        let cur: number | null = newPid;
        while (cur !== null && !ancestors.has(cur)) {
          ancestors.add(cur);
          cur = pMap.get(cur) ?? null;
        }
        const kids = new Map<number, number[]>();
        for (const [id, pid] of pMap.entries()) {
          if (pid !== null) {
            const list = kids.get(pid);
            if (list) list.push(id);
            else kids.set(pid, [id]);
          }
        }
        const sub = new Set<number>();
        const stack = [task.id];
        while (stack.length > 0) {
          const n = stack.pop()!;
          if (!sub.has(n)) {
            sub.add(n);
            for (const k of kids.get(n) ?? []) stack.push(k);
          }
        }
        const cleanedDeps = db.dependencies.filter(
          d =>
            !((ancestors.has(d.predecessor_id) && sub.has(d.successor_id)) ||
              (sub.has(d.predecessor_id) && ancestors.has(d.successor_id)))
        );
        const projTaskIds = new Set(pMap.keys());
        const projPairs: Array<[number, number]> = cleanedDeps
          .filter(d => projTaskIds.has(d.predecessor_id) && projTaskIds.has(d.successor_id))
          .map(d => [d.predecessor_id, d.successor_id]);
        for (let i = 0; i < projPairs.length; i++) {
          const [predId, succId] = projPairs[i];
          const others = [...projPairs.slice(0, i), ...projPairs.slice(i + 1)];
          if (hasDependencyLoop(succId, predId, others, pMap)) {
            task.parent_task_id = oldPid;
            throw new LocalApiError(
              400,
              'Cannot nest task here because existing dependencies would form a circular dependency.'
            );
          }
        }
        db.dependencies = cleanedDeps;
      }
    }

    saveDb(db);
    return task as T;
  }

  // DELETE /tasks/{id}
  if ((match = path.match(/^\/tasks\/(\d+)$/)) && m === 'DELETE') {
    const tid = Number(match[1]);
    const task = db.tasks.find(t => t.id === tid);
    if (!task) throw new LocalApiError(404, 'Task not found');
    for (const child of db.tasks) {
      if (child.parent_task_id === tid) child.parent_task_id = task.parent_task_id;
    }
    db.dependencies = db.dependencies.filter(d => d.predecessor_id !== tid && d.successor_id !== tid);
    db.tasks = db.tasks.filter(t => t.id !== tid);
    saveDb(db);
    return { status: 'deleted' } as T;
  }

  // Dependencies: POST / PUT / DELETE /tasks/{succ}/dependencies/{pred}
  if ((match = path.match(/^\/tasks\/(\d+)\/dependencies\/(\d+)$/))) {
    const succId = Number(match[1]);
    const predId = Number(match[2]);
    if (m === 'POST') {
      const enforced = params?.enforced === 0 || params?.enforced === '0' ? 0 : 1;
      if (succId === predId) throw new LocalApiError(400, 'A task cannot be its own predecessor.');
      const succ = db.tasks.find(t => t.id === succId);
      const pred = db.tasks.find(t => t.id === predId);
      if (!succ || !pred) throw new LocalApiError(404, 'Task not found');
      if (succ.project_id !== pred.project_id) throw new LocalApiError(400, 'Tasks belong to different projects.');
      const projTasks = db.tasks.filter(t => t.project_id === succ.project_id);
      if (isDescendant(projTasks, succId, predId) || isDescendant(projTasks, predId, succId)) {
        throw new LocalApiError(400, 'Cannot link a parent task with its own sub-task.');
      }
      const existing = db.dependencies.find(d => d.predecessor_id === predId && d.successor_id === succId);
      if (existing) {
        existing.is_enforced = enforced;
        saveDb(db);
        return { status: 'already linked' } as T;
      }
      const parentMap = new Map(projTasks.map(t => [t.id, t.parent_task_id]));
      const pairs: Array<[number, number]> = db.dependencies.map(d => [d.predecessor_id, d.successor_id]);
      if (hasDependencyLoop(succId, predId, pairs, parentMap)) {
        throw new LocalApiError(400, 'Circular dependency detected.');
      }
      db.dependencies.push({ predecessor_id: predId, successor_id: succId, is_enforced: enforced });
      saveDb(db);
      return { status: 'linked' } as T;
    }
    if (m === 'PUT') {
      const enforced = params?.enforced === 0 || params?.enforced === '0' ? 0 : 1;
      const dep = db.dependencies.find(d => d.predecessor_id === predId && d.successor_id === succId);
      if (dep) dep.is_enforced = enforced;
      saveDb(db);
      return { status: 'updated' } as T;
    }
    if (m === 'DELETE') {
      db.dependencies = db.dependencies.filter(d => !(d.predecessor_id === predId && d.successor_id === succId));
      saveDb(db);
      return { status: 'unlinked' } as T;
    }
  }

  // Resources
  if ((match = path.match(/^\/projects\/(\d+)\/resources$/)) && m === 'GET') {
    const pid = Number(match[1]);
    return db.resources
      .filter(r => r.project_id === pid)
      .sort((a, b) => a.id - b.id)
      .map(serializeResource) as T;
  }

  if ((match = path.match(/^\/projects\/(\d+)\/resources$/)) && m === 'POST') {
    const pid = Number(match[1]);
    if (!db.projects.some(p => p.id === pid)) throw new LocalApiError(404, 'Project not found');
    const name = String(params?.name ?? '').trim();
    if (!name) throw new LocalApiError(422, 'Name cannot be empty.');
    if (db.resources.some(r => r.project_id === pid && r.name === name)) {
      throw new LocalApiError(400, 'Name already exists');
    }
    const newRes: StoredResource = {
      id: db.nextResourceId++,
      project_id: pid,
      name: name.slice(0, 200),
      source: 'local',
      external_id: null,
      capacity_per_week: Math.max(0, Math.min(168, Number(params?.capacity ?? 40))),
      working_days_per_week: Math.max(1, Math.min(7, Math.round(Number(params?.days ?? 5)))),
      unproductivity_factor: 0.05,
    };
    db.resources.push(newRes);
    saveDb(db);
    return serializeResource(newRes) as T;
  }

  if ((match = path.match(/^\/resources\/(\d+)$/)) && m === 'PUT') {
    const rid = Number(match[1]);
    const res = db.resources.find(r => r.id === rid);
    if (!res) throw new LocalApiError(404, 'Resource not found');
    const body = (json ?? {}) as Partial<Resource>;
    if ('name' in body) {
      const trimmed = String(body.name ?? '').trim();
      if (!trimmed) throw new LocalApiError(422, 'Name cannot be empty.');
      if (db.resources.some(r => r.project_id === res.project_id && r.name === trimmed && r.id !== rid)) {
        throw new LocalApiError(400, 'Name already exists');
      }
      res.name = trimmed.slice(0, 200);
    }
    if ('capacity_per_week' in body && body.capacity_per_week !== undefined) {
      res.capacity_per_week = Math.max(0, Math.min(168, body.capacity_per_week));
    }
    if ('working_days_per_week' in body && body.working_days_per_week !== undefined) {
      res.working_days_per_week = Math.max(1, Math.min(7, Math.round(body.working_days_per_week)));
    }
    if ('unproductivity_factor' in body && body.unproductivity_factor !== undefined) {
      res.unproductivity_factor = Math.max(0, Math.min(0.95, body.unproductivity_factor));
    }
    saveDb(db);
    return serializeResource(res) as T;
  }

  if ((match = path.match(/^\/resources\/(\d+)$/)) && m === 'DELETE') {
    const rid = Number(match[1]);
    const idx = db.resources.findIndex(r => r.id === rid);
    if (idx === -1) throw new LocalApiError(404, 'Resource not found');
    if (db.tasks.some(t => t.assignee_id === rid)) {
      throw new LocalApiError(400, 'Reassign tasks first.');
    }
    db.resources.splice(idx, 1);
    saveDb(db);
    return { status: 'deleted' } as T;
  }

  // Jira config (stored locally in browser as preparation; live sync requires proxy/local backend)
  if ((match = path.match(/^\/projects\/(\d+)\/jira-config$/))) {
    const pid = Number(match[1]);
    const proj = db.projects.find(p => p.id === pid);
    if (!proj) throw new LocalApiError(404, 'Project not found');
    if (m === 'GET') {
      const cfg = { ...(proj.connection_config ?? {}) };
      cfg.has_token = Boolean(cfg.api_token);
      cfg.api_token = '';
      return cfg as T;
    }
    if (m === 'PUT') {
      const incoming = { ...((json ?? {}) as Record<string, unknown>) };
      delete incoming.has_token;
      const old = proj.connection_config ?? {};
      if (!incoming.api_token) incoming.api_token = old.api_token ?? '';
      proj.connection_config = incoming;
      saveDb(db);
      return { ...incoming, has_token: Boolean(incoming.api_token), api_token: '' } as T;
    }
  }

  if (/^\/projects\/\d+\/jira-(test|pull|push)$/.test(path) && m === 'POST') {
    throw new LocalApiError(
      501,
      'Live Jira sync is not active in browser-only mode yet (Jira blocks direct browser requests via CORS). Connect a Cloudflare Worker later or use the local app for Jira sync.'
    );
  }

  throw new LocalApiError(404, `Unknown endpoint: ${m} ${path}`);
}

import { beforeEach, describe, expect, it } from 'vitest';
import {
  allocateDaily,
  applySchedule,
  calculateTaskStress,
  findCriticalPath,
  getWorkingDaysInRange,
  hasDependencyLoop,
  type StoredProject,
  type StoredResource,
  type StoredTask,
} from './localEngine';
import { handleLocalApi, resetLocalWorkspace } from './localBackend';
import type { Project, Task } from './types';

function makeResource(overrides: Partial<StoredResource> = {}): StoredResource {
  return {
    id: 1,
    project_id: 1,
    name: 'Alex',
    source: 'local',
    external_id: null,
    capacity_per_week: 40,
    working_days_per_week: 5,
    unproductivity_factor: 0,
    ...overrides,
  };
}

function makeTask(overrides: Partial<StoredTask> = {}): StoredTask {
  return {
    id: 1,
    project_id: 1,
    parent_task_id: null,
    title: 'Task',
    effort_hours: 16,
    start_date: '2026-11-02',
    end_date: '2026-11-06',
    assignee_id: 1,
    status: 'TODO',
    fixed_variable: 'effort',
    is_parent: false,
    is_expanded: 1,
    order: 0,
    source: 'local',
    ...overrides,
  };
}

describe('localEngine', () => {
  it('counts working days accurately for 5, 6 and 7 day weeks', () => {
    const res5 = makeResource({ working_days_per_week: 5 });
    const res6 = makeResource({ working_days_per_week: 6 });
    const res7 = makeResource({ working_days_per_week: 7 });

    // Mon 2026-11-02 .. Sun 2026-11-08
    expect(getWorkingDaysInRange('2026-11-02', '2026-11-08', res5)).toBe(5);
    expect(getWorkingDaysInRange('2026-11-02', '2026-11-08', res6)).toBe(6);
    expect(getWorkingDaysInRange('2026-11-02', '2026-11-08', res7)).toBe(7);
  });

  it('flags tasks exceeding legal daily hours as illegal', () => {
    const proj: StoredProject = { id: 1, name: 'P', source: 'local', max_legal_daily_hours: 10 };
    const res = makeResource({ capacity_per_week: 40, working_days_per_week: 5, unproductivity_factor: 0 });
    const okTask = makeTask({ effort_hours: 40, start_date: '2026-11-02', end_date: '2026-11-06' });
    const illegalTask = makeTask({ effort_hours: 60, start_date: '2026-11-02', end_date: '2026-11-06' });

    const [okStress, okIllegal] = calculateTaskStress(okTask, res, proj);
    expect(okStress).toBeCloseTo(1.0);
    expect(okIllegal).toBe(false);

    const [badStress, badIllegal] = calculateTaskStress(illegalTask, res, proj);
    expect(badStress).toBeCloseTo(1.5);
    expect(badIllegal).toBe(true);
  });

  it('rolls up parent dates/effort and shifts enforced successors', () => {
    const parent = makeTask({ id: 1, effort_hours: 0, start_date: '2026-11-02', end_date: '2026-11-02' });
    const child = makeTask({
      id: 2,
      parent_task_id: 1,
      effort_hours: 16,
      start_date: '2026-11-02',
      end_date: '2026-11-04',
    });
    const succ = makeTask({
      id: 3,
      effort_hours: 8,
      start_date: '2026-11-02',
      end_date: '2026-11-03',
      fixed_variable: 'effort',
    });

    const parentIds = applySchedule([parent, child, succ], [
      { predecessor_id: 1, successor_id: 3, is_enforced: 1 },
    ]);

    expect(parentIds.has(1)).toBe(true);
    expect(parent.effort_hours).toBe(16);
    expect(parent.end_date).toBe('2026-11-04');
    expect(succ.start_date).toBe('2026-11-05');
    expect(succ.end_date).toBe('2026-11-06');
  });

  it('identifies critical path and unfinished capacity allocations', () => {
    const t1 = makeTask({ id: 1, start_date: '2026-11-02', end_date: '2026-11-04', effort_hours: 24, order: 0 });
    const t2 = makeTask({ id: 2, start_date: '2026-11-05', end_date: '2026-11-06', effort_hours: 30, order: 1 });
    const shortTask = makeTask({
      id: 3,
      start_date: '2026-11-02',
      end_date: '2026-11-02',
      effort_hours: 4,
      assignee_id: null,
      order: 2,
    });
    const deps = [{ predecessor_id: 1, successor_id: 2, is_enforced: 1 }];
    const critical = findCriticalPath([t1, t2, shortTask], deps, new Set());
    expect(critical.has(1)).toBe(true);
    expect(critical.has(2)).toBe(true);
    expect(critical.has(3)).toBe(false);

    const res = makeResource({ capacity_per_week: 40, working_days_per_week: 5, unproductivity_factor: 0 });
    const { unfinished } = allocateDaily([t1, t2, shortTask], [res], deps, new Set());
    // t2 needs 30h across 2 days (max 16h) -> unfinished
    expect(unfinished.has(2)).toBe(true);
    expect(unfinished.has(1)).toBe(false);
  });

  it('detects direct, transitive and hierarchy dependency loops', () => {
    expect(hasDependencyLoop(1, 3, [[1, 2], [2, 3]])).toBe(true);
    expect(hasDependencyLoop(4, 3, [[1, 2], [2, 3]])).toBe(false);
    expect(hasDependencyLoop(1, 1, [])).toBe(true);

    // Hierarchy cycle: parent 1 -> 3 and 3 -> child 2 (where 2 has parent 1)
    const parentMap = new Map<number, number | null>([
      [1, null],
      [2, 1],
      [3, null],
    ]);
    expect(hasDependencyLoop(2, 3, [[1, 3]], parentMap)).toBe(true);
  });
});

describe('localBackend', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLocalWorkspace();
  });

  it('supports export, import and indirect hierarchy cycle rejection', async () => {
    const p = await handleLocalApi<Project>('/projects', 'POST', undefined, { name: 'BrowserProj', source: 'local' });
    const a = await handleLocalApi<Task>(`/projects/${p.id}/tasks`, 'POST', undefined, {
      title: 'A',
      effort: 8,
      start: '2026-11-02',
      end: '2026-11-04',
    });
    const b = await handleLocalApi<Task>(`/projects/${p.id}/tasks`, 'POST', undefined, {
      title: 'B',
      effort: 8,
      start: '2026-11-02',
      end: '2026-11-04',
    });
    const c = await handleLocalApi<Task>(`/projects/${p.id}/tasks`, 'POST', undefined, {
      title: 'C',
      effort: 8,
      start: '2026-11-02',
      end: '2026-11-04',
    });

    await handleLocalApi(`/tasks/${c.id}/dependencies/${a.id}`, 'POST', undefined, { enforced: 1 });
    await handleLocalApi(`/tasks/${b.id}/dependencies/${c.id}`, 'POST', undefined, { enforced: 1 });

    // Nesting B under A would create A -> C -> B -> A
    await expect(handleLocalApi(`/tasks/${b.id}`, 'PUT', { parent_task_id: a.id })).rejects.toThrow(/circular/i);

    const exported = await handleLocalApi<Record<string, unknown>>(`/projects/${p.id}/export`, 'GET');
    const imported = await handleLocalApi<Project>('/projects/import', 'POST', exported);
    expect(imported.id).not.toBe(p.id);
    const impTasks = await handleLocalApi<Task[]>(`/projects/${imported.id}/tasks`, 'GET');
    expect(impTasks).toHaveLength(3);
  });
});

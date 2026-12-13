export interface Project {
  id: number;
  name: string;
  source: 'local' | 'jira' | 'asana';
  deadline?: string | null;
  max_legal_daily_hours?: number;
  default_task_effort?: number;
  default_task_duration_days?: number;
}

export interface Resource {
  id: number;
  name: string;
  capacity_per_week: number;
  working_days_per_week: number;
  unproductivity_factor: number;
}

export interface Dependency {
  predecessor_id: number;
  successor_id: number;
  is_enforced: number;
  /** computed by the backend (single definition of a finish-to-start violation) */
  is_violation?: boolean;
}

export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE';

export interface Task {
  id: number;
  title: string;
  effort_hours: number;
  start_date: string | null;
  end_date: string | null;
  stress: number;
  is_illegal?: boolean;
  illegal_reason?: string | null;
  source: 'local' | 'jira' | 'asana';
  assignee_id?: number | null;
  status?: TaskStatus;
  parent_task_id?: number | null;
  is_parent?: boolean;
  is_expanded?: number;
  fixed_variable: 'effort' | 'time' | 'resource';
  daily_allocations?: Record<string, number>;
  dependencies: Dependency[];
  order: number;
  is_critical?: boolean;
}

/** Fields the PUT /tasks/{id} endpoint accepts. null is meaningful (e.g. parent_task_id: null = move to root). */
export type TaskPatch = Partial<Omit<Task, 'parent_task_id' | 'assignee_id'>> & {
  parent_task_id?: number | null;
  assignee_id?: number | null;
};

/** Must match the row height in App.css (explorer rows and gantt rows). */
export const ROW_HEIGHT = 40;

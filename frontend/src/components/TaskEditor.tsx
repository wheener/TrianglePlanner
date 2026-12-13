import { useCallback, useEffect, useRef, useState } from 'react';
import type { Resource, Task, TaskPatch, TaskStatus } from '../types';

interface Props {
  task: Task;
  tasks: Task[];
  resources: Resource[];
  efficiencyLoss: number;
  onPatch: (patch: TaskPatch) => void;
  onAddSubtask: () => void;
  onLink: (predId: number) => void;
  onUnlink: (predId: number) => void;
  onEnforce: (predId: number, enforced: number) => void;
  onSplit: (overrideEffort?: number) => void;
  onDelete: () => void;
  onClose: () => void;
}

export function TaskEditor({
  task,
  tasks,
  resources,
  efficiencyLoss,
  onPatch,
  onAddSubtask,
  onLink,
  onUnlink,
  onEnforce,
  onSplit,
  onDelete,
  onClose,
}: Props) {
  // Text/number fields keep a local draft and are saved on blur or modal close (Done / Overlay / ESC).
  const [title, setTitle] = useState(task.title);
  const [effort, setEffort] = useState(String(task.effort_hours ?? 0));
  const titleRef = useRef(title);
  const effortRef = useRef(effort);
  useEffect(() => {
    titleRef.current = title;
  }, [title]);
  useEffect(() => {
    effortRef.current = effort;
  }, [effort]);
  useEffect(() => setTitle(task.title), [task.title]);
  useEffect(() => setEffort(String(task.effort_hours ?? 0)), [task.effort_hours]);

  const locked = !!task.is_parent; // dates + effort of parents are rolled up from their children

  const commitTitle = () => {
    const t = title.trim();
    if (!t) {
      setTitle(task.title);
      return;
    }
    if (t !== task.title) onPatch({ title: t });
  };
  const commitEffort = () => {
    if (locked) return;
    const n = parseFloat(effort);
    if (Number.isNaN(n) || n < 0) {
      setEffort(String(task.effort_hours ?? 0));
      return;
    }
    if (n !== task.effort_hours) onPatch({ effort_hours: n });
  };

  const handleClose = useCallback(() => {
    const patch: TaskPatch = {};
    const t = titleRef.current.trim();
    if (t && t !== task.title) {
      patch.title = t;
    }
    if (!locked) {
      const n = parseFloat(effortRef.current);
      if (!Number.isNaN(n) && n >= 0 && n !== task.effort_hours) {
        patch.effort_hours = n;
      }
    }
    if (Object.keys(patch).length > 0) {
      onPatch(patch);
    }
    onClose();
  }, [locked, task.title, task.effort_hours, onPatch, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const successors = tasks.filter(t => t.dependencies.some(d => d.predecessor_id === task.id));

  const byId = new Map(tasks.map(t => [t.id, t]));
  const isAncestor = (ancId: number, nodeId: number): boolean => {
    const seen = new Set<number>();
    let cur = byId.get(nodeId)?.parent_task_id ?? null;
    while (cur && !seen.has(cur)) {
      if (cur === ancId) return true;
      seen.add(cur);
      cur = byId.get(cur)?.parent_task_id ?? null;
    }
    return false;
  };

  const isRelatedInHierarchy = (otherId: number): boolean =>
    isAncestor(otherId, task.id) || isAncestor(task.id, otherId);

  const validParents = tasks.filter(t => t.id !== task.id && !isAncestor(task.id, t.id));

  return (
    <div className="modal-overlay" onClick={handleClose}>
      <div className="modal-content" style={{ width: '620px' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <h3 className="modal-title" style={{ margin: 0 }}>
            Edit Task Details
          </h3>
          <button className="secondary-btn" style={{ padding: '6px 12px', fontSize: '0.78rem' }} onClick={onAddSubtask}>
            + Add Sub-task
          </button>
        </div>

        <div className="form-row">
          <div className="form-group" style={{ flex: 2 }}>
            <label>Task Name</label>
            <input
              value={title}
              onChange={e => setTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={e => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          </div>
          <div className="form-group flex-1">
            <label>Status</label>
            <select
              value={task.status ?? 'TODO'}
              onChange={e => onPatch({ status: e.target.value as TaskStatus })}
            >
              <option value="TODO">To Do</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="DONE">Done</option>
            </select>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group flex-1">
            <label>Start Date</label>
            <input
              type="date"
              disabled={locked}
              value={task.start_date ?? ''}
              onChange={e => e.target.value && onPatch({ start_date: e.target.value })}
            />
          </div>
          <div className="form-group flex-1">
            <label>End Date</label>
            <input
              type="date"
              disabled={locked}
              value={task.end_date ?? ''}
              onChange={e => e.target.value && onPatch({ end_date: e.target.value })}
            />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group flex-1">
            <label>Effort (Hours)</label>
            <input
              type="number"
              min="0"
              disabled={locked}
              value={effort}
              onChange={e => setEffort(e.target.value)}
              onBlur={commitEffort}
              onKeyDown={e => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          </div>
          <div className="form-group flex-1">
            <label>Assignee</label>
            <select
              value={task.assignee_id ?? ''}
              onChange={e => onPatch({ assignee_id: e.target.value ? parseInt(e.target.value, 10) : null })}
            >
              <option value="">— Unassigned —</option>
              {resources.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-group">
          <label>Parent Task (Indentation / Hierarchy)</label>
          <select
            value={task.parent_task_id ?? ''}
            onChange={e => onPatch({ parent_task_id: e.target.value ? parseInt(e.target.value, 10) : null })}
          >
            <option value="">— Root Level (No Parent) —</option>
            {validParents.map(p => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>

        {locked && (
          <p style={{ fontSize: '0.75rem', color: 'var(--muted-color)', marginBottom: '12px' }}>
            This is a parent task: its dates and effort are rolled up from its sub-tasks.
          </p>
        )}

        <div className="form-group">
          <label>Triangle Variable</label>
          <div className="radio-group-modern">
            <label className={task.fixed_variable === 'effort' ? 'active' : ''}>
              <input
                type="radio"
                name="fix"
                checked={task.fixed_variable === 'effort'}
                onChange={() => onPatch({ fixed_variable: 'effort' })}
              />{' '}
              Effort Fixed
            </label>
            <label className={task.fixed_variable === 'time' ? 'active' : ''}>
              <input
                type="radio"
                name="fix"
                checked={task.fixed_variable === 'time'}
                onChange={() => onPatch({ fixed_variable: 'time' })}
              />{' '}
              Time Fixed
            </label>
          </div>
        </div>

        <hr style={{ margin: '18px 0', border: 'none', borderBottom: '1px solid var(--border-color)' }} />
        <h4 style={{ fontSize: '0.85rem', marginBottom: '10px', color: 'var(--primary-color)' }}>
          Predecessors (Blocks This Task)
        </h4>
        <div className="dependency-list" style={{ maxHeight: '120px', overflowY: 'auto', marginBottom: '12px' }}>
          {task.dependencies.map(dep => {
            const pred = tasks.find(t => t.id === dep.predecessor_id);
            return (
              <div
                key={dep.predecessor_id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  marginBottom: '6px',
                  background: 'var(--background-light)',
                  border: '1px solid var(--border-color)',
                  padding: '6px 10px',
                  borderRadius: '6px',
                }}
              >
                <span style={{ flex: 1, fontSize: '0.8rem', fontWeight: 500 }}>{pred?.title || 'Unknown'}</span>
                <label style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={dep.is_enforced === 1}
                    onChange={e => onEnforce(dep.predecessor_id, e.target.checked ? 1 : 0)}
                  />{' '}
                  Enforce
                </label>
                <button
                  onClick={() => onUnlink(dep.predecessor_id)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--danger-color)', fontWeight: 700 }}
                  title="Remove link"
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
        <div className="form-row">
          <select
            style={{ flex: 1, padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--border-color)' }}
            value=""
            onChange={e => e.target.value && onLink(parseInt(e.target.value, 10))}
          >
            <option value="">+ Add Predecessor...</option>
            {tasks
              .filter(
                t =>
                  t.id !== task.id &&
                  !task.dependencies.some(d => d.predecessor_id === t.id) &&
                  !isRelatedInHierarchy(t.id)
              )
              .map(t => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
          </select>
        </div>

        {successors.length > 0 && (
          <div className="form-group" style={{ marginTop: '14px' }}>
            <label>Successors (Blocked By This Task)</label>
            <div style={{ fontSize: '0.78rem', color: 'var(--secondary-color)', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {successors.map(t => (
                <span
                  key={t.id}
                  style={{ background: 'var(--surface-subtle)', padding: '2px 8px', borderRadius: '999px' }}
                >
                  → {t.title}
                </span>
              ))}
            </div>
          </div>
        )}

        {!locked && (task.is_illegal || task.stress > 1.0) && (
          <div className="split-task-box">
            <p style={{ fontSize: '0.8rem', marginBottom: '8px' }}>
              <b>Planning Alert:</b> This task is overloaded ({Math.round((task.stress || 0) * 100)}%). Split it into 2
              grouped sub-tasks across team members:
            </p>
            <button
              className="split-btn"
              onClick={() => {
                const parsed = parseFloat(effort);
                onSplit(!Number.isNaN(parsed) && parsed >= 0 ? parsed : undefined);
              }}
            >
              Split Task (+{(efficiencyLoss * 100).toFixed(0)}% overhead)
            </button>
          </div>
        )}
        <div className="modal-actions">
          <button
            className="secondary-btn"
            onClick={onDelete}
            style={{ marginRight: 'auto', color: 'var(--danger-color)', borderColor: '#fecaca' }}
          >
            Delete Task
          </button>
          <button className="primary-btn" onClick={handleClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

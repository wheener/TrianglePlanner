import { useEffect, useState } from 'react';
import type { Project, Resource, TaskStatus } from '../types';

export function NewProjectModal({ canCancel, onCreate, onCancel }: {
  canCancel: boolean;
  onCreate: (name: string, source: Project['source']) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [source, setSource] = useState<Project['source']>('local');
  const valid = name.trim().length > 0;

  useEffect(() => {
    if (!canCancel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canCancel, onCancel]);

  return (
    <div className="modal-overlay" onClick={canCancel ? onCancel : undefined}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <h3 className="modal-title">Create New Project</h3>
        <div className="form-group">
          <label>Project Name</label>
          <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="E.g. Website Redesign"
            onKeyDown={e => { if (e.key === 'Enter' && valid) onCreate(name.trim(), source); }} />
        </div>
        <div className="form-group">
          <label>Source</label>
          <select value={source} onChange={e => setSource(e.target.value as Project['source'])}>
            <option value="local">Local Only</option>
            <option value="jira">Jira Synchronized</option>
          </select>
        </div>
        <div className="modal-actions">
          <button className="primary-btn" disabled={!valid} onClick={() => onCreate(name.trim(), source)}>Create Project</button>
          {canCancel && <button className="secondary-btn" onClick={onCancel}>Cancel</button>}
        </div>
      </div>
    </div>
  );
}

export function ReassignModal({ fromId, resources, onConfirm, onClose }: {
  fromId: number;
  resources: Resource[];
  onConfirm: (fromId: number, toId: number) => void;
  onClose: () => void;
}) {
  const others = resources.filter(r => r.id !== fromId);
  const [toId, setToId] = useState<number | ''>(others[0]?.id ?? '');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <h3 className="modal-title">Reassign Tasks &amp; Delete Member</h3>
        <p style={{ fontSize: '0.85rem', marginBottom: '16px', color: '#5e6c84' }}>
          This team member has active tasks. Select who should take over their tasks:
        </p>
        {others.length > 0 ? (
          <div>
            <div className="form-group">
              <label>Select Recipient</label>
              <select value={toId} onChange={e => setToId(e.target.value ? parseInt(e.target.value) : '')}>
                {others.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
            <div className="modal-actions">
              <button className="primary-btn" disabled={toId === ''} onClick={() => toId !== '' && onConfirm(fromId, toId)}>Reassign &amp; Delete</button>
              <button className="secondary-btn" onClick={onClose}>Cancel</button>
            </div>
          </div>
        ) : (
          <div>
            <p style={{ fontSize: '0.85rem', color: 'var(--danger-color)', marginBottom: '16px' }}>
              No other team members exist. Please create another team member first to reassign these tasks.
            </p>
            <div className="modal-actions"><button className="secondary-btn" onClick={onClose}>Close</button></div>
          </div>
        )}
      </div>
    </div>
  );
}

export interface CreateTaskDraft {
  title: string;
  start_date: string;
  end_date: string;
  effort_hours: number;
  assignee_id: number | null;
  status: TaskStatus;
  fixed_variable: 'effort' | 'time';
  parent_task_id: number | null;
}

export function CreateTaskModal({
  initialStart,
  initialEnd,
  defaultEffort,
  parentTaskId,
  parentTitle,
  resources,
  onCreate,
  onCancel,
}: {
  initialStart: string;
  initialEnd: string;
  defaultEffort: number;
  parentTaskId: number | null;
  parentTitle?: string;
  resources: Resource[];
  onCreate: (draft: CreateTaskDraft) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(parentTaskId ? 'New Sub-task' : '');
  const [startDate, setStartDate] = useState(initialStart);
  const [endDate, setEndDate] = useState(initialEnd);
  const [effort, setEffort] = useState(String(defaultEffort));
  const [assigneeId, setAssigneeId] = useState<number | null>(resources[0]?.id ?? null);
  const [status, setStatus] = useState<TaskStatus>('TODO');
  const [fixedVar, setFixedVar] = useState<'effort' | 'time'>('effort');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const parsedEffort = parseFloat(effort);
  const valid =
    title.trim().length > 0 &&
    Boolean(startDate) &&
    Boolean(endDate) &&
    endDate >= startDate &&
    !Number.isNaN(parsedEffort) &&
    parsedEffort >= 0;

  const submit = () => {
    if (!valid) return;
    onCreate({
      title: title.trim(),
      start_date: startDate,
      end_date: endDate,
      effort_hours: parsedEffort,
      assignee_id: assigneeId,
      status,
      fixed_variable: fixedVar,
      parent_task_id: parentTaskId,
    });
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal-content" style={{ width: '520px' }} onClick={e => e.stopPropagation()}>
        <h3 className="modal-title">
          {parentTitle ? `New Sub-task in "${parentTitle}"` : 'Create New Task'}
        </h3>

        <div className="form-row">
          <div className="form-group" style={{ flex: 2 }}>
            <label>Task Name</label>
            <input
              autoFocus
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="e.g. Design API"
              onKeyDown={e => {
                if (e.key === 'Enter' && valid) submit();
              }}
            />
          </div>
          <div className="form-group flex-1">
            <label>Status</label>
            <select value={status} onChange={e => setStatus(e.target.value as TaskStatus)}>
              <option value="TODO">To Do</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="DONE">Done</option>
            </select>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group flex-1">
            <label>Start Date</label>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
          </div>
          <div className="form-group flex-1">
            <label>End Date</label>
            <input type="date" value={endDate} min={startDate} onChange={e => setEndDate(e.target.value)} />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group flex-1">
            <label>Effort (Hours)</label>
            <input
              type="number"
              min="0"
              value={effort}
              onChange={e => setEffort(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && valid) submit();
              }}
            />
          </div>
          <div className="form-group flex-1">
            <label>Assignee</label>
            <select
              value={assigneeId ?? ''}
              onChange={e => setAssigneeId(e.target.value ? parseInt(e.target.value, 10) : null)}
            >
              <option value="">- Unassigned -</option>
              {resources.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-group">
          <label>Triangle Variable</label>
          <div className="radio-group-modern">
            <label className={fixedVar === 'effort' ? 'active' : ''}>
              <input
                type="radio"
                name="create-fix"
                checked={fixedVar === 'effort'}
                onChange={() => setFixedVar('effort')}
              />{' '}
              Effort Fixed
            </label>
            <label className={fixedVar === 'time' ? 'active' : ''}>
              <input
                type="radio"
                name="create-fix"
                checked={fixedVar === 'time'}
                onChange={() => setFixedVar('time')}
              />{' '}
              Time Fixed
            </label>
          </div>
        </div>

        <div className="modal-actions">
          <button className="secondary-btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="primary-btn" disabled={!valid} onClick={submit}>
            Create Task
          </button>
        </div>
      </div>
    </div>
  );
}

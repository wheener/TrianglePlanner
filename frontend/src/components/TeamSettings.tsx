import { Fragment, useEffect, useState } from 'react';
import type { Project, Resource } from '../types';

interface Props {
  project?: Project;
  onUpdateProject?: (updates: Partial<Omit<Project, 'id' | 'source'>>) => Promise<void>;
  resources: Resource[];
  efficiencyLoss: number;
  onEfficiencyLossChange: (v: number) => void;
  onUpdate: (id: number, updates: Partial<Omit<Resource, 'id'>>) => Promise<void>;
  onAdd: () => void;
  onDelete: (id: number) => void;
  onExportAll?: () => void;
  onResetWorkspace?: () => void;
  onClose: () => void;
}

interface NumberCellProps {
  value: number;
  step?: string;
  min: number;
  max: number;
  onCommit: (n: number) => Promise<void>;
}

// Local text draft: an empty/invalid value is reverted instead of being sent to the server as NaN/null.
function NumberCell({ value, step, min, max, onCommit }: NumberCellProps) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      step={step}
      min={min}
      max={max}
      value={text}
      onChange={e => setText(e.target.value)}
      onBlur={async () => {
        const n = parseFloat(text);
        if (Number.isNaN(n) || n < min || n > max || n === value) {
          setText(String(value));
          return;
        }
        await onCommit(n);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function NameCell({ value, onCommit }: { value: string; onCommit: (s: string) => Promise<void> }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      value={text}
      onChange={e => setText(e.target.value)}
      onBlur={async () => {
        const t = text.trim();
        if (!t || t === value) {
          setText(value);
          return;
        }
        await onCommit(t);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

export function TeamSettings({
  project,
  onUpdateProject,
  resources,
  efficiencyLoss,
  onEfficiencyLossChange,
  onUpdate,
  onAdd,
  onDelete,
  onExportAll,
  onResetWorkspace,
  onClose,
}: Props) {
  // Bumped after a rejected update so every cell remounts with the server's value.
  const [version, setVersion] = useState(0);
  const update = async (id: number, updates: Partial<Omit<Resource, 'id'>>) => {
    try {
      await onUpdate(id, updates);
    } catch {
      setVersion(v => v + 1);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content settings-modal large" style={{ width: '780px' }} onClick={e => e.stopPropagation()}>
        <h3 className="modal-title">Project &amp; Team Capacity Settings</h3>
        <div className="settings-scroll-area">
          {project && onUpdateProject && (
            <div
              style={{
                marginBottom: '20px',
                padding: '14px 16px',
                background: 'var(--background-light)',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
              }}
            >
              <div
                style={{
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  color: 'var(--muted-color)',
                  marginBottom: '10px',
                }}
              >
                Project Rules &amp; New Task Defaults
              </div>
              <div className="form-row" style={{ alignItems: 'center' }}>
                <div className="form-group flex-1" style={{ marginBottom: 0 }}>
                  <label>Project Deadline</label>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <input
                      type="date"
                      value={project.deadline ?? ''}
                      onChange={e => onUpdateProject({ deadline: e.target.value || null })}
                    />
                    {project.deadline && (
                      <button
                        className="secondary-btn"
                        style={{ padding: '4px 8px' }}
                        title="Clear deadline"
                        onClick={() => onUpdateProject({ deadline: null })}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
                <div className="form-group flex-1" style={{ marginBottom: 0 }}>
                  <label>Max Legal Daily (h)</label>
                  <NumberCell
                    value={project.max_legal_daily_hours ?? 10}
                    step="0.5"
                    min={1}
                    max={24}
                    onCommit={n => onUpdateProject({ max_legal_daily_hours: n })}
                  />
                </div>
                <div className="form-group flex-1" style={{ marginBottom: 0 }}>
                  <label>Default Effort (h)</label>
                  <NumberCell
                    value={project.default_task_effort ?? 20}
                    min={0}
                    max={10000}
                    onCommit={n => onUpdateProject({ default_task_effort: n })}
                  />
                </div>
                <div className="form-group flex-1" style={{ marginBottom: 0 }}>
                  <label>Default Duration (d)</label>
                  <NumberCell
                    value={project.default_task_duration_days ?? 10}
                    min={1}
                    max={3650}
                    onCommit={n => onUpdateProject({ default_task_duration_days: Math.round(n) })}
                  />
                </div>
              </div>
            </div>
          )}

          <div
            className="efficiency-info"
            style={{
              marginBottom: '18px',
              padding: '10px 14px',
              background: 'var(--background-light)',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <label style={{ fontWeight: 600, fontSize: '0.8rem' }}>
              Task Splitting Efficiency Loss (overhead when splitting overloaded tasks):
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="1"
              value={efficiencyLoss}
              onChange={e => {
                const n = parseFloat(e.target.value);
                if (!Number.isNaN(n)) onEfficiencyLossChange(n);
              }}
              style={{
                width: '76px',
                padding: '6px 8px',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
              }}
            />
          </div>

          <div className="resource-edit-grid">
            <div className="grid-header">Name</div>
            <div className="grid-header">Weekly Hours</div>
            <div className="grid-header">Days / Week</div>
            <div className="grid-header">Unproductivity</div>
            <div></div>
            {resources.map(res => (
              <Fragment key={`${res.id}-${version}`}>
                <div className="res-name-cell">
                  <NameCell value={res.name} onCommit={s => update(res.id, { name: s })} />
                </div>
                <div className="res-input-cell">
                  <NumberCell
                    value={res.capacity_per_week}
                    min={0}
                    max={168}
                    onCommit={n => update(res.id, { capacity_per_week: n })}
                  />
                  <span className="unit-label">h</span>
                </div>
                <div className="res-input-cell">
                  <NumberCell
                    value={res.working_days_per_week}
                    min={1}
                    max={7}
                    onCommit={n => update(res.id, { working_days_per_week: Math.round(n) })}
                  />
                </div>
                <div className="res-input-cell">
                  <NumberCell
                    value={res.unproductivity_factor}
                    step="0.01"
                    min={0}
                    max={0.95}
                    onCommit={n => update(res.id, { unproductivity_factor: n })}
                  />
                </div>
                <div className="res-action-cell">
                  <button className="delete-btn" onClick={() => onDelete(res.id)} title="Delete team member">
                    ✕
                  </button>
                </div>
              </Fragment>
            ))}
          </div>
          <button className="add-person-btn" onClick={onAdd}>
            + Add Team Member
          </button>
        </div>
        <div className="modal-actions">
          <div style={{ display: 'flex', gap: '8px', marginRight: 'auto' }}>
            {onExportAll && (
              <button
                className="secondary-btn"
                onClick={onExportAll}
                title="Download all projects in one JSON backup file"
              >
                Export All Projects
              </button>
            )}
            {onResetWorkspace && (
              <button
                className="secondary-btn"
                onClick={onResetWorkspace}
                style={{ color: 'var(--danger-color)', borderColor: '#fecaca' }}
                title="Clear browser storage and restore Demo Project"
              >
                Reset Browser Data
              </button>
            )}
          </div>
          <button className="primary-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

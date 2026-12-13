import { useEffect, useState } from 'react';
import type { Project, Resource } from '../types';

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

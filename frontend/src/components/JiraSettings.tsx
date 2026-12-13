import { useEffect, useState } from 'react';
import { api, errorMessage, IS_STANDALONE } from '../api';

interface JiraConfig {
  jira_url?: string;
  username?: string;
  api_token?: string;
  has_token?: boolean;
  jira_project_key?: string;
  effort_field?: string;
  story_points_field?: string;
  hours_per_story_point?: number;
  assignee_field?: string;
}

interface Props {
  projectId: number;
  onClose: () => void;
  onError: (msg: string) => void;
  onNotify?: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

export function JiraSettings({ projectId, onClose, onError, onNotify }: Props) {
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState(''); // blank = keep the token already stored on the server
  const [hasToken, setHasToken] = useState(false);
  const [projectKey, setProjectKey] = useState('');
  const [effortField, setEffortField] = useState('Original Estimate');
  const [spField, setSpField] = useState('customfield_10016');
  const [hoursPerSp, setHoursPerSp] = useState('8');
  const [assigneeField, setAssigneeField] = useState('Account ID');

  useEffect(() => {
    api<JiraConfig>(`/projects/${projectId}/jira-config`)
      .then(cfg => {
        setUrl(cfg.jira_url || '');
        setUsername(cfg.username || '');
        setHasToken(!!cfg.has_token);
        setProjectKey(cfg.jira_project_key || '');
        setEffortField(cfg.effort_field || 'Original Estimate');
        setSpField(cfg.story_points_field || 'customfield_10016');
        setHoursPerSp(String(cfg.hours_per_story_point ?? 8));
        setAssigneeField(cfg.assignee_field || 'Account ID');
      })
      .catch(e => onError(errorMessage(e)));
  }, [projectId, onError]);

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

  const buildConfig = (): JiraConfig => ({
    jira_url: url.trim(),
    username: username.trim(),
    api_token: token,
    jira_project_key: projectKey.trim(),
    effort_field: effortField,
    story_points_field: spField.trim() || 'customfield_10016',
    hours_per_story_point: Math.max(0.25, parseFloat(hoursPerSp) || 8),
    assignee_field: assigneeField,
  });

  const test = async () => {
    try {
      const data = await api<{ user: string }>(`/projects/${projectId}/jira-test`, {
        method: 'POST',
        json: buildConfig(),
      });
      const msg = `Connection successful! Authenticated as: ${data.user}`;
      if (onNotify) onNotify(msg, 'success');
      else alert(msg);
    } catch (e) {
      const msg = `Connection failed: ${errorMessage(e)}`;
      if (onNotify) onNotify(msg, 'error');
      else alert(msg);
    }
  };

  const save = async () => {
    try {
      await api(`/projects/${projectId}/jira-config`, { method: 'PUT', json: buildConfig() });
      if (onNotify) onNotify('Jira configuration saved.', 'success');
      else alert('Jira configuration saved successfully.');
      onClose();
    } catch (e) {
      const msg = `Failed to save: ${errorMessage(e)}`;
      if (onNotify) onNotify(msg, 'error');
      else alert(msg);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" style={{ width: '600px' }} onClick={e => e.stopPropagation()}>
        <h3 className="modal-title">Jira Integration Settings</h3>
        {IS_STANDALONE && (
          <div
            style={{
              marginBottom: '14px',
              padding: '10px 12px',
              borderRadius: '8px',
              background: 'var(--warning-soft)',
              border: '1px solid #fde68a',
              color: '#92400e',
              fontSize: '0.78rem',
            }}
          >
            <b>Browser-Only Mode (GitHub Pages):</b> You can already prepare and save your Jira settings here. Live
            Pull/Push requires a small proxy (e.g. Cloudflare Worker) or the local desktop launcher because Jira blocks
            direct browser requests (CORS).
          </div>
        )}
        <div className="jira-settings-container">
          <div className="form-group">
            <label>Jira Instance URL</label>
            <input
              value={url}
              onChange={e => setUrl(e.target.value)}
              placeholder="https://your-domain.atlassian.net"
            />
          </div>
          <div className="form-row">
            <div className="form-group flex-1">
              <label>Jira Username / Email</label>
              <input value={username} onChange={e => setUsername(e.target.value)} placeholder="name@company.com" />
            </div>
            <div className="form-group flex-1">
              <label>Jira Project Key</label>
              <input value={projectKey} onChange={e => setProjectKey(e.target.value)} placeholder="e.g. PROJ" />
            </div>
          </div>
          <div className="form-group">
            <label>API Token</label>
            <input
              type="password"
              value={token}
              onChange={e => setToken(e.target.value)}
              placeholder={hasToken ? '•••••••• saved — leave blank to keep' : 'Enter Jira API Token'}
            />
          </div>
          <div className="form-row">
            <div className="form-group flex-1">
              <label>Effort Field</label>
              <select value={effortField} onChange={e => setEffortField(e.target.value)}>
                <option value="Original Estimate">Original Estimate</option>
                <option value="Story Points">Story Points</option>
              </select>
            </div>
            <div className="form-group flex-1">
              <label>Match Assignees By</label>
              <select value={assigneeField} onChange={e => setAssigneeField(e.target.value)}>
                <option value="Account ID">Account ID</option>
                <option value="Display Name">Display Name</option>
              </select>
            </div>
          </div>
          {effortField === 'Story Points' && (
            <div className="form-row">
              <div className="form-group flex-1">
                <label>Story Points Custom Field ID</label>
                <input
                  value={spField}
                  onChange={e => setSpField(e.target.value)}
                  placeholder="customfield_10016"
                />
              </div>
              <div className="form-group flex-1">
                <label>Hours per Story Point</label>
                <input
                  type="number"
                  min="0.25"
                  step="0.5"
                  value={hoursPerSp}
                  onChange={e => setHoursPerSp(e.target.value)}
                />
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: '12px', marginTop: '16px' }}>
            <button className="primary-btn" onClick={save}>
              Save Settings
            </button>
            <button className="secondary-btn" onClick={test}>
              Test Connection
            </button>
          </div>
        </div>
        <div className="modal-actions">
          <button className="secondary-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

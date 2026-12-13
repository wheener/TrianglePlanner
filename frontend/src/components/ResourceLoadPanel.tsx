import React, { useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import type { Resource, Task } from '../types';

interface ResourceLoadPanelProps {
  tasks: Task[];
  resources: Resource[];
  timelineDays: Date[];
  colWidth: number;
  explorerWidth: number;
  scrollLeft: number;
  viewportWidth: number;
  onHorizontalScroll: (scrollLeft: number) => void;
}

function safeDateKey(dateStr: string | null | undefined): string | null {
  if (!dateStr) return null;
  const key = dateStr.split('T')[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null;
}

export const ResourceLoadPanel: React.FC<ResourceLoadPanelProps> = ({
  tasks,
  resources,
  timelineDays,
  colWidth,
  explorerWidth,
  scrollLeft,
  viewportWidth,
  onHorizontalScroll,
}) => {
  const [panelHeight, setPanelHeight] = useState(124);
  const [collapsed, setCollapsed] = useState(false);
  const [activeInViewOnly, setActiveInViewOnly] = useState(true);

  const namesRef = useRef<HTMLDivElement>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);

  // Keep horizontal scroll locked 1:1 with the Gantt chart above
  useEffect(() => {
    const el = gridScrollRef.current;
    if (el && Math.abs(el.scrollLeft - scrollLeft) > 1) {
      el.scrollLeft = scrollLeft;
    }
  }, [scrollLeft]);

  const resourceLoadRows = useMemo(() => {
    if (resources.length === 0) return [];
    const dayKeys = timelineDays.map(d => ({
      key: format(d, 'yyyy-MM-dd'),
      mon0: (d.getDay() + 6) % 7,
    }));

    return resources.map(res => {
      const workDays = Math.max(1, Math.min(7, res.working_days_per_week || 5));
      const resTasks = tasks.filter(
        t => !t.is_parent && t.assignee_id === res.id && t.start_date && t.end_date
      );
      const cells = dayKeys.map(({ key, mon0 }) => {
        const isWorkDay = mon0 < workDays;
        let allocated = 0;
        let demand = 0;
        const active: string[] = [];

        for (const t of resTasks) {
          const alloc = t.daily_allocations?.[key] || 0;
          allocated += alloc;
          const sKey = safeDateKey(t.start_date);
          const eKey = safeDateKey(t.end_date);
          if (isWorkDay && sKey && eKey && sKey <= key && key <= eKey) {
            active.push(t.title);
            demand += t.stress || 0;
          }
        }
        const load = demand > 1.01 ? demand : allocated;
        return { key, isWorkDay, load, active };
      });
      return { resource: res, cells };
    });
  }, [resources, tasks, timelineDays]);

  const displayedRows = useMemo(() => {
    if (!activeInViewOnly || timelineDays.length === 0) return resourceLoadRows;
    const firstCol = Math.max(0, Math.floor(scrollLeft / colWidth));
    const lastCol = Math.min(
      timelineDays.length - 1,
      Math.ceil((scrollLeft + Math.max(viewportWidth, colWidth)) / colWidth)
    );
    return resourceLoadRows.filter(row => {
      for (let i = firstCol; i <= lastCol; i++) {
        const c = row.cells[i];
        if (c && (c.load > 0 || c.active.length > 0)) return true;
      }
      return false;
    });
  }, [resourceLoadRows, activeInViewOnly, scrollLeft, viewportWidth, colWidth, timelineDays.length]);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = panelHeight;
    const onMove = (ev: MouseEvent) => {
      setPanelHeight(Math.max(60, Math.min(340, startH + (startY - ev.clientY))));
      setCollapsed(false);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const syncVerticalFromNames = (e: React.UIEvent<HTMLDivElement>) => {
    if (gridScrollRef.current) {
      gridScrollRef.current.scrollTop = e.currentTarget.scrollTop;
    }
  };

  const syncFromGrid = (e: React.UIEvent<HTMLDivElement>) => {
    if (namesRef.current) {
      namesRef.current.scrollTop = e.currentTarget.scrollTop;
    }
    onHorizontalScroll(e.currentTarget.scrollLeft);
  };

  if (resources.length === 0) return null;

  return (
    <div className="resource-load-dock">
      <div
        className="resource-load-resizer"
        onMouseDown={startResize}
        title="Drag to resize Resource Load panel"
      />
      <div className="resource-load-dock-header">
        <div className="resource-load-dock-left-header" style={{ width: `${explorerWidth}px` }}>
          <button
            className="load-collapse-btn"
            onClick={() => setCollapsed(c => !c)}
            title={collapsed ? 'Expand Resource Load' : 'Collapse Resource Load'}
          >
            {collapsed ? '▴' : '▾'}
          </button>
          <span>
            Resource Load ({displayedRows.length}/{resourceLoadRows.length})
          </span>
          <label className="load-filter-toggle">
            <input
              type="checkbox"
              checked={activeInViewOnly}
              onChange={e => setActiveInViewOnly(e.target.checked)}
            />{' '}
            Active in view
          </label>
        </div>
        <div className="resource-load-dock-right-header">
          <span className="load-legend">
            <i className="dot normal" /> &lt;85%
            <i className="dot optimal" /> 85-100%
            <i className="dot tight" /> 101-120%
            <i className="dot overloaded" /> &gt;120%
          </span>
        </div>
      </div>

      {!collapsed && (
        <div className="resource-load-dock-body" style={{ height: `${panelHeight}px` }}>
          <div
            className="resource-load-names-col"
            style={{ width: `${explorerWidth}px` }}
            ref={namesRef}
            onScroll={syncVerticalFromNames}
          >
            {displayedRows.length === 0 ? (
              <div className="resource-load-empty-name">No active resources in view</div>
            ) : (
              displayedRows.map(({ resource }) => (
                <div
                  key={resource.id}
                  className="resource-load-name-row"
                  title={`${resource.name} (${resource.capacity_per_week}h / ${resource.working_days_per_week}d)`}
                >
                  <span className="res-load-name">{resource.name}</span>
                  <span className="res-load-cap">{resource.capacity_per_week}h/w</span>
                </div>
              ))
            )}
          </div>

          <div
            className="resource-load-grid-col"
            ref={gridScrollRef}
            onScroll={syncFromGrid}
          >
            <div style={{ width: `${timelineDays.length * colWidth}px` }}>
              {displayedRows.length === 0 ? (
                <div className="resource-load-empty-grid" />
              ) : (
                displayedRows.map(({ resource, cells }) => (
                  <div key={resource.id} className="resource-load-row">
                    <div className="resource-load-cells">
                      {cells.map(cell => {
                        const pct = Math.round(cell.load * 100);
                        const level =
                          pct === 0
                            ? 'empty'
                            : pct <= 85
                              ? 'normal'
                              : pct <= 100
                                ? 'optimal'
                                : pct <= 120
                                  ? 'tight'
                                  : 'overloaded';
                        const tip =
                          cell.active.length > 0
                            ? `${resource.name} - ${cell.key}: ${pct}% (${cell.active.join(', ')})`
                            : `${resource.name} - ${cell.key}: ${cell.isWorkDay ? `${pct}%` : 'Non-working day'}`;
                        return (
                          <div
                            key={cell.key}
                            className={`resource-load-cell ${!cell.isWorkDay ? 'non-working' : ''}`}
                            style={{ width: colWidth }}
                            title={tip}
                          >
                            {pct > 0 && (
                              <div
                                className={`resource-load-bar ${level}`}
                                style={{ height: `${Math.min(100, Math.max(12, pct))}%` }}
                              />
                            )}
                            {colWidth >= 45 && pct > 0 && (
                              <span className={`resource-load-pct ${level}`}>{pct}%</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

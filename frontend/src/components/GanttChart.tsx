import React, { useMemo, useState, useEffect, useRef } from 'react';
import {
  format,
  addDays,
  differenceInCalendarDays,
  startOfToday,
  eachDayOfInterval,
  addMonths,
  parseISO,
  subDays,
  isValid,
} from 'date-fns';
import { ROW_HEIGHT, type Dependency, type Resource, type Task } from '../types';

interface GanttChartProps {
  tasks: Task[];
  allTasks?: Task[];
  resources?: Resource[];
  projectDeadline?: string | null;
  scrollToTodayTrigger?: number;
  scrollToTaskTrigger?: { id: number; seq: number } | null;
  highlightedTaskId?: number | null;
  zoomLevel: string;
  onTaskUpdate: (id: number, newStart: string, newEnd: string) => void;
  onTaskClick: (id: number) => void;
  onCreateTaskAtDate?: (isoDate: string) => void;
  onContextMenuRequest?: (info: { x: number; y: number; task?: Task; dateIso?: string }) => void;
  onLinkTasks: (predId: number, succId: number) => void;
  onZoomChange: (newLevel: string) => void;
  dependencies: Dependency[];
  showWeekends: boolean;
  showCriticalOnly: boolean;
  showResourceLoad?: boolean;
}

const COLUMN_WIDTHS: Record<string, number> = {
  day: 100,
  week: 45,
  month: 20,
  year: 15,
};

interface DragState {
  id: number;
  type: 'move' | 'resize-start' | 'resize-end' | 'link';
  startX: number;
  startY: number;
  originalStart: string;
  originalEnd: string;
  isParent: boolean;
  hasMoved: boolean;
}

function safeDateKey(dateStr: string | null | undefined): string | null {
  if (!dateStr) return null;
  const key = dateStr.split('T')[0];
  const parsed = parseISO(key);
  return isValid(parsed) ? key : null;
}

export const GanttChart: React.FC<GanttChartProps> = ({
  tasks,
  allTasks,
  resources = [],
  projectDeadline,
  scrollToTodayTrigger = 0,
  scrollToTaskTrigger = null,
  highlightedTaskId = null,
  zoomLevel,
  onTaskUpdate,
  onTaskClick,
  onCreateTaskAtDate,
  onContextMenuRequest,
  onLinkTasks,
  onZoomChange,
  dependencies,
  showWeekends,
  showCriticalOnly,
  showResourceLoad = true,
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const gridBodyRef = useRef<HTMLDivElement>(null);
  const todayKey = useMemo(() => format(startOfToday(), 'yyyy-MM-dd'), []);
  const deadlineKey = safeDateKey(projectDeadline);

  // B4 & Q5: Ignore tasks with missing/invalid dates; parse with parseISO (local midnight)
  const timelineRange = useMemo(() => {
    const validDates: Date[] = [startOfToday()];
    if (deadlineKey) validDates.push(parseISO(deadlineKey));
    for (const t of tasks) {
      const sKey = safeDateKey(t.start_date);
      const eKey = safeDateKey(t.end_date);
      if (sKey && eKey) {
        validDates.push(parseISO(sKey), parseISO(eKey));
      }
    }
    const minDate = new Date(Math.min(...validDates.map(d => d.getTime())));
    const maxDate = new Date(Math.max(...validDates.map(d => d.getTime())));

    return {
      start: subDays(minDate, 14),
      end: addMonths(maxDate, zoomLevel === 'year' ? 24 : 6),
    };
  }, [tasks, zoomLevel, deadlineKey]);

  const startDate = timelineRange.start;
  const endDate = timelineRange.end;
  const colWidth = COLUMN_WIDTHS[zoomLevel] || 100;

  // Q8: Precompute both visible timeline days and a cumulative O(1) lookup table for every calendar day
  const { timelineDays, dayLookup } = useMemo(() => {
    const allDays = eachDayOfInterval({ start: startDate, end: endDate });
    const visible: Date[] = [];
    // Maps 'yyyy-MM-dd' -> { leftIndex: column index for start edge, cumVisible: column index for end edge }
    const lookup = new Map<string, { leftIndex: number; cumVisible: number; isVisible: boolean }>();
    let visibleCount = 0;

    for (const d of allDays) {
      const isWeekend = d.getDay() === 0 || d.getDay() === 6;
      const isVis = showWeekends || !isWeekend;
      const key = format(d, 'yyyy-MM-dd');
      const leftIndex = visibleCount;
      if (isVis) {
        visible.push(d);
        visibleCount++;
      }
      lookup.set(key, {
        leftIndex,
        cumVisible: visibleCount,
        isVisible: isVis,
      });
    }
    return { timelineDays: visible, dayLookup: lookup };
  }, [startDate, endDate, showWeekends]);

  const getDatePosition = (dateStr: string | null | undefined): number => {
    const key = safeDateKey(dateStr);
    if (!key) return 0;
    const entry = dayLookup.get(key);
    if (entry) return Math.min(entry.leftIndex, Math.max(0, timelineDays.length - 1)) * colWidth;
    const targetDate = parseISO(key);
    if (targetDate < startDate) return 0;
    return Math.max(0, timelineDays.length - 1) * colWidth;
  };

  const getDateEndPosition = (dateStr: string | null | undefined): number => {
    const key = safeDateKey(dateStr);
    if (!key) return colWidth;
    const entry = dayLookup.get(key);
    if (entry) return Math.max(1, entry.cumVisible) * colWidth;
    const targetDate = parseISO(key);
    if (targetDate < startDate) return colWidth;
    return timelineDays.length * colWidth;
  };

  const getTaskWidth = (startStr: string | null | undefined, endStr: string | null | undefined): number => {
    return Math.max(colWidth, getDateEndPosition(endStr) - getDatePosition(startStr));
  };

  // --- INTERACTION REFS (F10: avoid listener churn during drag) ---
  const movementRef = useRef(false);
  const mouseDownCoord = useRef({ x: 0, y: 0 });
  const lastZoomTime = useRef(0);
  const dragRef = useRef<DragState | null>(null);
  const previewRef = useRef<{ id: number; start: string; end: string; deltaDays: number; isParent: boolean } | null>(null);
  const callbacksRef = useRef({ onTaskUpdate, onLinkTasks, colWidth, showWeekends, timelineDays, dayLookup });
  useEffect(() => {
    callbacksRef.current = { onTaskUpdate, onLinkTasks, colWidth, showWeekends, timelineDays, dayLookup };
  }, [onTaskUpdate, onLinkTasks, colWidth, showWeekends, timelineDays, dayLookup]);

  const [isDragging, setIsDragging] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredTask, setHoveredTask] = useState<Task | null>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });
  const [currentMousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [dragPreview, setDragPreview] = useState<{
    id: number;
    start: string;
    end: string;
    deltaDays: number;
    isParent: boolean;
  } | null>(null);
  const [viewport, setViewport] = useState({ scrollLeft: 0, clientWidth: 0 });
  const [emptyHover, setEmptyHover] = useState<{ x: number; y: number; dateIso: string } | null>(null);
  const [resourceLoadHeight, setResourceLoadHeight] = useState(125);
  const [resourceLoadCollapsed, setResourceLoadCollapsed] = useState(false);
  const [activeInViewOnly, setActiveInViewOnly] = useState(true);
  const panRef = useRef<{
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
    moved: boolean;
  } | null>(null);
  const justPannedRef = useRef(false);

  const dateFromClientX = (clientX: number): string | null => {
    const grid = gridBodyRef.current;
    if (!grid || timelineDays.length === 0) return null;
    const x = clientX - grid.getBoundingClientRect().left;
    const colIdx = Math.max(0, Math.min(timelineDays.length - 1, Math.floor(x / colWidth)));
    return format(timelineDays[colIdx], 'yyyy-MM-dd');
  };

  useEffect(() => {
    const scroller = chartRef.current?.parentElement;
    if (!scroller) return;
    let rafId = 0;
    const syncViewport = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        setViewport(prev =>
          prev.scrollLeft === scroller.scrollLeft && prev.clientWidth === scroller.clientWidth
            ? prev
            : { scrollLeft: scroller.scrollLeft, clientWidth: scroller.clientWidth }
        );
      });
    };
    syncViewport();
    scroller.addEventListener('scroll', syncViewport, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncViewport) : null;
    ro?.observe(scroller);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      scroller.removeEventListener('scroll', syncViewport);
      ro?.disconnect();
    };
  }, [zoomLevel, showWeekends, tasks.length]);

  const handleGridMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement;
    if (target.closest('.task-bar') || target.closest('.offscreen-chip')) return;
    const scroller = chartRef.current?.parentElement;
    if (!scroller) return;
    if (e.button === 1) e.preventDefault();
    panRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origLeft: scroller.scrollLeft,
      origTop: scroller.scrollTop,
      moved: false,
    };
    justPannedRef.current = false;

    const onMove = (ev: MouseEvent) => {
      const p = panRef.current;
      if (!p) return;
      const dx = ev.clientX - p.startX;
      const dy = ev.clientY - p.startY;
      if (!p.moved && Math.hypot(dx, dy) > 4) {
        p.moved = true;
        justPannedRef.current = true;
        setIsPanning(true);
      }
      if (p.moved) {
        scroller.scrollLeft = p.origLeft - dx;
        scroller.scrollTop = p.origTop - dy;
      }
    };

    const onUp = () => {
      panRef.current = null;
      setIsPanning(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleGridDoubleClick = (e: React.MouseEvent) => {
    if (!onCreateTaskAtDate) return;
    const target = e.target as HTMLElement;
    if (target.closest('.task-bar') || target.closest('.offscreen-chip') || target.closest('.gantt-empty-add-zone')) return;
    const iso = dateFromClientX(e.clientX);
    if (iso) onCreateTaskAtDate(iso);
  };

  const handleGridContextMenu = (e: React.MouseEvent) => {
    if (!onContextMenuRequest) return;
    e.preventDefault();
    const target = e.target as HTMLElement;
    const bar = target.closest('.task-bar');
    if (bar) {
      const tid = parseInt(bar.getAttribute('data-task-id') || '0', 10);
      const task = tasks.find(t => t.id === tid);
      if (task) {
        onContextMenuRequest({ x: e.clientX, y: e.clientY, task });
        return;
      }
    }
    const iso = dateFromClientX(e.clientX);
    onContextMenuRequest({ x: e.clientX, y: e.clientY, dateIso: iso ?? undefined });
  };

  const startResizeResourcePanel = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = resourceLoadHeight;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(60, Math.min(340, startH + (startY - ev.clientY)));
      setResourceLoadHeight(next);
      setResourceLoadCollapsed(false);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleMouseDown = (
    e: React.MouseEvent,
    id: number,
    type: 'move' | 'resize-start' | 'resize-end' | 'link',
    start_date: string | null,
    end_date: string | null
  ) => {
    e.stopPropagation();
    const sKey = safeDateKey(start_date);
    const eKey = safeDateKey(end_date);
    if (!sKey || !eKey) return;

    const task = tasks.find(t => t.id === id);
    if (task?.is_parent && (type === 'resize-start' || type === 'resize-end')) return;

    movementRef.current = false;
    mouseDownCoord.current = { x: e.clientX, y: e.clientY };
    dragRef.current = {
      id,
      type,
      startX: e.clientX,
      startY: e.clientY,
      originalStart: sKey,
      originalEnd: eKey,
      isParent: Boolean(task?.is_parent),
      hasMoved: false,
    };
    previewRef.current = null;
    setMousePos({ x: e.clientX, y: e.clientY });
    setIsDragging(true);
  };

  useEffect(() => {
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const now = Date.now();
        if (now - lastZoomTime.current < 800) return;

        const levels = ['day', 'week', 'month', 'year'];
        const currentIdx = levels.indexOf(zoomLevel);
        if (e.deltaY < 0 && currentIdx > 0) {
          onZoomChange(levels[currentIdx - 1]);
          lastZoomTime.current = now;
        } else if (e.deltaY > 0 && currentIdx < levels.length - 1) {
          onZoomChange(levels[currentIdx + 1]);
          lastZoomTime.current = now;
        }
      }
    };
    const div = chartRef.current;
    if (div) div.addEventListener('wheel', handleWheel, { passive: false });
    return () => div?.removeEventListener('wheel', handleWheel);
  }, [zoomLevel, onZoomChange]);

  // F10: Bound once while `isDragging` is true
  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const { colWidth: cw, showWeekends: weekendsVisible, timelineDays: visDays, dayLookup: lookup } =
        callbacksRef.current;

      const deltaX = e.clientX - drag.startX;
      if (Math.abs(deltaX) > 2 && !drag.hasMoved) {
        movementRef.current = true;
        drag.hasMoved = true;
      }

      if (drag.type === 'link') {
        setMousePos({ x: e.clientX, y: e.clientY });
        return;
      }

      const deltaCols = Math.round(deltaX / cw);
      const shiftDate = (isoDate: string, cols: number): string => {
        if (weekendsVisible || visDays.length === 0) {
          return format(addDays(parseISO(isoDate), cols), 'yyyy-MM-dd');
        }
        const entry = lookup.get(isoDate);
        if (!entry) {
          return format(addDays(parseISO(isoDate), cols), 'yyyy-MM-dd');
        }
        const baseIdx = Math.min(entry.leftIndex, visDays.length - 1);
        const nextIdx = Math.max(0, Math.min(visDays.length - 1, baseIdx + cols));
        return format(visDays[nextIdx], 'yyyy-MM-dd');
      };

      let nextPreview: { id: number; start: string; end: string; deltaDays: number; isParent: boolean } | null = null;

      if (drag.type === 'move') {
        const newStart = shiftDate(drag.originalStart, deltaCols);
        const newEnd = shiftDate(drag.originalEnd, deltaCols);
        if (newStart <= newEnd) {
          const deltaDays = differenceInCalendarDays(parseISO(newStart), parseISO(drag.originalStart));
          nextPreview = { id: drag.id, start: newStart, end: newEnd, deltaDays, isParent: drag.isParent };
        }
      } else if (drag.type === 'resize-start') {
        const newStart = shiftDate(drag.originalStart, deltaCols);
        if (newStart <= drag.originalEnd) {
          nextPreview = { id: drag.id, start: newStart, end: drag.originalEnd, deltaDays: 0, isParent: false };
        }
      } else if (drag.type === 'resize-end') {
        const newEnd = shiftDate(drag.originalEnd, deltaCols);
        if (newEnd >= drag.originalStart) {
          nextPreview = { id: drag.id, start: drag.originalStart, end: newEnd, deltaDays: 0, isParent: false };
        }
      }

      if (
        nextPreview &&
        (!previewRef.current ||
          previewRef.current.start !== nextPreview.start ||
          previewRef.current.end !== nextPreview.end)
      ) {
        previewRef.current = nextPreview;
        setDragPreview(nextPreview);
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      const drag = dragRef.current;
      const preview = previewRef.current;
      const { onTaskUpdate: updateFn, onLinkTasks: linkFn } = callbacksRef.current;

      if (drag?.type === 'link') {
        const targetElement = document.elementFromPoint(e.clientX, e.clientY);
        const taskBar = targetElement?.closest('.task-bar');
        if (taskBar) {
          const succId = parseInt(taskBar.getAttribute('data-task-id') || '0', 10);
          if (succId && succId !== drag.id) {
            linkFn(drag.id, succId);
          }
        }
      } else if (preview && drag?.hasMoved && (preview.start !== drag.originalStart || preview.end !== drag.originalEnd)) {
        updateFn(preview.id, preview.start, preview.end);
      }

      dragRef.current = null;
      previewRef.current = null;
      setDragPreview(null);
      setIsDragging(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  const halfRow = ROW_HEIGHT / 2;
  const todayX = dayLookup.has(todayKey) ? getDatePosition(todayKey) + colWidth / 2 : null;
  const deadlineX = deadlineKey && dayLookup.has(deadlineKey) ? getDateEndPosition(deadlineKey) : null;
  const todayXRef = useRef<number | null>(todayX);
  useEffect(() => {
    todayXRef.current = todayX;
  }, [todayX]);

  useEffect(() => {
    const x = todayXRef.current;
    if (!scrollToTodayTrigger || x === null) return;
    const scroller = chartRef.current?.parentElement;
    if (scroller) {
      scroller.scrollTo({ left: Math.max(0, x - scroller.clientWidth / 3), behavior: 'smooth' });
    }
  }, [scrollToTodayTrigger]);

  const scrollToTaskRef = useRef({ tasks, getDatePosition });
  useEffect(() => {
    scrollToTaskRef.current = { tasks, getDatePosition };
  });

  useEffect(() => {
    if (!scrollToTaskTrigger) return;
    const { tasks: list, getDatePosition: posFn } = scrollToTaskRef.current;
    const rowIdx = list.findIndex(t => t.id === scrollToTaskTrigger.id);
    if (rowIdx === -1) return;
    const task = list[rowIdx];
    const scroller = chartRef.current?.parentElement;
    if (!scroller) return;
    const targetLeft = task.start_date ? Math.max(0, posFn(task.start_date) - scroller.clientWidth / 3) : scroller.scrollLeft;
    const targetTop = Math.max(0, rowIdx * ROW_HEIGHT - scroller.clientHeight / 3);
    scroller.scrollTo({ left: targetLeft, top: targetTop, behavior: 'smooth' });
  }, [scrollToTaskTrigger]);

  const scrollToBar = (barLeft: number, e: React.MouseEvent) => {
    e.stopPropagation();
    const scroller = chartRef.current?.parentElement;
    if (!scroller) return;
    scroller.scrollTo({ left: Math.max(0, barLeft - scroller.clientWidth / 3), behavior: 'smooth' });
  };

  // Resource Load Over Time (aligned 1:1 with timelineDays)
  const loadTasks = allTasks ?? tasks;
  const resourceLoadRows = useMemo(() => {
    if (!showResourceLoad || resources.length === 0) return [];
    const dayKeys = timelineDays.map(d => ({
      key: format(d, 'yyyy-MM-dd'),
      mon0: (d.getDay() + 6) % 7,
    }));

    return resources.map(res => {
      const workDays = Math.max(1, Math.min(7, res.working_days_per_week || 5));
      const resTasks = loadTasks.filter(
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
  }, [showResourceLoad, resources, loadTasks, timelineDays]);

  const displayedResourceLoadRows = useMemo(() => {
    if (!activeInViewOnly || timelineDays.length === 0) return resourceLoadRows;
    const firstCol = Math.max(0, Math.floor(viewport.scrollLeft / colWidth));
    const lastCol = Math.min(
      timelineDays.length - 1,
      Math.ceil((viewport.scrollLeft + Math.max(viewport.clientWidth, colWidth)) / colWidth)
    );
    return resourceLoadRows.filter(row => {
      for (let i = firstCol; i <= lastCol; i++) {
        const c = row.cells[i];
        if (c && (c.load > 0 || c.active.length > 0)) return true;
      }
      return false;
    });
  }, [resourceLoadRows, activeInViewOnly, viewport, colWidth, timelineDays.length]);

  const draggedDescendantIds = useMemo(() => {
    if (!dragPreview || !dragPreview.isParent) return new Set<number>();
    const out = new Set<number>();
    const stack = [dragPreview.id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const t of tasks) {
        if (t.parent_task_id === cur && !out.has(t.id)) {
          out.add(t.id);
          stack.push(t.id);
        }
      }
    }
    return out;
  }, [dragPreview, tasks]);

  return (
    <div className="gantt-chart" ref={chartRef}>
      <div className="gantt-timeline-header" style={{ width: timelineDays.length * colWidth }}>
        {timelineDays.map(day => {
          const isSunday = day.getDay() === 0;
          const isMonthStart = day.getDate() === 1;
          const isYearStart = isMonthStart && day.getMonth() === 0;
          const isToday = format(day, 'yyyy-MM-dd') === todayKey;
          return (
            <div
              key={day.toISOString()}
              className={`timeline-col-header ${isSunday ? 'week-start' : ''} ${isMonthStart ? 'month-start' : ''} ${isYearStart ? 'year-start' : ''} ${isToday ? 'today-col-header' : ''}`}
              style={{ width: colWidth }}
            >
              <div className="date-text">
                {zoomLevel === 'day' && <span className="weekday-text">{format(day, 'EEE')}</span>}
                <span className="day-number">
                  {zoomLevel === 'day'
                    ? format(day, 'MMM d')
                    : zoomLevel === 'week'
                      ? day.getDay() === 1
                        ? `W${format(day, 'w')} ${format(day, 'MMM d')}`
                        : ''
                      : zoomLevel === 'month'
                        ? day.getDate() === 1
                          ? format(day, 'MMM')
                          : ''
                        : day.getDate() === 1 && day.getMonth() === 0
                          ? format(day, 'yyyy')
                          : day.getDate() === 1
                            ? format(day, 'MMM')
                            : ''}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div
        className={`gantt-grid-body ${isPanning ? 'panning' : ''}`}
        ref={gridBodyRef}
        style={{ width: timelineDays.length * colWidth, minHeight: '100%' }}
        onMouseDown={handleGridMouseDown}
        onDoubleClick={handleGridDoubleClick}
        onContextMenu={handleGridContextMenu}
      >
        <div className="grid-lines">
          {timelineDays.map(day => {
            const isSunday = day.getDay() === 0;
            const isMonthStart = day.getDate() === 1;
            const isYearStart = isMonthStart && day.getMonth() === 0;
            const isWeekend = day.getDay() === 0 || day.getDay() === 6;
            return (
              <div
                key={`line-${day.toISOString()}`}
                className={`grid-line ${isSunday ? 'week-start' : ''} ${isMonthStart ? 'month-start' : ''} ${isYearStart ? 'year-start' : ''} ${isWeekend ? 'sunday-bg' : ''}`}
                style={{ width: colWidth }}
              />
            );
          })}
        </div>

        <svg
          className="gantt-svg-overlay"
          style={{ width: '100%', height: '100%', pointerEvents: 'none', position: 'absolute', top: 0, left: 0, zIndex: 15 }}
        >
          <defs>
            <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orientation="auto">
              <polygon points="0 0, 10 3.5, 0 7" fill="#999" />
            </marker>
            <marker id="arrowhead-red" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orientation="auto">
              <polygon points="0 0, 10 3.5, 0 7" fill="var(--danger-color)" />
            </marker>
          </defs>
          {dependencies.map((dep, idx) => {
            const pred = tasks.find(t => t.id === dep.predecessor_id);
            const succ = tasks.find(t => t.id === dep.successor_id);
            if (!pred || !succ || !pred.end_date || !succ.start_date) return null;

            const predIdx = tasks.indexOf(pred);
            const succIdx = tasks.indexOf(succ);

            const startX = getDateEndPosition(pred.end_date);
            const startY = predIdx * ROW_HEIGHT + halfRow;
            const endX = getDatePosition(succ.start_date);
            const endY = succIdx * ROW_HEIGHT + halfRow;

            // F12: Single finish-to-start violation definition from backend (fallback: succ.start <= pred.end)
            const isViolation =
              dep.is_violation ?? parseISO(succ.start_date.split('T')[0]) <= parseISO(pred.end_date.split('T')[0]);
            const isCriticalLink = Boolean(pred.is_critical && succ.is_critical);

            return (
              <path
                key={`${dep.predecessor_id}-${dep.successor_id}-${idx}`}
                d={`M ${startX} ${startY} L ${startX + 10} ${startY} L ${startX + 10} ${endY} L ${endX} ${endY}`}
                fill="none"
                stroke={isViolation || isCriticalLink ? 'var(--danger-color)' : '#ccc'}
                strokeWidth={isViolation || isCriticalLink ? 2 : 1.5}
                markerEnd={`url(#${isViolation || isCriticalLink ? 'arrowhead-red' : 'arrowhead'})`}
                style={{ opacity: isCriticalLink || isViolation ? 1 : 0.5 }}
              />
            );
          })}
          {isDragging && dragRef.current?.type === 'link' && gridBodyRef.current && (
            <line
              x1={getDateEndPosition(dragRef.current.originalEnd)}
              y1={tasks.findIndex(t => t.id === dragRef.current?.id) * ROW_HEIGHT + halfRow}
              x2={currentMousePos.x - gridBodyRef.current.getBoundingClientRect().left}
              y2={currentMousePos.y - gridBodyRef.current.getBoundingClientRect().top}
              stroke="var(--accent-color)"
              strokeWidth={2}
              strokeDasharray="4 4"
            />
          )}
          {todayX !== null && (
            <line
              x1={todayX}
              y1={0}
              x2={todayX}
              y2="100%"
              stroke="#6366f1"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              style={{ opacity: 0.75 }}
            />
          )}
          {deadlineX !== null && (
            <line
              x1={deadlineX}
              y1={0}
              x2={deadlineX}
              y2="100%"
              stroke="var(--danger-color)"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          )}
        </svg>

        <div className="task-rows">
          {tasks.map(task => {
            const sKey = safeDateKey(task.start_date);
            const eKey = safeDateKey(task.end_date);
            if (!sKey || !eKey || sKey > eKey) {
              return <div key={task.id} className="task-row" />;
            }

            const preview = dragPreview?.id === task.id ? dragPreview : null;
            const childShift =
              !preview && dragPreview?.isParent && dragPreview.deltaDays !== 0 && draggedDescendantIds.has(task.id)
                ? dragPreview.deltaDays
                : 0;
            const displayStart =
              preview?.start ?? (childShift ? format(addDays(parseISO(sKey), childShift), 'yyyy-MM-dd') : sKey);
            const displayEnd =
              preview?.end ?? (childShift ? format(addDays(parseISO(eKey), childShift), 'yyyy-MM-dd') : eKey);
            const left = getDatePosition(displayStart);
            const width = getTaskWidth(displayStart, displayEnd);
            const isOffLeft = viewport.clientWidth > 0 && left + width < viewport.scrollLeft + 8;
            const isOffRight = viewport.clientWidth > 0 && left > viewport.scrollLeft + viewport.clientWidth - 8;

            return (
              <div key={task.id} className="task-row">
                {isOffLeft && (
                  <button
                    className="offscreen-chip left"
                    style={{ left: `${viewport.scrollLeft + 8}px` }}
                    onClick={e => scrollToBar(left, e)}
                    title={`Jump to "${task.title}" (${displayStart})`}
                  >
                    ← {task.title}
                  </button>
                )}
                {isOffRight && (
                  <button
                    className="offscreen-chip right"
                    style={{ left: `${viewport.scrollLeft + viewport.clientWidth - 12}px` }}
                    onClick={e => scrollToBar(left, e)}
                    title={`Jump to "${task.title}" (${displayStart})`}
                  >
                    {task.title} →
                  </button>
                )}
                <div
                  className={`task-bar ${task.is_parent ? 'parent-bar' : ''} ${task.stress > 1.1 ? 'stressed' : ''} ${task.is_illegal ? 'illegal' : ''} ${task.is_critical ? 'critical' : ''} ${highlightedTaskId === task.id ? 'highlighted' : ''}`}
                  style={{
                    left: `${left}px`,
                    width: `${width}px`,
                    opacity: showCriticalOnly && !task.is_critical ? 0.3 : 1,
                  }}
                  data-task-id={task.id}
                  onMouseDown={e => handleMouseDown(e, task.id, 'move', sKey, eKey)}
                  onMouseUp={e => {
                    const dist = Math.hypot(e.clientX - mouseDownCoord.current.x, e.clientY - mouseDownCoord.current.y);
                    if (dist < 4 && !movementRef.current) {
                      onTaskClick(task.id);
                    }
                  }}
                  onMouseEnter={e => {
                    if (isDragging) return;
                    setHoveredTask(task);
                    setTooltipPos({ x: e.clientX, y: e.clientY });
                  }}
                  onMouseMove={e => {
                    if (isDragging) return;
                    setTooltipPos({ x: e.clientX, y: e.clientY });
                  }}
                  onMouseLeave={() => setHoveredTask(null)}
                >
                  <div className="daily-progress-container">
                    {zoomLevel === 'day' &&
                      !task.is_parent &&
                      eachDayOfInterval({ start: parseISO(displayStart), end: parseISO(displayEnd) }).map(day => {
                        const dateStr = format(day, 'yyyy-MM-dd');
                        const allocation = task.daily_allocations?.[dateStr] || 0;
                        if (!showWeekends && (day.getDay() === 0 || day.getDay() === 6)) return null;
                        return (
                          <div
                            key={dateStr}
                            className={`progress-day ${allocation === 0 ? 'halted' : ''}`}
                            style={{
                              width: colWidth,
                              height: `${allocation * 100}%`,
                            }}
                          />
                        );
                      })}
                  </div>
                  <span className="task-label">{width > 60 ? task.title : ''}</span>
                  <div
                    className="link-handle"
                    onMouseDown={e => handleMouseDown(e, task.id, 'link', sKey, eKey)}
                    title="Drag to link"
                  />
                  {!task.is_parent && (
                    <>
                      <div
                        className="resize-handle start"
                        onMouseDown={e => handleMouseDown(e, task.id, 'resize-start', sKey, eKey)}
                      />
                      <div
                        className="resize-handle end"
                        onMouseDown={e => handleMouseDown(e, task.id, 'resize-end', sKey, eKey)}
                      />
                    </>
                  )}
                </div>
              </div>
            );
          })}
          {onCreateTaskAtDate && (
            <div
              className="gantt-empty-add-zone"
              onMouseMove={e => {
                if (isPanning || isDragging) {
                  setEmptyHover(null);
                  return;
                }
                const grid = gridBodyRef.current;
                const iso = dateFromClientX(e.clientX);
                if (!grid || !iso) return;
                const rect = grid.getBoundingClientRect();
                setEmptyHover({
                  x: e.clientX - rect.left,
                  y: e.clientY - rect.top - tasks.length * ROW_HEIGHT,
                  dateIso: iso,
                });
              }}
              onMouseLeave={() => setEmptyHover(null)}
              onClick={e => {
                if (justPannedRef.current) {
                  justPannedRef.current = false;
                  return;
                }
                const iso = dateFromClientX(e.clientX);
                if (iso) onCreateTaskAtDate(iso);
              }}
              title="Click empty area to add a task at this date"
            >
              {emptyHover && !isPanning && !isDragging && (
                <div
                  className="gantt-ghost-add"
                  style={{
                    left: `${Math.max(8, emptyHover.x + 10)}px`,
                    top: `${Math.max(6, emptyHover.y - 14)}px`,
                  }}
                >
                  + New task ({emptyHover.dateIso})
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showResourceLoad && resourceLoadRows.length > 0 && (
        <div className="resource-load-panel" style={{ width: timelineDays.length * colWidth }}>
          <div
            className="resource-load-resizer"
            onMouseDown={startResizeResourcePanel}
            title="Drag to resize Resource Load panel"
          />
          <div className="resource-load-header">
            <div className="resource-load-sticky-title">
              <button
                className="load-collapse-btn"
                onClick={() => setResourceLoadCollapsed(c => !c)}
                title={resourceLoadCollapsed ? 'Expand Resource Load' : 'Collapse Resource Load'}
              >
                {resourceLoadCollapsed ? '▴' : '▾'}
              </button>
              <span>
                Resource Load ({displayedResourceLoadRows.length}/{resourceLoadRows.length})
              </span>
              <label className="load-filter-toggle">
                <input
                  type="checkbox"
                  checked={activeInViewOnly}
                  onChange={e => setActiveInViewOnly(e.target.checked)}
                />{' '}
                Active in view only
              </label>
              <span className="load-legend">
                <i className="dot normal" /> &lt;85%
                <i className="dot optimal" /> 85-100%
                <i className="dot tight" /> 101-120%
                <i className="dot overloaded" /> &gt;120%
              </span>
            </div>
          </div>
          {!resourceLoadCollapsed && (
            <div className="resource-load-body" style={{ maxHeight: `${resourceLoadHeight}px` }}>
              {displayedResourceLoadRows.length === 0 ? (
                <div className="resource-load-empty">
                  <span>No resources have active tasks in the current timeline view.</span>
                </div>
              ) : (
                displayedResourceLoadRows.map(({ resource, cells }) => (
                  <div key={resource.id} className="resource-load-row">
                    <div
                      className="resource-load-label"
                      title={`${resource.name} (${resource.capacity_per_week}h / ${resource.working_days_per_week}d)`}
                    >
                      <span className="res-load-name">{resource.name}</span>
                      <span className="res-load-cap">{resource.capacity_per_week}h/w</span>
                    </div>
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
          )}
        </div>
      )}

      {hoveredTask && (
        <div
          className="gantt-tooltip"
          style={{
            left: Math.max(8, Math.min(tooltipPos.x + 15, window.innerWidth - 276)),
            top: Math.max(8, Math.min(tooltipPos.y + 15, window.innerHeight - 130)),
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: '4px', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
            <span>{hoveredTask.title}</span>
            <span style={{ opacity: 0.75, fontSize: '0.65rem' }}>{hoveredTask.status ?? 'TODO'}</span>
          </div>
          <div style={{ fontSize: '0.7rem', opacity: 0.85 }}>
            {hoveredTask.start_date} → {hoveredTask.end_date}
          </div>
          <div style={{ fontSize: '0.7rem', opacity: 0.85, marginTop: '2px' }}>
            Effort: <b>{hoveredTask.effort_hours}h</b>
            {!hoveredTask.is_parent && (
              <>
                {' · '}Assignee:{' '}
                <b>{resources.find(r => r.id === hoveredTask.assignee_id)?.name ?? 'Unassigned'}</b>
                {' · '}Load: <b>{Math.round((hoveredTask.stress || 0) * 100)}%</b>
              </>
            )}
          </div>
          {hoveredTask.is_illegal && (
            <div style={{ color: '#fca5a5', fontSize: '0.7rem', marginTop: '4px', fontWeight: 600 }}>
              ⚠️ {hoveredTask.illegal_reason || 'Constraint violation'}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

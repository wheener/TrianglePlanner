import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import './App.css';
import { GanttChart } from './components/GanttChart';
import { ResourceLoadPanel } from './components/ResourceLoadPanel';
import { TaskEditor } from './components/TaskEditor';
import { TeamSettings } from './components/TeamSettings';
import { JiraSettings } from './components/JiraSettings';
import { CreateTaskModal, NewProjectModal, ReassignModal, type CreateTaskDraft } from './components/SmallModals';
import { api, errorMessage, IS_STANDALONE } from './api';
import { resetLocalWorkspace } from './localBackend';
import type { Project, Resource, Task, TaskPatch, TaskStatus } from './types';

type TreeTask = Task & { depth: number; children: TreeTask[] };

interface ToastState {
  id: number;
  message: string;
  type: 'info' | 'success' | 'error';
  canUndo?: boolean;
}

interface UndoEntry {
  label: string;
  run: () => Promise<void>;
}

function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showJiraSettings, setShowJiraSettings] = useState(false);
  const [showWeekends, setShowWeekends] = useState(true);
  const [showCriticalOnly, setShowCriticalOnly] = useState(false);
  const [showResourceLoad, setShowResourceLoad] = useState(true);
  const [timelineMetrics, setTimelineMetrics] = useState<{
    timelineDays: Date[];
    colWidth: number;
    scrollLeft: number;
    clientWidth: number;
  }>({ timelineDays: [], colWidth: 100, scrollLeft: 0, clientWidth: 0 });
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [createTaskModal, setCreateTaskModal] = useState<{
    start: string;
    end: string;
    parentTaskId: number | null;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    task?: Task;
    dateIso?: string;
  } | null>(null);
  const [zoomLevel, setZoomLevel] = useState('day');
  const [searchQuery, setSearchQuery] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>('');
  const [efficiencyLoss, setEfficiencyLoss] = useState(0.05);
  const [reassignModalTarget, setReassignModalTarget] = useState<number | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [projectNameDraft, setProjectNameDraft] = useState('');
  const [scrollToTodayTrigger, setScrollToTodayTrigger] = useState(0);
  const [scrollToTaskTrigger, setScrollToTaskTrigger] = useState<{ id: number; seq: number } | null>(null);
  const [highlightedTaskId, setHighlightedTaskId] = useState<number | null>(null);

  const explorerRef = useRef<HTMLDivElement>(null);
  const ganttRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const undoStackRef = useRef<UndoEntry[]>([]);

  const [collapsedParents, setCollapsedParents] = useState<Set<number>>(new Set());
  const [explorerWidth, setExplorerWidth] = useState(460);
  const [isResizing, setIsResizing] = useState<'explorer' | null>(null);
  const [isGloballyDragging, setIsGloballyDragging] = useState(false);
  const mouseDownCoord = useRef({ x: 0, y: 0 });
  const reqSeqRef = useRef(0);

  const editingTask = useMemo(
    () => (editingTaskId !== null ? tasks.find(t => t.id === editingTaskId) ?? null : null),
    [tasks, editingTaskId]
  );

  const activeProject = useMemo(
    () => projects.find(p => p.id === activeProjectId),
    [projects, activeProjectId]
  );

  useEffect(() => {
    setProjectNameDraft(activeProject?.name ?? '');
  }, [activeProject?.id, activeProject?.name]);

  const handleGlobalMouseDown = (e: React.MouseEvent) => {
    mouseDownCoord.current = { x: e.clientX, y: e.clientY };
    setIsGloballyDragging(false);
  };

  const handleGlobalMouseMove = (e: React.MouseEvent) => {
    const dist = Math.hypot(e.clientX - mouseDownCoord.current.x, e.clientY - mouseDownCoord.current.y);
    if (dist > 3) setIsGloballyDragging(true);
  };

  const syncScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (e.currentTarget === explorerRef.current && ganttRef.current) {
      ganttRef.current.scrollTop = e.currentTarget.scrollTop;
    } else if (e.currentTarget === ganttRef.current && explorerRef.current) {
      explorerRef.current.scrollTop = e.currentTarget.scrollTop;
    }
  };

  const showToast = useCallback(
    (message: string, type: 'info' | 'success' | 'error' = 'info', canUndo: boolean = false) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      const id = Date.now();
      setToast({ id, message, type, canUndo });
      toastTimerRef.current = window.setTimeout(
        () => {
          setToast(prev => (prev?.id === id ? null : prev));
        },
        canUndo ? 6000 : 4000
      );
    },
    []
  );

  const pushUndo = useCallback((entry: UndoEntry) => {
    undoStackRef.current = [...undoStackRef.current.slice(-24), entry];
    setUndoCount(undoStackRef.current.length);
  }, []);

  const performUndo = useCallback(async () => {
    const entry = undoStackRef.current.pop();
    setUndoCount(undoStackRef.current.length);
    if (!entry) return;
    try {
      await entry.run();
      showToast(`Undone: ${entry.label}`, 'info');
    } catch (e) {
      showToast(`Undo failed: ${errorMessage(e)}`, 'error');
    }
  }, [showToast]);

  const focusTaskInGantt = useCallback((taskId: number, highlight: boolean = true) => {
    setScrollToTaskTrigger({ id: taskId, seq: Date.now() });
    if (highlight) {
      setHighlightedTaskId(taskId);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedTaskId(prev => (prev === taskId ? null : prev));
      }, 1600);
    }
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingField =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      const modalOpen =
        editingTaskId !== null ||
        createTaskModal !== null ||
        showSettings ||
        showJiraSettings ||
        showNewProjectModal ||
        reassignModalTarget !== null;
      if (isEditingField || modalOpen) return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'z') {
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          performUndo();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (key === 't') {
        e.preventDefault();
        setScrollToTodayTrigger(n => n + 1);
      } else if (key === 'n') {
        e.preventDefault();
        openCreateTaskModal(null);
      } else if (key === 'l') {
        e.preventDefault();
        setShowResourceLoad(v => !v);
      } else if (key === 'w') {
        e.preventDefault();
        setShowWeekends(v => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [performUndo, editingTaskId, createTaskModal, showSettings, showJiraSettings, showNewProjectModal, reassignModalTarget, activeProjectId, activeProject, tasks]);

  const refreshTasks = useCallback(async (projectId: number) => {
    const seq = ++reqSeqRef.current;
    try {
      const fresh = await api<Task[]>(`/projects/${projectId}/tasks`);
      if (seq === reqSeqRef.current) {
        setTasks(fresh);
        setCollapsedParents(new Set(fresh.filter(t => t.is_expanded === 0).map(t => t.id)));
        setErrorBanner(null);
      }
    } catch (e) {
      setErrorBanner(errorMessage(e));
    }
  }, []);

  const refreshResources = useCallback(async (projectId: number) => {
    try {
      const fresh = await api<Resource[]>(`/projects/${projectId}/resources`);
      setResources(fresh);
    } catch (e) {
      setErrorBanner(errorMessage(e));
    }
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const data = await api<Project[]>('/projects');
      setProjects(data);
      setErrorBanner(null);
      if (data.length > 0) {
        setActiveProjectId(prev => prev ?? data[0].id);
      } else {
        setShowNewProjectModal(true);
      }
    } catch (e) {
      setErrorBanner(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    setAssigneeFilter(null);
    setEditingTaskId(null);
    undoStackRef.current = [];
    setUndoCount(0);
    if (activeProjectId !== null) {
      refreshTasks(activeProjectId);
      refreshResources(activeProjectId);
    }
  }, [activeProjectId, refreshTasks, refreshResources]);

  const toggleCollapse = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    const willCollapse = !collapsedParents.has(id);
    setCollapsedParents(prev => {
      const next = new Set(prev);
      if (willCollapse) next.add(id);
      else next.delete(id);
      return next;
    });
    try {
      await api(`/tasks/${id}`, { method: 'PUT', json: { is_expanded: willCollapse ? 0 : 1 } });
    } catch {
      /* non-fatal UI state */
    }
  };

  const buildTaskTree = useCallback(
    (flatTasks: Task[], respectCollapsed: boolean = true): TreeTask[] => {
      const taskMap = new Map<number, TreeTask>();
      const tree: TreeTask[] = [];

      flatTasks.forEach(t => {
        taskMap.set(t.id, { ...t, depth: 0, children: [] });
      });

      flatTasks.forEach(t => {
        if (t.parent_task_id && taskMap.has(t.parent_task_id)) {
          taskMap.get(t.parent_task_id)!.children.push(taskMap.get(t.id)!);
        }
      });

      const roots = flatTasks
        .filter(t => !t.parent_task_id || !taskMap.has(t.parent_task_id))
        .map(r => taskMap.get(r.id)!);

      const flatten = (nodes: TreeTask[], depth: number) => {
        nodes.sort((a, b) => a.order - b.order || a.id - b.id);
        nodes.forEach(node => {
          node.depth = depth;
          tree.push(node);
          if (node.children.length > 0 && (!respectCollapsed || !collapsedParents.has(node.id))) {
            flatten(node.children, depth + 1);
          }
        });
      };

      flatten(roots, 0);
      return tree;
    },
    [collapsedParents]
  );

  const visibleTasks = useMemo(() => {
    const filtered = tasks.filter(t => {
      const matchesSearch = t.title.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesAssignee = assigneeFilter === null || t.assignee_id === assigneeFilter;
      const matchesStatus = statusFilter === '' || (t.status ?? 'TODO') === statusFilter;
      return matchesSearch && matchesAssignee && matchesStatus;
    });
    return buildTaskTree(filtered);
  }, [tasks, searchQuery, assigneeFilter, statusFilter, buildTaskTree]);

  useEffect(() => {
    if (!isResizing) return;
    const handleMouseMove = (e: MouseEvent) => {
      if (isResizing === 'explorer') {
        setExplorerWidth(Math.max(280, Math.min(1000, e.clientX - 60)));
      }
    };
    const handleMouseUp = () => setIsResizing(null);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing]);

  const updateTaskDetails = async (
    id: number,
    updates: TaskPatch,
    closeEditor: boolean = false,
    recordUndo: boolean = true
  ) => {
    const prevTask = tasks.find(t => t.id === id);
    const projectIdAtCall = activeProjectId;
    setTasks(prev => prev.map(t => (t.id === id ? { ...t, ...updates } : t)));
    if (closeEditor) setEditingTaskId(null);

    try {
      await api(`/tasks/${id}`, { method: 'PUT', json: updates });
      if (recordUndo && prevTask) {
        const revertPatch: TaskPatch = {};
        if ('title' in updates) revertPatch.title = prevTask.title;
        if ('effort_hours' in updates) revertPatch.effort_hours = prevTask.effort_hours;
        if ('start_date' in updates && prevTask.start_date) revertPatch.start_date = prevTask.start_date;
        if ('end_date' in updates && prevTask.end_date) revertPatch.end_date = prevTask.end_date;
        if ('assignee_id' in updates) revertPatch.assignee_id = prevTask.assignee_id ?? null;
        if ('status' in updates) revertPatch.status = prevTask.status ?? 'TODO';
        if ('fixed_variable' in updates) revertPatch.fixed_variable = prevTask.fixed_variable;
        if ('parent_task_id' in updates) revertPatch.parent_task_id = prevTask.parent_task_id ?? null;
        if (Object.keys(revertPatch).length > 0) {
          pushUndo({
            label: `Edit "${prevTask.title}"`,
            run: async () => {
              await api(`/tasks/${id}`, { method: 'PUT', json: revertPatch });
              if (projectIdAtCall !== null) await refreshTasks(projectIdAtCall);
            },
          });
        }
      }
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }

    if (activeProjectId !== null) {
      await refreshTasks(activeProjectId);
    }
  };

  // Explicit Task Indentation (→): nest under preceding sibling
  const indentTask = async (id: number) => {
    const target = tasks.find(t => t.id === id);
    if (!target) return;
    const parentKey = target.parent_task_id ?? null;
    const siblings = tasks
      .filter(t => (t.parent_task_id ?? null) === parentKey)
      .sort((a, b) => a.order - b.order || a.id - b.id);
    const idx = siblings.findIndex(t => t.id === id);
    if (idx <= 0) return; // First sibling has no preceding sibling to indent under
    const newParent = siblings[idx - 1];
    setCollapsedParents(prev => {
      const next = new Set(prev);
      next.delete(newParent.id);
      return next;
    });
    await updateTaskDetails(id, { parent_task_id: newParent.id });
  };

  // Explicit Task Outdentation (←): move up one level to grandparent (or root)
  const outdentTask = async (id: number) => {
    const target = tasks.find(t => t.id === id);
    if (!target || !target.parent_task_id) return;
    const currentParent = tasks.find(t => t.id === target.parent_task_id);
    const newParentId = currentParent?.parent_task_id ?? null;
    await updateTaskDetails(id, { parent_task_id: newParentId });
  };

  const linkTasks = async (predId: number, succId: number, enforced: number = 1) => {
    const projectIdAtCall = activeProjectId;
    try {
      await api(`/tasks/${succId}/dependencies/${predId}`, { method: 'POST', params: { enforced } });
      pushUndo({
        label: 'Link tasks',
        run: async () => {
          await api(`/tasks/${succId}/dependencies/${predId}`, { method: 'DELETE' });
          if (projectIdAtCall !== null) await refreshTasks(projectIdAtCall);
        },
      });
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
    if (activeProjectId !== null) {
      await refreshTasks(activeProjectId);
    }
  };

  const unlinkTask = async (succId: number, predId: number) => {
    const projectIdAtCall = activeProjectId;
    const prevDep = tasks.find(t => t.id === succId)?.dependencies.find(d => d.predecessor_id === predId);
    try {
      await api(`/tasks/${succId}/dependencies/${predId}`, { method: 'DELETE' });
      pushUndo({
        label: 'Unlink tasks',
        run: async () => {
          await api(`/tasks/${succId}/dependencies/${predId}`, {
            method: 'POST',
            params: { enforced: prevDep?.is_enforced ?? 1 },
          });
          if (projectIdAtCall !== null) await refreshTasks(projectIdAtCall);
        },
      });
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
    if (activeProjectId !== null) {
      await refreshTasks(activeProjectId);
    }
  };

  const updateDependencyEnforcement = async (succId: number, predId: number, enforced: number) => {
    try {
      await api(`/tasks/${succId}/dependencies/${predId}`, { method: 'PUT', params: { enforced } });
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
    if (activeProjectId !== null) {
      await refreshTasks(activeProjectId);
    }
  };

  // F2: Reorder among siblings (same parent_task_id) and persist via bulk /reorder endpoint
  const updateTaskOrder = async (id: number, direction: 'up' | 'down') => {
    if (activeProjectId === null) return;
    const target = tasks.find(t => t.id === id);
    if (!target) return;

    const parentKey = target.parent_task_id ?? null;
    const siblings = tasks
      .filter(t => (t.parent_task_id ?? null) === parentKey)
      .sort((a, b) => a.order - b.order || a.id - b.id);

    const idx = siblings.findIndex(t => t.id === id);
    if (idx === -1) return;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= siblings.length) return;

    [siblings[idx], siblings[swapIdx]] = [siblings[swapIdx], siblings[idx]];
    const orderUpdates = siblings.map((s, i) => ({ id: s.id, order: i }));
    const orderMap = new Map(orderUpdates.map(u => [u.id, u.order]));

    setTasks(prev => prev.map(t => (orderMap.has(t.id) ? { ...t, order: orderMap.get(t.id)! } : t)));

    try {
      await api(`/projects/${activeProjectId}/tasks/reorder`, { method: 'PUT', json: orderUpdates });
      await refreshTasks(activeProjectId);
    } catch (e) {
      showToast(errorMessage(e), 'error');
      await refreshTasks(activeProjectId);
    }
  };

  const handleExplorerRowClick = (task: Task) => {
    if (!isGloballyDragging) {
      setEditingTaskId(task.id);
    }
  };

  const [draggingExplorerTask, setDraggingExplorerTask] = useState<number | null>(null);

  const handleDragStart = (e: React.DragEvent, id: number) => {
    setDraggingExplorerTask(id);
    e.dataTransfer.setData('text/plain', id.toString());
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = async (e: React.DragEvent, targetId: number | null) => {
    e.preventDefault();
    e.stopPropagation();
    const draggedId = parseInt(e.dataTransfer.getData('text/plain'), 10);
    setDraggingExplorerTask(null);
    if (!draggedId || draggedId === targetId) return;

    const isDescendant = (potentialParent: number, potentialChild: number): boolean => {
      const cTask = tasks.find(t => t.id === potentialChild);
      if (!cTask || !cTask.parent_task_id) return false;
      if (cTask.parent_task_id === potentialParent) return true;
      return isDescendant(potentialParent, cTask.parent_task_id);
    };

    if (targetId !== null && isDescendant(draggedId, targetId)) {
      showToast('Cannot nest a task inside its own descendant.', 'error');
      return;
    }

    // F1: Send explicit `null` when moving back to the root level
    await updateTaskDetails(draggedId, { parent_task_id: targetId });
  };

  const openCreateTaskModal = (parentTaskId: number | null = null, startDateOverride?: string) => {
    if (!activeProjectId) {
      showToast('Create or select a project first.', 'error');
      return;
    }
    const today = new Date();
    const defaultDuration = activeProject?.default_task_duration_days ?? 10;
    const parentTask = parentTaskId ? tasks.find(t => t.id === parentTaskId) : null;
    const baseStartDate = startDateOverride ? parseISO(startDateOverride) : today;
    const start = startDateOverride ?? parentTask?.start_date ?? format(today, 'yyyy-MM-dd');
    const end = startDateOverride
      ? format(addDays(baseStartDate, defaultDuration), 'yyyy-MM-dd')
      : (parentTask?.end_date ?? format(addDays(today, defaultDuration), 'yyyy-MM-dd'));
    setCreateTaskModal({ start, end, parentTaskId });
  };

  const submitCreateTask = async (draft: CreateTaskDraft) => {
    if (!activeProjectId) return;
    try {
      const newTask = await api<Task>(`/projects/${activeProjectId}/tasks`, {
        method: 'POST',
        params: {
          title: draft.title,
          effort: draft.effort_hours,
          start: draft.start_date,
          end: draft.end_date,
          parent_task_id: draft.parent_task_id ?? undefined,
        },
      });
      await api(`/tasks/${newTask.id}`, {
        method: 'PUT',
        json: {
          assignee_id: draft.assignee_id,
          status: draft.status,
          fixed_variable: draft.fixed_variable,
        },
      });
      if (draft.parent_task_id) {
        setCollapsedParents(prev => {
          const next = new Set(prev);
          next.delete(draft.parent_task_id!);
          return next;
        });
      }
      setCreateTaskModal(null);
      await refreshTasks(activeProjectId);
      focusTaskInGantt(newTask.id, true);
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const handleGanttTaskUpdate = async (id: number, newStart: string, newEnd: string) => {
    const task = tasks.find(t => t.id === id);
    if (!task) return;
    if (!task.is_parent) {
      await updateTaskDetails(id, { start_date: newStart, end_date: newEnd });
      return;
    }
    if (!task.start_date || activeProjectId === null) return;
    const deltaDays = differenceInCalendarDays(parseISO(newStart), parseISO(task.start_date));
    if (deltaDays === 0) return;

    // Collect all leaf descendants under this parent
    const leafDescendants: Task[] = [];
    const stack = [task.id];
    const seen = new Set<number>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const kids = tasks.filter(t => t.parent_task_id === cur);
      for (const k of kids) {
        if (k.is_parent) stack.push(k.id);
        else if (k.start_date && k.end_date) leafDescendants.push(k);
      }
    }
    if (leafDescendants.length === 0) return;

    const projectIdAtCall = activeProjectId;
    const prevSnapshots = leafDescendants.map(l => ({
      id: l.id,
      start_date: l.start_date!,
      end_date: l.end_date!,
    }));

    try {
      await Promise.all(
        leafDescendants.map(l =>
          api(`/tasks/${l.id}`, {
            method: 'PUT',
            json: {
              start_date: format(addDays(parseISO(l.start_date!), deltaDays), 'yyyy-MM-dd'),
              end_date: format(addDays(parseISO(l.end_date!), deltaDays), 'yyyy-MM-dd'),
            },
          })
        )
      );
      pushUndo({
        label: `Move "${task.title}"`,
        run: async () => {
          await Promise.all(
            prevSnapshots.map(s =>
              api(`/tasks/${s.id}`, {
                method: 'PUT',
                json: { start_date: s.start_date, end_date: s.end_date },
              })
            )
          );
          await refreshTasks(projectIdAtCall);
        },
      });
      await refreshTasks(activeProjectId);
      showToast(
        `Moved "${task.title}" (${leafDescendants.length} sub-tasks, ${deltaDays > 0 ? '+' : ''}${deltaDays}d).`,
        'info',
        true
      );
    } catch (e) {
      showToast(errorMessage(e), 'error');
      await refreshTasks(activeProjectId);
    }
  };

  const addLocalTask = async (
    parentTaskId: number | null = null,
    startDateOverride?: string,
    openEditor: boolean = false
  ) => {
    if (!activeProjectId) {
      showToast('Create or select a project first.', 'error');
      return;
    }
    const today = new Date();
    const defaultDuration = activeProject?.default_task_duration_days ?? 10;
    const defaultEffort = activeProject?.default_task_effort ?? 20;
    const parentTask = parentTaskId ? tasks.find(t => t.id === parentTaskId) : null;
    const baseStartDate = startDateOverride ? parseISO(startDateOverride) : today;
    const start = startDateOverride ?? parentTask?.start_date ?? format(today, 'yyyy-MM-dd');
    const end = startDateOverride
      ? format(addDays(baseStartDate, defaultDuration), 'yyyy-MM-dd')
      : (parentTask?.end_date ?? format(addDays(today, defaultDuration), 'yyyy-MM-dd'));
    try {
      const newTask = await api<Task>(`/projects/${activeProjectId}/tasks`, {
        method: 'POST',
        params: {
          title: parentTaskId ? 'New Sub-task' : 'New Task',
          effort: defaultEffort,
          start,
          end,
          parent_task_id: parentTaskId ?? undefined,
        },
      });
      if (parentTaskId) {
        setCollapsedParents(prev => {
          const next = new Set(prev);
          next.delete(parentTaskId);
          return next;
        });
      }
      if (resources.length > 0) {
        await api(`/tasks/${newTask.id}`, { method: 'PUT', json: { assignee_id: resources[0].id } });
      }
      await refreshTasks(activeProjectId);
      focusTaskInGantt(newTask.id, true);
      if (openEditor) {
        setEditingTaskId(newTask.id);
      }
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const deleteTask = async (id: number) => {
    const taskToDelete = tasks.find(t => t.id === id);
    const projectIdAtCall = activeProjectId;
    const hasKids = tasks.some(t => t.parent_task_id === id);
    const msg = hasKids
      ? 'Delete this parent task? Its sub-tasks will be kept and moved up one level.'
      : 'Delete this task?';
    if (window.confirm(msg)) {
      try {
        await api(`/tasks/${id}`, { method: 'DELETE' });
        setEditingTaskId(null);
        if (taskToDelete && projectIdAtCall !== null && taskToDelete.start_date && taskToDelete.end_date) {
          pushUndo({
            label: `Delete "${taskToDelete.title}"`,
            run: async () => {
              const restored = await api<Task>(`/projects/${projectIdAtCall}/tasks`, {
                method: 'POST',
                params: {
                  title: taskToDelete.title,
                  effort: taskToDelete.effort_hours ?? 0,
                  start: taskToDelete.start_date,
                  end: taskToDelete.end_date,
                  parent_task_id: taskToDelete.parent_task_id ?? undefined,
                },
              });
              await api(`/tasks/${restored.id}`, {
                method: 'PUT',
                json: {
                  assignee_id: taskToDelete.assignee_id ?? null,
                  status: taskToDelete.status ?? 'TODO',
                  fixed_variable: taskToDelete.fixed_variable,
                },
              });
              await refreshTasks(projectIdAtCall);
              focusTaskInGantt(restored.id, true);
            },
          });
          showToast(`Deleted "${taskToDelete.title}"`, 'info', true);
        }
        if (activeProjectId !== null) await refreshTasks(activeProjectId);
      } catch (e) {
        showToast(errorMessage(e), 'error');
      }
    }
  };

  // F4: Commit project rename on blur/Enter instead of every keystroke
  const commitProjectRename = async () => {
    if (!activeProject) return;
    const trimmed = projectNameDraft.trim();
    if (!trimmed || trimmed === activeProject.name) {
      setProjectNameDraft(activeProject.name);
      return;
    }
    setProjects(prev => prev.map(p => (p.id === activeProject.id ? { ...p, name: trimmed } : p)));
    try {
      await api(`/projects/${activeProject.id}`, { method: 'PUT', json: { name: trimmed } });
    } catch (e) {
      showToast(errorMessage(e), 'error');
      await loadProjects();
    }
  };

  const updateActiveProject = async (updates: Partial<Omit<Project, 'id' | 'source'>>) => {
    if (!activeProject) return;
    try {
      const updated = await api<Project>(`/projects/${activeProject.id}`, { method: 'PUT', json: updates });
      setProjects(prev => prev.map(p => (p.id === updated.id ? updated : p)));
      await refreshTasks(activeProject.id);
    } catch (e) {
      showToast(errorMessage(e), 'error');
      await loadProjects();
    }
  };

  const deleteProject = async (id: number, name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`Delete project "${name}" and all its tasks?`)) return;
    try {
      await api(`/projects/${id}`, { method: 'DELETE' });
      const remaining = projects.filter(p => p.id !== id);
      setProjects(remaining);
      if (activeProjectId === id) {
        if (remaining.length > 0) {
          setActiveProjectId(remaining[0].id);
        } else {
          setActiveProjectId(null);
          setTasks([]);
          setResources([]);
          setShowNewProjectModal(true);
        }
      }
    } catch (err) {
      showToast(errorMessage(err), 'error');
    }
  };

  const exportProjectJson = async () => {
    if (!activeProjectId || !activeProject) return;
    try {
      const data = await api(`/projects/${activeProjectId}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeProject.name.replace(/[^a-z0-9_-]+/gi, '_')}_backup.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Project backup exported.', 'success');
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const exportAllProjectsJson = async () => {
    if (projects.length === 0) return;
    try {
      const exports = await Promise.all(projects.map(p => api<Record<string, unknown>>(`/projects/${p.id}/export`)));
      const bundle = {
        version: 2,
        exported_at: new Date().toISOString(),
        projects: exports,
      };
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `TrianglePlanner_workspace_backup.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported all ${projects.length} projects.`, 'success');
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const exportProjectCsv = () => {
    if (!activeProject) return;
    const resMap = new Map(resources.map(r => [r.id, r.name]));
    const header = ['ID', 'Parent ID', 'Title', 'Status', 'Start Date', 'End Date', 'Effort Hours', 'Assignee', 'Fixed Variable', 'Predecessors'];
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = buildTaskTree(tasks, false).map(t => [
      t.id,
      t.parent_task_id ?? '',
      t.title,
      t.status ?? 'TODO',
      t.start_date ?? '',
      t.end_date ?? '',
      t.effort_hours,
      t.assignee_id ? (resMap.get(t.assignee_id) ?? '') : '',
      t.fixed_variable,
      t.dependencies.map(d => d.predecessor_id).join(';'),
    ]);
    const csv = [header, ...rows].map(r => r.map(escapeCsv).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeProject.name.replace(/[^a-z0-9_-]+/gi, '_')}_tasks.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text) as Record<string, unknown>;
      if (Array.isArray(payload?.projects)) {
        const createdList: Project[] = [];
        for (const entry of payload.projects) {
          const created = await api<Project>('/projects/import', { method: 'POST', json: entry });
          createdList.push(created);
        }
        if (createdList.length > 0) {
          setProjects(prev => [...prev, ...createdList]);
          setActiveProjectId(createdList[createdList.length - 1].id);
          showToast(`Imported ${createdList.length} projects.`, 'success');
        }
      } else {
        const created = await api<Project>('/projects/import', { method: 'POST', json: payload });
        setProjects(prev => [...prev, created]);
        setActiveProjectId(created.id);
        showToast(`Imported "${created.name}".`, 'success');
      }
    } catch (err) {
      showToast(`Import failed: ${errorMessage(err)}`, 'error');
    }
  };

  const nextUniqueResourceName = (baseName: string) => {
    const existing = new Set(resources.map(r => r.name));
    if (!existing.has(baseName)) return baseName;
    let counter = 2;
    while (existing.has(`${baseName} ${counter}`)) counter++;
    return `${baseName} ${counter}`;
  };

  const addResource = async (name: string) => {
    if (!activeProjectId) return;
    const finalName = nextUniqueResourceName(name);

    try {
      const newRes = await api<Resource>(`/projects/${activeProjectId}/resources`, {
        method: 'POST',
        params: { name: finalName, capacity: 40, days: 5 },
      });
      setResources(prev => [...prev, newRes]);
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const deleteResource = async (id: number) => {
    if (window.confirm('Delete this resource?')) {
      try {
        await api(`/resources/${id}`, { method: 'DELETE' });
        setResources(prev => prev.filter(r => r.id !== id));
        setAssigneeFilter(prev => (prev === id ? null : prev));
      } catch (e) {
        const msg = errorMessage(e);
        if (msg === 'Reassign tasks first.') {
          setReassignModalTarget(id);
        } else {
          showToast(msg, 'error');
        }
      }
    }
  };

  const handleReassignAndDelete = async (fromId: number, toId: number) => {
    try {
      await api('/tasks/bulk-reassign', { method: 'PUT', params: { from_res_id: fromId, to_res_id: toId } });
      await api(`/resources/${fromId}`, { method: 'DELETE' });
      setResources(prev => prev.filter(r => r.id !== fromId));
      setAssigneeFilter(prev => (prev === fromId ? null : prev));
      setReassignModalTarget(null);
      if (activeProjectId !== null) await refreshTasks(activeProjectId);
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  // Q11: On error, re-fetch resources and rethrow so TeamSettings resets the rejected input
  const updateResourceData = async (id: number, updates: Partial<Omit<Resource, 'id'>>) => {
    try {
      const updated = await api<Resource>(`/resources/${id}`, { method: 'PUT', json: updates });
      setResources(prev => prev.map(r => (r.id === id ? updated : r)));
      if (activeProjectId !== null) await refreshTasks(activeProjectId);
    } catch (e) {
      showToast(errorMessage(e), 'error');
      if (activeProjectId !== null) await refreshResources(activeProjectId);
      throw e;
    }
  };

  const splitTask = async (task: Task, overrideEffort?: number) => {
    if (!activeProjectId || !task.start_date || !task.end_date || task.is_parent) return;
    const totalEffort = Math.max(0, overrideEffort ?? task.effort_hours ?? 0);
    const partEffort = Number(((totalEffort * (1 + efficiencyLoss)) / 2).toFixed(2));

    // Pick another resource with the fewest assigned leaf hours, or create a helper
    const otherResources = resources.filter(r => r.id !== task.assignee_id);
    let targetResId = otherResources
      .map(r => ({
        id: r.id,
        load: tasks
          .filter(t => !t.is_parent && t.assignee_id === r.id)
          .reduce((sum, t) => sum + (t.effort_hours || 0), 0),
      }))
      .sort((a, b) => a.load - b.load)[0]?.id;

    try {
      if (!targetResId) {
        const newP = await api<Resource>(`/projects/${activeProjectId}/resources`, {
          method: 'POST',
          params: { name: nextUniqueResourceName('New Helper'), capacity: 40, days: 5 },
        });
        targetResId = newP.id;
        setResources(prev => [...prev, newP]);
      }

      const partMatch = task.title.match(/^(.*?)\s*\(Part\s+(\d+)\)$/i);
      if (partMatch && task.parent_task_id) {
        // Already a split sub-task: reduce this part and add a sibling part under the same parent
        const baseTitle = partMatch[1].trim();
        const siblingNums = tasks
          .filter(t => t.parent_task_id === task.parent_task_id)
          .map(t => {
            const m = t.title.match(/\(Part\s+(\d+)\)$/i);
            return m ? parseInt(m[1], 10) : 0;
          });
        const nextPartNum = Math.max(2, ...siblingNums) + 1;

        await api(`/tasks/${task.id}`, { method: 'PUT', json: { effort_hours: partEffort } });
        const newPart = await api<Task>(`/projects/${activeProjectId}/tasks`, {
          method: 'POST',
          params: {
            title: `${baseTitle} (Part ${nextPartNum})`,
            effort: partEffort,
            start: task.start_date,
            end: task.end_date,
            parent_task_id: task.parent_task_id,
          },
        });
        await api(`/tasks/${newPart.id}`, {
          method: 'PUT',
          json: {
            assignee_id: targetResId,
            fixed_variable: task.fixed_variable,
            status: task.status ?? 'TODO',
          },
        });
        setEditingTaskId(null);
        await refreshTasks(activeProjectId);
        focusTaskInGantt(newPart.id, true);
        showToast(
          `Split into Part ${nextPartNum} (${partEffort}h each, +${Math.round(efficiencyLoss * 100)}% overhead).`,
          'success'
        );
      } else {
        // Convert this task into a parent container with 2 parallel sub-tasks (Part 1 & Part 2)
        const part1 = await api<Task>(`/projects/${activeProjectId}/tasks`, {
          method: 'POST',
          params: {
            title: `${task.title} (Part 1)`,
            effort: partEffort,
            start: task.start_date,
            end: task.end_date,
            parent_task_id: task.id,
          },
        });
        await api(`/tasks/${part1.id}`, {
          method: 'PUT',
          json: {
            assignee_id: task.assignee_id ?? null,
            fixed_variable: task.fixed_variable,
            status: task.status ?? 'TODO',
          },
        });

        const part2 = await api<Task>(`/projects/${activeProjectId}/tasks`, {
          method: 'POST',
          params: {
            title: `${task.title} (Part 2)`,
            effort: partEffort,
            start: task.start_date,
            end: task.end_date,
            parent_task_id: task.id,
          },
        });
        await api(`/tasks/${part2.id}`, {
          method: 'PUT',
          json: {
            assignee_id: targetResId,
            fixed_variable: task.fixed_variable,
            status: task.status ?? 'TODO',
          },
        });

        await api(`/tasks/${task.id}`, {
          method: 'PUT',
          json: { assignee_id: null, is_expanded: 1 },
        });

        setCollapsedParents(prev => {
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
        setEditingTaskId(null);
        await refreshTasks(activeProjectId);
        focusTaskInGantt(task.id, true);
        showToast(
          `Split "${task.title}" into 2 linked sub-tasks (${partEffort}h each, +${Math.round(efficiencyLoss * 100)}% overhead).`,
          'success'
        );
      }
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const pullFromJira = async () => {
    if (!activeProjectId) return;
    if (window.confirm('Pull issues from Jira? This will update local tasks.')) {
      try {
        const data = await api<{ pulled_count: number }>(`/projects/${activeProjectId}/jira-pull`, { method: 'POST' });
        showToast(`Synchronized ${data.pulled_count} tasks from Jira.`, 'success');
        await refreshTasks(activeProjectId);
        await refreshResources(activeProjectId);
      } catch (e) {
        showToast(`Jira pull failed: ${errorMessage(e)}`, 'error');
      }
    }
  };

  const pushToJira = async () => {
    if (!activeProjectId) return;
    if (window.confirm('Push local dates and estimates to Jira?')) {
      try {
        const data = await api<{ success_count: number; fail_count: number; errors: string[] }>(
          `/projects/${activeProjectId}/jira-push`,
          { method: 'POST' }
        );
        if (data.fail_count > 0) {
          showToast(`Updated ${data.success_count}, failed ${data.fail_count}: ${data.errors[0] ?? ''}`, 'error');
        } else {
          showToast(`Pushed ${data.success_count} issues to Jira.`, 'success');
        }
      } catch (e) {
        showToast(`Jira push failed: ${errorMessage(e)}`, 'error');
      }
    }
  };

  const createNewProject = async (name: string, source: Project['source']) => {
    try {
      const newP = await api<Project>('/projects', { method: 'POST', params: { name, source } });
      setProjects(prev => [...prev, newP]);
      setActiveProjectId(newP.id);
      setShowNewProjectModal(false);
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  const handleResetWorkspace = async () => {
    if (!window.confirm('Reset all browser-stored projects to the Demo Project? Export JSON first if you want a backup.')) {
      return;
    }
    resetLocalWorkspace();
    setActiveProjectId(null);
    setShowSettings(false);
    await loadProjects();
    showToast('Workspace reset to Demo Project.', 'info');
  };

  // P3: Clean way to stop the background server when running as a windowless .exe
  const quitServer = async () => {
    if (!window.confirm('Stop the TrianglePlanner background server?')) return;
    try {
      await api('/shutdown', { method: 'POST', headers: { 'x-triangle': '1' } });
      setErrorBanner('TrianglePlanner server has been stopped. You can close this browser tab.');
    } catch {
      setErrorBanner('TrianglePlanner server has been stopped. You can close this browser tab.');
    }
  };

  return (
    <div className="app-container" onMouseDown={handleGlobalMouseDown} onMouseMove={handleGlobalMouseMove}>
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={handleImportJson}
      />

      {errorBanner && (
        <div
          style={{
            background: '#fef2f2',
            color: 'var(--danger-color)',
            padding: '8px 16px',
            fontSize: '0.85rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderBottom: '1px solid #fecaca',
          }}
        >
          <span>⚠️ {errorBanner}</span>
          <button
            onClick={() => setErrorBanner(null)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}
          >
            ✕
          </button>
        </div>
      )}

      {reassignModalTarget !== null && (
        <ReassignModal
          fromId={reassignModalTarget}
          resources={resources}
          onConfirm={handleReassignAndDelete}
          onClose={() => setReassignModalTarget(null)}
        />
      )}

      {showSettings && (
        <TeamSettings
          project={activeProject}
          onUpdateProject={updateActiveProject}
          resources={resources}
          efficiencyLoss={efficiencyLoss}
          onEfficiencyLossChange={setEfficiencyLoss}
          onUpdate={updateResourceData}
          onAdd={() => addResource('New Team Member')}
          onDelete={deleteResource}
          onExportAll={projects.length > 0 ? exportAllProjectsJson : undefined}
          onResetWorkspace={IS_STANDALONE ? handleResetWorkspace : undefined}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showJiraSettings && activeProjectId !== null && (
        <JiraSettings
          projectId={activeProjectId}
          onClose={() => setShowJiraSettings(false)}
          onError={setErrorBanner}
          onNotify={(msg, type) => showToast(msg, type ?? 'info')}
        />
      )}

      {showNewProjectModal && (
        <NewProjectModal
          canCancel={projects.length > 0}
          onCreate={createNewProject}
          onCancel={() => setShowNewProjectModal(false)}
        />
      )}

      {createTaskModal && (
        <CreateTaskModal
          initialStart={createTaskModal.start}
          initialEnd={createTaskModal.end}
          defaultEffort={activeProject?.default_task_effort ?? 20}
          parentTaskId={createTaskModal.parentTaskId}
          parentTitle={
            createTaskModal.parentTaskId
              ? tasks.find(t => t.id === createTaskModal.parentTaskId)?.title
              : undefined
          }
          resources={resources}
          onCreate={submitCreateTask}
          onCancel={() => setCreateTaskModal(null)}
        />
      )}

      {editingTask && (
        <TaskEditor
          task={editingTask}
          tasks={tasks}
          resources={resources}
          efficiencyLoss={efficiencyLoss}
          onPatch={patch => updateTaskDetails(editingTask.id, patch)}
          onAddSubtask={() => addLocalTask(editingTask.id)}
          onLink={predId => linkTasks(predId, editingTask.id, 1)}
          onUnlink={predId => unlinkTask(editingTask.id, predId)}
          onEnforce={(predId, enforced) => updateDependencyEnforcement(editingTask.id, predId, enforced)}
          onSplit={overrideEffort => splitTask(editingTask, overrideEffort)}
          onDelete={() => deleteTask(editingTask.id)}
          onClose={() => setEditingTaskId(null)}
        />
      )}

      <header className="app-tabs">
        {projects.map(p => (
          <div
            key={p.id}
            className={`project-tab ${activeProjectId === p.id ? 'active' : ''}`}
            onClick={() => setActiveProjectId(p.id)}
          >
            <span className={`source-indicator ${p.source}`} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
            <span
              className="close-tab-icon"
              title="Delete project"
              onClick={e => deleteProject(p.id, p.name, e)}
            >
              ×
            </span>
          </div>
        ))}
        <button className="new-project-btn" onClick={() => setShowNewProjectModal(true)} title="Create new project">
          +
        </button>
      </header>

      <div className="workspace-wrapper">
        <aside className="global-nav">
          <button className="nav-item active" title="Tasks & Timeline">
            ☰
          </button>
          <button className="nav-item" onClick={() => setShowSettings(true)} title="Project & Team Settings">
            👤
          </button>
          {activeProject?.source === 'jira' && (
            <button className="nav-item" onClick={() => setShowJiraSettings(true)} title="Jira Integration">
              ⚙️
            </button>
          )}
          <div style={{ flex: 1 }} />
          {activeProject?.source === 'jira' && (
            <>
              <button className="nav-item" onClick={pullFromJira} title="Pull Sync from Jira">
                ↓
              </button>
              <button className="nav-item" onClick={pushToJira} title="Push Sync to Jira">
                ↑
              </button>
            </>
          )}
          {!IS_STANDALONE && (
            <button
              className="nav-item"
              onClick={quitServer}
              title="Quit TrianglePlanner Server"
              style={{ marginBottom: '12px', opacity: 0.75 }}
            >
              ⏻
            </button>
          )}
        </aside>

        <div className="main-content">
          <div className="app-toolbar">
            <div className="toolbar-left" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                className="project-name-input"
                value={projectNameDraft}
                onChange={e => setProjectNameDraft(e.target.value)}
                onBlur={commitProjectRename}
                onKeyDown={e => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
              {activeProject?.deadline && (
                <span className="deadline-pill" title="Project Deadline (edit in Project & Team Settings)">
                  Due {activeProject.deadline}
                </span>
              )}
            </div>
            <div className="toolbar-right">
              <div className="zoom-control">
                <button
                  className="toolbar-action-btn"
                  onClick={performUndo}
                  disabled={undoCount === 0}
                  title="Undo last action (Ctrl+Z)"
                >
                  ↶ Undo
                </button>
                <button
                  className="toolbar-action-btn"
                  onClick={exportProjectJson}
                  title="Export project backup as JSON"
                >
                  Export JSON
                </button>
                <button
                  className="toolbar-action-btn"
                  onClick={exportProjectCsv}
                  title="Export task list as CSV"
                >
                  CSV
                </button>
                <button
                  className="toolbar-action-btn"
                  onClick={() => importInputRef.current?.click()}
                  title="Import project backup from JSON"
                >
                  Import
                </button>
                <button
                  className="toolbar-action-btn"
                  onClick={() => setScrollToTodayTrigger(n => n + 1)}
                  title="Scroll timeline to Today (Shortcut: T)"
                >
                  Today
                </button>
                <label style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center' }}>
                  <input type="checkbox" checked={showWeekends} onChange={e => setShowWeekends(e.target.checked)} />{' '}
                  Weekends
                </label>
                <label style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={showCriticalOnly}
                    onChange={e => setShowCriticalOnly(e.target.checked)}
                  />{' '}
                  Critical Path
                </label>
                <label style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={showResourceLoad}
                    onChange={e => setShowResourceLoad(e.target.checked)}
                  />{' '}
                  Resource Load
                </label>
                <button
                  className="zoom-btn"
                  onClick={() => setZoomLevel(z => (z === 'year' ? 'month' : z === 'month' ? 'week' : 'day'))}
                  title="Zoom In"
                >
                  +
                </button>
                <button
                  className="zoom-btn"
                  onClick={() => setZoomLevel(z => (z === 'day' ? 'week' : z === 'week' ? 'month' : 'year'))}
                  title="Zoom Out"
                >
                  −
                </button>
                <span className="zoom-label">{zoomLevel}</span>
              </div>
            </div>
          </div>

          <div className="filter-bar">
            <input
              className="filter-input"
              placeholder="Search tasks..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
            <select
              className="filter-select"
              value={assigneeFilter || ''}
              onChange={e => setAssigneeFilter(e.target.value ? parseInt(e.target.value, 10) : null)}
            >
              <option value="">All Assignees</option>
              {resources.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <select
              className="filter-select"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as TaskStatus | '')}
            >
              <option value="">All Statuses</option>
              <option value="TODO">To Do</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="DONE">Done</option>
            </select>
          </div>

          <div className="editor-layout">
            <aside className="task-explorer" style={{ width: `${explorerWidth}px` }}>
              <div className="explorer-resizer" onMouseDown={() => setIsResizing('explorer')} />
              <div
                className="explorer-toolbar"
                onDragOver={handleDragOver}
                onDrop={e => handleDrop(e, null)}
                title="Drop a sub-task here to move it back to the root level"
              >
                <button className="small-add-btn" onClick={() => addLocalTask(null)} title="Add root task">
                  +
                </button>
                <span>Explorer</span>
              </div>
              <div
                className="explorer-tree"
                ref={explorerRef}
                onScroll={syncScroll}
                onDragOver={handleDragOver}
                onDrop={e => draggingExplorerTask && handleDrop(e, null)}
              >
                {visibleTasks.map(task => {
                  const assignee = resources.find(r => r.id === task.assignee_id);
                  const depth = task.depth || 0;
                  const hasChildren = tasks.some(t => t.parent_task_id === task.id);
                  const isCollapsed = collapsedParents.has(task.id);

                  const parentKey = task.parent_task_id ?? null;
                  const siblings = tasks
                    .filter(t => (t.parent_task_id ?? null) === parentKey)
                    .sort((a, b) => a.order - b.order || a.id - b.id);
                  const canIndent = siblings.findIndex(t => t.id === task.id) > 0;
                  const canOutdent = task.parent_task_id != null;

                  return (
                    <div
                      key={task.id}
                      className={`tree-item ${draggingExplorerTask === task.id ? 'dragging' : ''}`}
                      onClick={() => handleExplorerRowClick(task)}
                      onContextMenu={e => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, task });
                      }}
                      style={{ paddingLeft: `${depth * 18 + 8}px` }}
                      draggable
                      onDragStart={e => handleDragStart(e, task.id)}
                      onDragOver={handleDragOver}
                      onDrop={e => handleDrop(e, task.id)}
                    >
                      <div className="reorder-btns" onClick={e => e.stopPropagation()}>
                        <button onClick={() => updateTaskOrder(task.id, 'up')} title="Move up (higher priority)">
                          ▲
                        </button>
                        <button onClick={() => updateTaskOrder(task.id, 'down')} title="Move down (lower priority)">
                          ▼
                        </button>
                        <button
                          disabled={!canOutdent}
                          onClick={() => outdentTask(task.id)}
                          title="Outdent (move up one hierarchy level)"
                        >
                          ←
                        </button>
                        <button
                          disabled={!canIndent}
                          onClick={() => indentTask(task.id)}
                          title="Indent (make sub-task of task above)"
                        >
                          →
                        </button>
                        <button
                          onClick={() => addLocalTask(task.id)}
                          title="Add sub-task inside this task"
                        >
                          +
                        </button>
                        <button
                          onClick={() => focusTaskInGantt(task.id, true)}
                          title="Scroll Gantt to this task"
                        >
                          ⌖
                        </button>
                      </div>

                      {hasChildren ? (
                        <div className="collapse-toggle" onClick={e => toggleCollapse(task.id, e)}>
                          {isCollapsed ? '+' : '−'}
                        </div>
                      ) : (
                        <div style={{ width: '18px', flexShrink: 0 }} />
                      )}

                      {!task.is_parent && (task.effort_hours || 0) === 0 ? (
                        <span className="milestone-icon" title="Milestone (0h effort)">
                          ◆
                        </span>
                      ) : (
                        <span
                          className={`status-dot ${(task.status ?? 'TODO').toLowerCase()}`}
                          title={`Status: ${task.status ?? 'TODO'}`}
                        />
                      )}

                      <span
                        className="task-name-text"
                        style={{
                          fontWeight: task.is_parent ? 600 : 500,
                          textDecoration: task.status === 'DONE' ? 'line-through' : 'none',
                          opacity: task.status === 'DONE' ? 0.65 : 1,
                        }}
                      >
                        {task.title}
                      </span>

                      {task.fixed_variable === 'effort' && (
                        <div className="fixed-indicator effort" title="Effort Fixed">
                          E
                        </div>
                      )}
                      {task.fixed_variable === 'time' && (
                        <div className="fixed-indicator time" title="Time Fixed">
                          T
                        </div>
                      )}
                      {/* F5: Parents aggregate children and don't consume assignee capacity */}
                      <span className="task-assignee-text">{task.is_parent ? '—' : assignee?.name || '---'}</span>
                      {task.is_illegal && (
                        <span className="stress-badge critical" title={task.illegal_reason || 'Constraint violation'}>
                          !
                        </span>
                      )}
                    </div>
                  );
                })}
                <div className="explorer-bottom-spacer" />
              </div>
            </aside>
            <section className="gantt-view" ref={ganttRef} onScroll={syncScroll}>
              <GanttChart
                tasks={visibleTasks}
                resources={resources}
                projectDeadline={activeProject?.deadline}
                scrollToTodayTrigger={scrollToTodayTrigger}
                scrollToTaskTrigger={scrollToTaskTrigger}
                highlightedTaskId={highlightedTaskId}
                zoomLevel={zoomLevel}
                onTaskUpdate={handleGanttTaskUpdate}
                onTaskClick={id => setEditingTaskId(id)}
                onCreateTaskAtDate={dateIso => openCreateTaskModal(null, dateIso)}
                onContextMenuRequest={info => setContextMenu(info)}
                onTimelineMetrics={setTimelineMetrics}
                onLinkTasks={(p, s) => linkTasks(p, s, 1)}
                onZoomChange={setZoomLevel}
                showWeekends={showWeekends}
                showCriticalOnly={showCriticalOnly}
                dependencies={visibleTasks.flatMap(t => t.dependencies || [])}
              />
            </section>
          </div>
          {showResourceLoad && resources.length > 0 && timelineMetrics.timelineDays.length > 0 && (
            <ResourceLoadPanel
              tasks={tasks}
              resources={resources}
              timelineDays={timelineMetrics.timelineDays}
              colWidth={timelineMetrics.colWidth}
              explorerWidth={explorerWidth}
              scrollLeft={timelineMetrics.scrollLeft}
              viewportWidth={timelineMetrics.clientWidth}
              onHorizontalScroll={left => {
                if (ganttRef.current && Math.abs(ganttRef.current.scrollLeft - left) > 1) {
                  ganttRef.current.scrollLeft = left;
                }
              }}
            />
          )}
        </div>
      </div>

      {contextMenu && (
        <div
          className="custom-context-menu"
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 210)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 250)),
          }}
          onClick={e => e.stopPropagation()}
        >
          {contextMenu.task ? (
            <>
              <div className="context-menu-header">{contextMenu.task.title}</div>
              <button
                onClick={() => {
                  setEditingTaskId(contextMenu.task!.id);
                  setContextMenu(null);
                }}
              >
                Edit Task
              </button>
              <button
                onClick={() => {
                  openCreateTaskModal(contextMenu.task!.id);
                  setContextMenu(null);
                }}
              >
                + Add Sub-task
              </button>
              <button
                onClick={() => {
                  focusTaskInGantt(contextMenu.task!.id, true);
                  setContextMenu(null);
                }}
              >
                ⌖ Focus in Timeline
              </button>
              {!contextMenu.task.is_parent && (contextMenu.task.is_illegal || contextMenu.task.stress > 1.0) && (
                <button
                  onClick={() => {
                    const t = contextMenu.task!;
                    setContextMenu(null);
                    splitTask(t);
                  }}
                >
                  ✂ Split Task
                </button>
              )}
              <div className="context-menu-sep" />
              <button
                onClick={() => {
                  const t = contextMenu.task!;
                  const nextStatus: TaskStatus =
                    t.status === 'DONE' ? 'TODO' : t.status === 'IN_PROGRESS' ? 'DONE' : 'IN_PROGRESS';
                  setContextMenu(null);
                  updateTaskDetails(t.id, { status: nextStatus });
                }}
              >
                Status → {contextMenu.task.status === 'DONE' ? 'To Do' : contextMenu.task.status === 'IN_PROGRESS' ? 'Done' : 'In Progress'}
              </button>
              <div className="context-menu-sep" />
              <button
                className="danger"
                onClick={() => {
                  const id = contextMenu.task!.id;
                  setContextMenu(null);
                  deleteTask(id);
                }}
              >
                Delete Task
              </button>
            </>
          ) : (
            <>
              <div className="context-menu-header">
                {contextMenu.dateIso ? `Timeline (${contextMenu.dateIso})` : 'Timeline'}
              </div>
              <button
                onClick={() => {
                  openCreateTaskModal(null, contextMenu.dateIso);
                  setContextMenu(null);
                }}
              >
                + New Task here
              </button>
              <button
                onClick={() => {
                  setScrollToTodayTrigger(n => n + 1);
                  setContextMenu(null);
                }}
              >
                Jump to Today
              </button>
              <div className="context-menu-sep" />
              <button
                onClick={() => {
                  setShowResourceLoad(v => !v);
                  setContextMenu(null);
                }}
              >
                {showResourceLoad ? 'Hide Resource Load' : 'Show Resource Load'}
              </button>
              <button
                onClick={() => {
                  setShowWeekends(v => !v);
                  setContextMenu(null);
                }}
              >
                {showWeekends ? 'Hide Weekends' : 'Show Weekends'}
              </button>
            </>
          )}
        </div>
      )}

      {toast && (
        <div className={`toast-notification toast-${toast.type}`} role="status">
          <span>{toast.message}</span>
          {toast.canUndo && (
            <button
              className="toast-undo-btn"
              onClick={() => {
                setToast(null);
                performUndo();
              }}
            >
              Undo
            </button>
          )}
          <button className="toast-close-btn" onClick={() => setToast(null)} title="Dismiss">
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

export default App;

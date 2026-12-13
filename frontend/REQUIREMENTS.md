# Triangle Planner Requirements & Test Cases

## 1. UI Layout & Navigation
- **[REQ-01] Horizontal Timeline:** The Gantt chart must display dates horizontally.
- **[REQ-02] Full Screen Layout:** The application must utilize the full window width (no large white bars).
- **[REQ-13] Project Renaming:** Users must be able to rename a project directly in the toolbar.
- **[REQ-14] Zoom Controls:** Navigation via **+** (zoom in) and **-** (zoom out) buttons, supporting views from Days up to Years.
- **[REQ-15] Week/Year Markers:** Explicitly display week numbers (W20) and year numbers (2026) at appropriate zoom levels.
- **[REQ-16] Weekend Visualization:** Saturdays and Sundays must be highlighted (grey background).

## 2. Resource & Team Management
- **[REQ-05] Editable Data:** Person names, weekly hours, and working days (1-7) must be editable and persistent.
- **[REQ-18] Unproductivity Factor:** Support for an "Unproductivity" field (default 5%) that reduces effective daily capacity.
- **[REQ-07] Person Deletion:** Deleting a person with active tasks must trigger a bulk-reassignment dialog.
- **[REQ-08] No Unassigned Tasks:** Tasks cannot be created unless at least one person exists.
- **[REQ-19] Project Isolation:** Each project must have its own independent list of persons (resources).

## 3. Task Management & Scheduling
- **[REQ-12] Task Creation:** Users must be able to create new local tasks easily.
- **[REQ-20] Priority Scheduling:** The vertical order of tasks in the explorer determines resource priority (tasks at the top get capacity first).
- **[REQ-21] Visual Linking:** Ability to drag a "link handle" on the Gantt chart to create predecessor relationships.
- **[REQ-22] Manual Date Entry:** The Task Details modal must provide standard date pickers for Start and End dates.
- **[REQ-17] Modal Interaction:** The "Edit Details" modal must **only** open on a stationary click, never after a drag or resize action.

## 4. Analysis & Logic
- **[REQ-09] Stress Analysis:** Tasks exceeding legal daily hours must be flagged as "Illegal" (grayed out).
- **[REQ-10] Reachability:** "Fixed Time" tasks must show stress if effort cannot fit within the timeframe.
- **[REQ-23] Task Splitting Alert:** If a "Time Fixed" task cannot be finished, the UI must promote splitting it into two tasks.

## 5. Integration
- **[REQ-11] Jira Sync Settings:** Jira integration settings must be hidden for local projects and clearly visible for Jira projects.

---

## Testing Strategy
- **E2E Tests (Playwright):** Testing UI interactions, modal flows, and layout against REQ IDs.
- **Unit Tests (Vitest):** Testing scheduling logic and date calculations.

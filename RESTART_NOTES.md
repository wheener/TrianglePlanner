# State & Open Tasks - TrianglePlanner

## Completed State
- [x] Multi-Project Tab System (Isolates Resources and Tasks).
- [x] Priority Scheduling: Task order in list determines resource allocation.
- [x] Visual Task Linking: Drag connector handle on task bars to link predecessors.
- [x] Task Reordering: Larger ▲/▼ buttons for clear priority management.
- [x] UI Interaction Fixes: "Edit Details" only opens on click (no drag popups).
- [x] Data Persistence: Resource names and capacity save reliably.
- [x] Weekend Logic: Saturday and Sunday are strictly non-working days for 5-day workers.
- [x] Task Modal Improvements: Manual Start/End date entry, Predecessor/Successor fields.
- [x] Assignee Visibility: New column in explorer list shows assignee name.
- [x] Standalone Build: Rebuilt launcher.exe with all latest features.

## Open Tasks for Next Session
1. **Jira Integration Finalization:** Implement OAuth/API Token storage and actual field sync logic.
- [x] Advanced Hierarchy: Implement full sub-task nesting and roll-up effort calculation.
- [ ] Export/Import: Support for CSV or JSON project backups.


## Open Tasks for Next Session
1. **Jira API Connector:** Implement the actual fetching/pushing logic using Jira REST API.
2. **Local Persistence:** Connect remaining frontend UI states to FastAPI CRUD endpoints.
3. **Database Migration:** Finalize PostgreSQL schema for "People" vs "Resources".
4. **Standalone Packaging:** Research and implement the PyInstaller/Electron bundle for the `.exe` distribution.

## Tech Decisions
- Frontend is row-aligned between Explorer and Gantt.
- Fixed Variable is a *preference* (both vertices remain editable).
- Connections are *locked* to the project once established.

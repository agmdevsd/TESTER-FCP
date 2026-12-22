/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Catalog of tests executed OUTSIDE NetSuite by the external runner
 * (external/): Jest on the real planner bundle (EXTERNAL_NODE) and Playwright
 * in a real browser against the Sandbox planner (BROWSER).
 *
 * The server never executes these. They are listed so that discovery,
 * coverage and registerExternalResults know them; their results arrive
 * through registerExternalResults. external/unit/framework/catalog.test.js
 * checks that every id below has a Jest or Playwright test with that id and
 * vice versa.
 */
define([], function () {
    var SCH = 'client/js/scheduling.js', MOD = 'client/js/modals.js', CHG = 'client/js/changes.js', VIEWS = 'client/js/views.js';
    var DND = 'client/js/dragdrop.js', FLT = 'client/js/filters.js', UTL = 'client/js/utils.js';
    function ref(file, fn) { return { file: file, function: fn }; }
    function node(id, module, priority, type, name, refs, rules, extra) {
        var t = { id: id, module: module, priority: priority, type: type, name: name, executionContext: 'EXTERNAL_NODE', sourceRefs: refs, businessRules: rules || [] };
        Object.keys(extra || {}).forEach(function (k) { t[k] = extra[k]; });
        return t;
    }
    function browser(id, module, priority, name, refs) {
        return { id: id, module: module, priority: priority, type: ['E2E'], name: name, executionContext: 'BROWSER', requiresBrowser: true, sourceRefs: refs, tags: ['e2e'] };
    }

    var tests = [
        node('FCP-OPT-001', 'OPTIMIZER', 'CRITICAL', ['INTEGRATION', 'REGRESSION', 'SMOKE'], 'Scope = filtered and reschedulable tasks; summary counts and labels', [ref(SCH, 'getOptimizationScope'), ref(SCH, 'isOptimizationReschedulable')], ['BR-OPT-001', 'BR-OPT-002'], { tags: ['smoke'] }),
        node('FCP-OPT-002', 'OPTIMIZER', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Tasks outside the filter scope keep their positions', [ref(SCH, 'optimizeScheduleForDateRange'), ref(SCH, 'mergeFilteredOptimizationResults')], ['BR-OPT-003']),
        node('FCP-OPT-003', 'OPTIMIZER', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Tasks hidden by the filter keep consuming capacity', [ref(SCH, 'buildOptimalSchedule')], ['BR-OPT-004']),
        node('FCP-OPT-004', 'OPTIMIZER', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Filtered run keeps precedence with a locked successor', [ref(SCH, 'optimizeScheduleForDateRange'), ref(SCH, 'buildOptimalSchedule'), ref(SCH, 'computeLockedSuccessorEarliestStart')], ['BR-OPT-003', 'BR-DEP-001'],
            { diagnosticHints: { possibleCause: 'Reproduced only with an active filter, a task hidden by the filter that fills an earlier day, and a locked successor of the same work order: the in-scope predecessor is placed after the locked successor starts. Root cause not isolated; candidates are the capacity baseline of hidden tasks (buildOptimalSchedule) combined with the locked-successor bound (computeLockedSuccessorEarliestStart / findCalendarSlot lockEndBoundMs).' } }),
        node('FCP-OPT-005', 'OPTIMIZER', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'No task lost or duplicated by optimization', [ref(SCH, 'mergeFilteredOptimizationResults')], ['BR-OPT-003']),
        node('FCP-OPT-006', 'OPTIMIZER', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Empty scope alerts and changes nothing', [ref(SCH, 'optimizeSchedule')], ['BR-OPT-005']),
        node('FCP-OPT-007', 'OPTIMIZER', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Optimize modal shows the scope and disables Run when nothing can move', [ref(MOD, 'showOptimizationModal'), ref(MOD, 'validateOptimizationHorizon')], ['BR-OPT-005']),
        node('FCP-OPT-008', 'OPTIMIZER', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Without filters the scope is every reschedulable task', [ref(SCH, 'getOptimizationScope'), ref(SCH, 'optimizeSchedule')], ['BR-OPT-006']),
        node('FCP-OPT-009', 'OPTIMIZER', 'MEDIUM', ['INTEGRATION'], 'Optimizer is deterministic for the same board', [ref(SCH, 'optimizeScheduleForDateRange')]),
        node('FCP-OPT-010', 'OPTIMIZER', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Clearing filters restores the scope; combined filters intersect', [ref(SCH, 'getOptimizationScope'), ref(FLT, 'getFilteredTasks')], ['BR-OPT-002', 'BR-FLT-002']),
        node('FCP-OPT-011', 'OPTIMIZER', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Locked tasks never move; forced direction keeps started/completed tasks', [ref(SCH, 'calculateTaskTimings'), ref(SCH, 'isStartedOrCompletedTask')], ['BR-OPT-007']),
        node('FCP-OPT-012', 'OPTIMIZER', 'HIGH', ['INTEGRATION', 'BUSINESS_RULE'], 'Downtime blocks are not moved by an unfiltered optimization', [ref(SCH, 'buildOptimalSchedule'), ref(SCH, 'isOptimizationReschedulable')], ['BR-OPT-008'],
            { diagnosticHints: { possibleCause: 'isOptimizationReschedulable() excludes isDowntime (filtered runs), but buildOptimalSchedule() has no isDowntime guard, so an unfiltered run treats a downtime tile as a movable task. Business rule REQUIRES_VALIDATION.' } }),

        node('FCP-FLT-101', 'FILTERS', 'HIGH', ['INTEGRATION'], 'Each filter alone selects the matching tasks', [ref(FLT, 'getFilteredTasks')], ['BR-FLT-002']),
        node('FCP-FLT-102', 'FILTERS', 'HIGH', ['INTEGRATION'], 'Combined filters intersect; multi-select is a union', [ref(FLT, 'getFilteredTasks')], ['BR-FLT-002']),
        node('FCP-FLT-103', 'FILTERS', 'MEDIUM', ['INTEGRATION'], 'Empty values do not filter; reset restores all tasks', [ref(FLT, 'getFilteredTasks')], ['BR-FLT-002']),
        node('FCP-FLT-104', 'FILTERS', 'MEDIUM', ['INTEGRATION'], 'No-match filter gives an empty list; cascading options ignore their own filter', [ref(FLT, 'getFilteredTasks'), ref(FLT, 'getFilteredTasksExcluding')], ['BR-FLT-002']),
        node('FCP-FLT-105', 'FILTERS', 'HIGH', ['INTEGRATION'], 'Planner date range keeps only overlapping tasks', [ref(FLT, 'filterTasksByPlannerDateRange')], ['BR-FLT-003']),

        node('FCP-CHG-001', 'PENDING_CHANGES', 'HIGH', ['INTEGRATION', 'SMOKE'], 'recordChange creates a pending change and updates counters', [ref(CHG, 'recordChange'), ref(CHG, 'updateChangesIndicator')], ['BR-CHG-001'], { tags: ['smoke'] }),
        node('FCP-CHG-002', 'PENDING_CHANGES', 'HIGH', ['INTEGRATION'], 'Repeated changes on one task merge', [ref(CHG, 'recordChange')], ['BR-CHG-001']),
        node('FCP-CHG-003', 'PENDING_CHANGES', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Removing one change restores the original values only for that task', [ref(CHG, 'removePendingTaskChange'), ref(CHG, 'restoreTaskFields')], ['BR-CHG-002']),
        node('FCP-CHG-004', 'PENDING_CHANGES', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Removing a change with dependents asks for confirmation', [ref(CHG, 'requestRemovePendingTaskChange'), ref(CHG, 'getRevertScope')], ['BR-CHG-003']),
        node('FCP-CHG-005', 'PENDING_CHANGES', 'HIGH', ['INTEGRATION'], 'A repaint failure rolls the removal back completely', [ref(CHG, 'removePendingTaskChange')], ['BR-CHG-002']),
        node('FCP-CHG-006', 'PENDING_CHANGES', 'HIGH', ['INTEGRATION'], 'Optimizer changes are pending changes removable one by one', [ref(CHG, 'recordChange'), ref(SCH, 'optimizeScheduleForDateRange')], ['BR-CHG-001']),

        node('FCP-BKH-001', 'BOOKED_HOURS', 'HIGH', ['INTEGRATION'], 'Multi-day task hours split per working day inside the shift', [ref(VIEWS, 'getTaskHoursPerCalendarDay')], ['BR-BKH-001']),
        node('FCP-BKH-002', 'BOOKED_HOURS', 'HIGH', ['INTEGRATION'], 'Machine booked hours per assigned machine without duplicates', [ref(VIEWS, 'calculateAssignmentBookedHours')], ['BR-BKH-002']),
        node('FCP-BKH-003', 'BOOKED_HOURS', 'MEDIUM', ['INTEGRATION'], 'Booked hours grid renders rows, day cells and non-working days', [ref(VIEWS, 'renderBookedHoursSummaryView')], ['BR-BKH-002']),
        node('FCP-BKH-004', 'BOOKED_HOURS', 'MEDIUM', ['INTEGRATION', 'BUSINESS_RULE'], 'Utilization class follows the legend percentages', [ref(VIEWS, 'renderBookedHoursSummaryView')], ['BR-BKH-003'],
            { diagnosticHints: { possibleCause: 'Cells use fixed thresholds (> 4h medium, > 8h high) while the legend describes percentages of capacity and over-capacity is never assigned. Business rule REQUIRES_VALIDATION.' } }),

        node('FCP-DND-001', 'DRAG_AND_DROP', 'HIGH', ['INTEGRATION'], 'Drop pixel converts to the nearest hour, clamped 0..23', [ref(DND, 'handlePlanningDrop')], ['BR-DND-001']),
        node('FCP-DND-002', 'DRAG_AND_DROP', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Dropped hour is the NetSuite wall-clock hour in any browser time zone', [ref(DND, 'handlePlanningDrop')], ['BR-DND-002'],
            { diagnosticHints: { possibleCause: 'handlePlanningDrop builds targetDate and newStartDate with browser-local new Date(year, month, day[, hour]) while the grid and formatDateTimeForNetSuite use NETSUITE_TIMEZONE. Confirmed by changing only the browser time zone (control passes).' } }),
        node('FCP-DND-003', 'DRAG_AND_DROP', 'MEDIUM', ['INTEGRATION'], 'Profile-change tiles cannot be moved', [ref(DND, 'handlePlanningDrop')]),
        node('FCP-DND-004', 'DRAG_AND_DROP', 'MEDIUM', ['INTEGRATION'], 'Snap to previous without a preceding task alerts and records nothing', [ref(DND, 'handlePlanningDrop')]),

        node('FCP-DEPC-001', 'DEPENDENCIES', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Moving a predecessor later pushes successors (multi-level)', [ref(SCH, 'cascadeDependencyUpdates'), ref(SCH, 'getPushOnlyCascadePlacement')], ['BR-DEP-001', 'BR-DEP-007']),
        node('FCP-DEPC-002', 'DEPENDENCIES', 'HIGH', ['INTEGRATION'], 'Moving a predecessor earlier does not pull successors', [ref(SCH, 'cascadeDependencyUpdates')], ['BR-DEP-007']),
        node('FCP-DEPC-003', 'DEPENDENCIES', 'HIGH', ['INTEGRATION'], 'Circular predecessor chains terminate without duplicate moves', [ref(SCH, 'cascadeDependencyUpdates')], ['BR-DEP-005']),

        node('FCP-CALC-001', 'WORK_CALENDARS', 'HIGH', ['INTEGRATION'], 'Work center calendar work days and holidays; Mon-Fri fallback', [ref(UTL, 'isWorkDayForWorkCenter'), ref(UTL, 'isWorkDay')], ['BR-CAL-001']),
        node('FCP-CALC-002', 'WORK_CALENDARS', 'HIGH', ['INTEGRATION'], 'Valid machine calendar wins; otherwise row work center calendar', [ref(UTL, 'isWorkDayForMachine')], ['BR-CAL-007']),
        node('FCP-CALC-003', 'WORK_CALENDARS', 'HIGH', ['INTEGRATION'], 'Work day evaluated in the NetSuite time zone', [ref(UTL, 'isWorkDayForWorkCenter')], ['BR-CAL-008']),

        node('FCP-TOOL-001', 'TOOL_ASSIGNMENT', 'CRITICAL', ['INTEGRATION', 'REGRESSION'], 'Tools mounted on the selected machine are listed when the routing step names no tool', [ref(MOD, 'refreshModalToolAssignments'), ref(UTL, 'getCompatibleToolsForTask'), ref(UTL, 'getMachineProfileIds')], ['BR-TOOL-001'],
            { diagnosticHints: { possibleCause: 'refreshModalToolAssignments builds its candidates only from getCompatibleToolsForTask (configurations named by the routing step requirements, list-value matches and operation tool requirements) and then keeps those mounted on the selected machines (toolAllowedForSelectedMachines). The configurations mounted on the machine (allResources.machines[].profileIds / profileNames, from custrecord_sd_res_machine_profiles) are never added as candidates, so a mounted tool that the routing step does not name is never offered. Confirmed by reproduction on the real bundle; the intended behaviour comes from the UAT defect report (BR-TOOL-001, REQUIRES_VALIDATION).' } }),
        node('FCP-TOOL-002', 'TOOL_ASSIGNMENT', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'A routing tool requirement mounted on the selected machine is listed', [ref(MOD, 'refreshModalToolAssignments'), ref(UTL, 'toolAllowedForSelectedMachines')], ['BR-TOOL-002']),
        node('FCP-TOOL-003', 'TOOL_ASSIGNMENT', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Mounted tools are listed and an unmounted routing tool is not offered', [ref(MOD, 'refreshModalToolAssignments'), ref(UTL, 'toolAllowedForSelectedMachines')], ['BR-TOOL-001', 'BR-TOOL-002'],
            { diagnosticHints: { possibleCause: 'refreshModalToolAssignments builds its candidates only from getCompatibleToolsForTask (configurations named by the routing step requirements, list-value matches and operation tool requirements) and then keeps those mounted on the selected machines (toolAllowedForSelectedMachines). The configurations mounted on the machine (allResources.machines[].profileIds / profileNames, from custrecord_sd_res_machine_profiles) are never added as candidates, so a mounted tool that the routing step does not name is never offered. Confirmed by reproduction on the real bundle; the intended behaviour comes from the UAT defect report (BR-TOOL-001, REQUIRES_VALIDATION).' } }),
        node('FCP-TOOL-004', 'TOOL_ASSIGNMENT', 'HIGH', ['INTEGRATION', 'REGRESSION'], 'Several selected machines list the union of their mounted tools without duplicates', [ref(MOD, 'refreshModalToolAssignments'), ref(UTL, 'getMachineProfileIds')], ['BR-TOOL-001'],
            { diagnosticHints: { possibleCause: 'refreshModalToolAssignments builds its candidates only from getCompatibleToolsForTask (configurations named by the routing step requirements, list-value matches and operation tool requirements) and then keeps those mounted on the selected machines (toolAllowedForSelectedMachines). The configurations mounted on the machine (allResources.machines[].profileIds / profileNames, from custrecord_sd_res_machine_profiles) are never added as candidates, so a mounted tool that the routing step does not name is never offered. Confirmed by reproduction on the real bundle; the intended behaviour comes from the UAT defect report (BR-TOOL-001, REQUIRES_VALIDATION).' } }),
        node('FCP-TOOL-005', 'TOOL_ASSIGNMENT', 'MEDIUM', ['INTEGRATION'], 'An assigned tool stays selected while it is mounted on the selected machine', [ref(MOD, 'refreshModalToolAssignments')], ['BR-TOOL-002']),
        node('FCP-TOOL-006', 'TOOL_ASSIGNMENT', 'MEDIUM', ['INTEGRATION'], 'Without a selected machine and no routing tools the no-compatible-tools placeholder is shown', [ref(MOD, 'refreshModalToolAssignments')], ['BR-TOOL-002']),

        node('FCP-PERF-101', 'PERFORMANCE', 'MEDIUM', ['PERFORMANCE'], 'Optimizer runtime per board size with no loss or duplication', [ref(SCH, 'optimizeScheduleForDateRange')]),
        node('FCP-PERF-102', 'PERFORMANCE', 'MEDIUM', ['PERFORMANCE'], 'Filtering and booked hours runtime per board size', [ref(FLT, 'getFilteredTasks'), ref(VIEWS, 'calculateAssignmentBookedHours')]),

        browser('FCP-UI-001', 'USER_INTERFACE', 'HIGH', 'Planner page loads, shows the grid and the time zone indicator without script errors', [ref('sd_dfcp_sl_planner.js', 'getPlanningInterfaceHTML')]),
        browser('FCP-UI-002', 'USER_INTERFACE', 'HIGH', 'Every view toggle renders its view (capacity, rough-cut, calendar, work order, work center tasks)', [ref(VIEWS, 'switchView')]),
        browser('FCP-UI-003', 'USER_INTERFACE', 'MEDIUM', 'Capacity grid rows and day cells render with status classes', [ref(VIEWS, 'renderCapacitySummaryView'), ref('client/js/rough_cut.js', 'renderRoughCutCapacityView')]),
        browser('FCP-UI-004', 'USER_INTERFACE', 'HIGH', 'Optimize modal opens with the scope summary and closes with Cancel', [ref(MOD, 'showOptimizationModal')]),
        browser('FCP-UI-005', 'USER_INTERFACE', 'HIGH', 'Dragging a task tile creates a pending change; removing it restores the tile (no commit)', [ref(DND, 'handlePlanningDrop'), ref(CHG, 'removePendingTaskChange')])
    ];

    return { tests: tests };
});

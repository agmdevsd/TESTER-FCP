/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Named scenarios for validateScenario (a fixed set of test ids run together)
 * and prepareTestData (the only data the framework is able to create).
 * Scenario ids are matched against this static map: a request can never name
 * a module, record type or query.
 */
define([], function () {
    var SCENARIOS = {
        CALENDAR_EDGE_CASES: {
            description: 'Work calendar rules on fixtures: weekends, holidays, night shifts crossing midnight, leap day, time zones, invalid calendars.',
            testIds: ['FCP-CAL-001', 'FCP-CAL-002', 'FCP-CAL-003', 'FCP-CAL-004', 'FCP-CAL-005', 'FCP-CAL-006', 'FCP-CAL-007', 'FCP-CAL-008',
                'FCP-CAL-009', 'FCP-CAL-010', 'FCP-CAL-011', 'FCP-CALC-001', 'FCP-CALC-002', 'FCP-CALC-003']
        },
        LAG_AND_DEPENDENCIES: {
            description: 'Predecessor pairing, shift-aware idle time and the live predecessor graph.',
            testIds: ['FCP-DEP-001', 'FCP-DEP-002', 'FCP-DEP-003', 'FCP-DEP-004', 'FCP-DEP-005', 'FCP-DEP-010', 'FCP-PLN-003',
                'FCP-DEPC-001', 'FCP-DEPC-002', 'FCP-DEPC-003']
        },
        OPTIMIZER_RESPECTS_FILTERS: {
            description: 'Requirement 4.12: the optimizer only moves tasks in the active filter scope; hidden tasks keep their place and capacity.',
            testIds: ['FCP-OPT-001', 'FCP-OPT-002', 'FCP-OPT-003', 'FCP-OPT-004', 'FCP-OPT-005', 'FCP-OPT-006', 'FCP-OPT-007',
                'FCP-OPT-008', 'FCP-OPT-010', 'FCP-UI-004']
        },
        PLANNING_SYNC_HEALTH: {
            description: 'Read-only health of the work order -> planning record synchronisation.',
            testIds: ['FCP-DI-001', 'FCP-DI-004', 'FCP-DI-005', 'FCP-DI-006', 'FCP-DI-007', 'FCP-WO-002', 'FCP-WOC-001', 'FCP-WOC-002']
        },
        COMMIT_SAFETY: {
            description: 'Commit job input validation and write-back status rule.',
            testIds: ['FCP-COM-001', 'FCP-COM-002', 'FCP-COM-003']
        },
        PLANNER_CONTRACT: {
            description: 'Planner Suitelet responses the browser depends on.',
            testIds: ['FCP-INT-001', 'FCP-INT-002', 'FCP-INT-003', 'FCP-INT-004']
        }
    };

    /**
     * Data the framework can create in SANDBOX_WRITE mode (prepareTestData).
     * Each entry creates records only through dfcpt_data_manager, so every
     * record is named with the FCPTEST marker, tracked and reported.
     */
    var DATA_SETS = {
        DOWNTIME_PROBE: {
            description: 'One downtime planning record one year ahead on settings.testWorkCenterId (no work order, no operation task).',
            requires: ['testWorkCenterId']
        }
    };

    return { SCENARIOS: SCENARIOS, DATA_SETS: DATA_SETS };
});

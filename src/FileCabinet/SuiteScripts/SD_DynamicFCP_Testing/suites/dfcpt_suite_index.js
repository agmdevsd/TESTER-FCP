/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Static list of server-side suites. Adding a suite means adding it here: the
 * registry never loads a module by name from a request.
 */
define(['./dfcpt_suite_calendars', './dfcpt_suite_dependencies', './dfcpt_suite_configuration', './dfcpt_suite_commit_atp',
    './dfcpt_suite_data_integrity', './dfcpt_suite_planning_records', './dfcpt_suite_work_orders', './dfcpt_suite_integration',
    './dfcpt_suite_performance', './dfcpt_suite_tool_assignment', './dfcpt_suite_real_transactions'], function (calendars, dependencies, configuration, commitAtp, dataIntegrity, planningRecords,
    workOrders, integration, performance, toolAssignment, realTransactions) {
    return { suites: [calendars, dependencies, configuration, commitAtp, dataIntegrity, planningRecords, workOrders, integration, performance, toolAssignment, realTransactions] };
});

/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * The single place where the framework imports Dynamic FCP production modules.
 * Paths are absolute literals matching the FCP File Cabinet layout
 * (DynamicFCPv2/src/FileCabinet/SuiteScripts/SD_DynamicFCP). Nothing is loaded
 * from a request parameter.
 *
 * Only modules that run on the server are listed: the SuiteScript libraries
 * plus calendar_resolver.js / work_calendar.js, which FCP itself loads on the
 * server through lib/work_calendar_reader.js. Browser-only planner files
 * (scheduling.js, views.js, dragdrop.js ...) depend on window/document and are
 * tested by the external runner instead.
 *
 * Prerequisite: Dynamic FCP must be deployed in the same account first.
 */
define([
    '/SuiteScripts/SD_DynamicFCP/lib/shift_idle_minutes',
    '/SuiteScripts/SD_DynamicFCP/lib/gap_lag_sync',
    '/SuiteScripts/SD_DynamicFCP/lib/work_calendar_reader',
    '/SuiteScripts/SD_DynamicFCP/client/js/calendar_resolver',
    '/SuiteScripts/SD_DynamicFCP/lib/filter_catalog',
    '/SuiteScripts/SD_DynamicFCP/lib/display_catalog',
    '/SuiteScripts/SD_DynamicFCP/lib/format_catalog',
    '/SuiteScripts/SD_DynamicFCP/lib/planner_commit_jobs',
    '/SuiteScripts/SD_DynamicFCP/lib/planner_commit_processor',
    '/SuiteScripts/SD_DynamicFCP/lib/planner_lag_context',
    '/SuiteScripts/SD_DynamicFCP/lib/atp_dateutil',
    '/SuiteScripts/SD_DynamicFCP/lib/atp_scheduler'
], function (shiftIdleMinutes, gapLagSync, workCalendarReader, calendarResolver, filterCatalog, displayCatalog,
    formatCatalog, plannerCommitJobs, plannerCommitProcessor, plannerLagContext, atpDateutil, atpScheduler) {
    return {
        shiftIdleMinutes: shiftIdleMinutes,
        gapLagSync: gapLagSync,
        workCalendarReader: workCalendarReader,
        calendarResolver: calendarResolver,
        filterCatalog: filterCatalog,
        displayCatalog: displayCatalog,
        formatCatalog: formatCatalog,
        plannerCommitJobs: plannerCommitJobs,
        plannerCommitProcessor: plannerCommitProcessor,
        plannerLagContext: plannerLagContext,
        atpDateutil: atpDateutil,
        atpScheduler: atpScheduler
    };
});

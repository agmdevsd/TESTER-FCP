# Dynamic FCP – Architecture (as found in the repository)

Source analysed: `DynamicFCPv2` (branch `TESTER-FCP`), folder `src/FileCabinet/SuiteScripts/SD_DynamicFCP` and `src/Objects`.
Size: 48 JavaScript files with named functions, about 33,500 lines, 1,045 named functions (see FCP_FUNCTION_MAPPING.md).
Script records, deployments and module dependencies are generated from the code in FCP_DEPENDENCY_MAP.md.

## 1. Runtime pieces

| Layer | Files | Role |
|---|---|---|
| Planner Suitelet | `sd_dfcp_sl_planner.js` | Serves the planner page (HTML + CSS + concatenated client bundle) and a JSON API selected by the `action` parameter: `get_planning_data`, `get_work_centers`, `commit_changes`, `commit_status`, `delete_downtime`, `reorder_priority`, filter/display/format definition actions, constraint actions and others (full list in FCP_DEPENDENCY_MAP.md). |
| Planner client bundle | `client/js/*.js` (19 files, browser globals, fixed order) | Calendar resolution, filters, views (capacity, rough cut, calendar, work order, work center tasks, hourly/multi-day), drag and drop, pending changes, optimizer (`scheduling.js`), modals, metrics. |
| Work order sync | `sd_dfcp_ue_wo_planning.js` (WORKORDER create/edit and WORKORDERCOMPLETION create) → `sd_dfcp_ss_plan_delayed.js` | Creates, updates and removes planning records (`customrecord_sd_dfcp_plan_record`) from manufacturing operation tasks, and maps operation status to planning status. |
| Planning record UEs | `sd_dfcp_ue_default_priority.js` (create), `sd_dfcp_ue_update_plan_rec.js` (edit) | Default priority (max + 1 per work center); propagate edits to operation task / work order, derive shift labels. |
| Commit pipeline | `lib/planner_commit_jobs.js`, `lib/planner_commit_processor.js`, `sd_dfcp_mr_lag_sync.js`, `lib/gap_lag_sync.js`, `lib/planner_lag_context.js`, `lib/shift_idle_minutes.js` | Saves planner changes: 10 or fewer synchronously, more through a commit job record and Map/Reduce; writes work order dates for Released/Planned/In Process WOs; synchronises predecessor lags. |
| Calendars | `lib/work_calendar_reader.js` (server), `client/js/calendar_resolver.js`, `client/js/work_calendar.js`, `client/js/utils.js` | Work calendar reading/projection (defaults 8 h, 09:00, Mon–Fri), working intervals, holiday and night-shift handling, resource (machine) calendar priority, time zone. |
| Catalogs | `lib/filter_catalog.js`, `lib/display_catalog.js`, `lib/format_catalog.js`, `lib/ext_registry.js` | Default filter/display definitions, tile style validation, extension hooks. |
| ATP | `sd_dfcp_sl_atp.js`, `sd_dfcp_cs_atp.js`, `lib/atp_*.js` | Available-to-promise checks and capacity reservations on sales orders / estimates. |
| Constraints | `sd_dfcp_ue_rtg_constraints.js`, `sd_dfcp_ue_manmac_constraints.js`, `sd_dfcp_ue_mactoo_constraints.js` | Constraint subtabs on routing / machine forms. |
| Deprecated | `sd_dfcp_sch_wo_creagaps.js` | Gap MOT creation, header says replaced by `gap_lag_sync`; deployment `isdeployed = F`. |

## 2. Key data

`customrecord_sd_dfcp_plan_record` fields used by the framework: `custrecord_sd_dfcp_plan_wo`, `_task`, `_wc`, `_start`, `_end`, `_setup`, `_run`, `_expt_hours`, `_status`, `_sequence`, `_priority`, `_pred`, `_gap`, `_locked`, `_mach`.
A downtime block is a planning record whose name starts with `Downtime` and has no work order.

## 3. Execution contexts

- **NetSuite server**: Suitelets, user events, scheduled and Map/Reduce scripts, and the `lib/` modules (AMD).
- **Browser**: the planner bundle. It needs `document`/`window`; it is never executed inside SuiteScript. `calendar_resolver.js` is also loadable as an AMD module and is used on the server.
- **Shared**: pure functions (calendar resolver, gap/lag helpers, catalogs, ATP date/scheduler) that run unchanged in NetSuite and in Node.

## 4. Testing framework architecture (this repository)

```
src/FileCabinet/SuiteScripts/SD_DynamicFCP_Testing/
  sd_dfcpt_rl_controller.js        RESTlet: GET/POST actions, allow-list, envelope
  core/   constants, config, security, registry, runner, assertions, context, data_manager,
          governance, metrics, logger, history, baseline, reporter, diagnostics,
          engine (plan/slice/queue/finalise), fcp_modules (real FCP libs), fcp_adapter (live reads)
  suites/ calendars, dependencies, configuration, commit_atp, data_integrity, planning_records,
          work_orders, integration, performance, external_catalog (Node/Playwright tests)
  fixtures/ fixtures, scenarios, feature_inventory (generated), business_rules (generated)
  async/  sd_dfcpt_ss_runner.js (Scheduled), sd_dfcpt_mr_runner.js (Map/Reduce)
src/Objects/  RESTlet, Scheduled, Map/Reduce script records; 3 framework custom records
external/     Node runner: Jest (unit + integration on the real planner bundle), Playwright E2E,
              run-tests.js CLI, report writer, catalog/doc generators
postman/      collection + Sandbox and Production read-only environments
.github/workflows/fcp-tests.yml
```

Where each test runs:

| Context | Where | What it can test |
|---|---|---|
| SHARED | NetSuite (RESTlet/SS/MR) and Node (SIMULATION) | Pure FCP library functions with fixtures |
| SERVER | NetSuite only | Live read-only data checks, planner API contracts, Sandbox write probes |
| EXTERNAL_NODE | Jest | Planner client bundle (optimizer, filters, pending changes, booked hours, drag-and-drop math, dependencies) loaded unmodified in a Node `vm` |
| BROWSER | Playwright | Real planner page in a Sandbox |

External results are sent to the RESTlet with `registerExternalResults`, so one execution can hold server and external results.

The framework does not modify any FCP file. It loads FCP code from the FCP folder (`/SuiteScripts/SD_DynamicFCP/...` in NetSuite, `FCP_SOURCE_DIR` locally).

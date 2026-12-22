# Known Limitations

## Not yet verified in NetSuite

- **SDF validation and deployment.**
  - `suitecloud project:validate` and `project:deploy` have not been run. The configured auth id (`ip_suitex_sb`) has expired credentials (`invalid_grant`).
  - The XML objects were checked locally only: tag balance, script file paths, ids, and file name equal to scriptid (`external/scripts/static-check.js`).
  - The first Sandbox deploy may report attribute issues that only the server validator detects.
- **Live tests.** 26 tests run only inside NetSuite (live READ_ONLY data and SANDBOX_WRITE). They have never been executed. Locally they are SKIPPED (SIMULATION mode) and are never counted as passed.
- **SuiteScript runtime.** The framework was executed locally with an in-memory imitation of N/record, N/search, N/runtime, N/task, N/format, N/log and N/https (`external/lib/fake-netsuite.js`). The imitation covers only the API surface the framework uses. Behaviour to confirm in Sandbox:
  - search filter expressions and joins (`search.createFilter` is not imitated, so FCP-DI-001 gives ERROR on the imitation);
  - `submitFields` with Date values;
  - N/task deployment selection;
  - Map/Reduce stage limits.
- **Browser tests.** FCP-UI-001 to 005 (Playwright) are written against the real selectors of the planner. They have never run, because there is no Sandbox URL or session. They skip without configuration.
- **Postman.** The collection ran with Newman against a local server that routes to the real controller on the imitation. It has not been run against NetSuite. Realm and signature need a check with real tokens.
- **GitHub Actions.** The YAML parses, but the workflow has not run on GitHub. It assumes:
  - a `FCP_REPO_READ_TOKEN` secret with read access to DynamicFCPv2;
  - a protected environment `netsuite-sandbox` with the NS_* secrets.

  Pull requests from forks cannot check out the FCP sources, so their `local` job fails at checkout.

## By design

- **FCP-WOC-010 (manual work order completion procedure) stays NOT_IMPLEMENTED** as a manual check. The automated equivalents are FCP-RTX-010/011/012 in REAL_TRANSACTION mode, which restore by deleting the completion when NetSuite allows it and otherwise report a leftover; there is no rollback.
- **REAL_TRANSACTION.** Changes real records (in Production too, when its switch is on). Restore is best effort and verified: a work order completion is undone by deleting it, which NetSuite may refuse (later transactions, closed period); such records are reported as leftovers, never hidden. Moving or deleting a planning record through `commit_changes` also runs FCP's gap/lag sync for the work order. The planning sync after a completion is asynchronous in FCP; if its scheduled script does not run within `completionWaitSeconds`, FCP-RTX-010/011 fail with the wait in the evidence. Completions with lot/serial items are not built by the framework (only an optional bin line).
- **SANDBOX_WRITE scope.** The only data set is DOWNTIME_PROBE, one planning record with no work order. No test creates work orders, completions or operation tasks.
- **Data integrity checks** read at most `custscript_sd_dfcpt_max_scan` rows per query. Larger accounts are sampled, and the result says so.
- **Metrics.** Searches, loads and writes are counted only through the framework's own wrappers. Calls made inside FCP functions count toward duration and governance, not toward these counters.
- **Coverage.** Feature coverage (which inventory features have tests) is not line coverage. No percentage of code coverage is claimed.

## Operational

- **Partial Jest runs** (for example `-t FCP-OPT`) replace `external/reports/jest-results.json`. A report built afterwards misses the other tests. Run the full suites before `npm run test:report`.
- **Map/Reduce** runs one reduce key per group of dependent modules. Modules with long cross-dependencies end up in one key and run sequentially.
- **Crashed executions.** An execution whose worker crashed stays RUNNING. It stops blocking new runs after `staleExecutionHours`, but its status is not changed automatically.
- **Optimizer cost.** The optimizer cost grows faster than linearly with the number of operations (COVERAGE_REPORT.md). The NetSuite performance tests are capped at `settings.performance.maxSizeInNetSuite` (1000).
- **Two scheduled script deployments and two Map/Reduce deployments.** More than two concurrent async runs per engine wait in the NetSuite queue.

## Open questions in the FCP code (REQUIRES_VALIDATION / DOCUMENTATION_CONFLICT)

| Rule | Question |
|---|---|
| BR-COM-003 | WO write-back statuses: the code uses Released / Planned / In Process; the FCP documentation mentions Pending Build. Tests follow the code. |
| BR-WOC-001 | WOC deployment id: the code uses `customdeploy_sd_dfcp_ue_woc_planning`; the FCP CHANGELOG uses `customdeploy_sd_ue_manufac_op`. |
| BR-BKH-003 | Utilization classes use fixed hour thresholds, while the legend shows percentages (finding FCP-BKH-004). |
| BR-DND-002 | The drop hour depends on the browser time zone (finding FCP-DND-002). |
| BR-OPT-008 | Should an unfiltered optimization move downtime blocks? (finding FCP-OPT-012) |
| BR-TOOL-001 | Tool Assignment should list every configuration mounted on the selected machines (UAT defect). Should routing tool requirements still restrict that list? The configuration's "Machine Types" field is not read by the FCP code, so its id is unknown and machine type compatibility is not tested. |
| BR-PLN-010 | `sd_dfcp_ue_update_plan_rec.updatePlanningShifts` hardcodes shifts 06–17 and 18–05 instead of reading the calendar. |

The tests assert the documented or intended behaviour. They were not changed to match the current code.

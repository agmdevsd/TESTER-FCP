# Test Data Guide

Most of the framework never writes functional data:

| Mode | Data used | Functional writes |
|---|---|---|
| READ_ONLY (default) | Live records, read with N/search | None |
| SIMULATION | Fixtures (`fixtures/dfcpt_fixtures.js`, `fixtures/dfcpt_scenarios.js`) passed to the real FCP functions | None |
| SANDBOX_WRITE | Records created for the run by `core/dfcpt_data_manager.js` | Marked test records only |
| E2E | Planner in a browser (Playwright) | None. The UI tests revert their change and never press Commit. |

Framework records (`customrecord_sd_dfcpt_exec`, `_result`, `_baseline`) are technical results. They are written only when `custscript_sd_dfcpt_persist` is enabled.

## Live samples (READ_ONLY)

The live suites read at most `custscript_sd_dfcpt_max_scan` rows per query.

- **Work orders** are taken from `settings.testWorkOrderIds` when set. Otherwise they are the newest work orders that have planning records, within `settings.lookbackDays`.
- **No data** gives NOT_APPLICABLE ("no data to check"), never PASSED.
- **Inconsistencies** in live data are reported with evidence (record type and id). They are never corrected.

For a stable regression baseline, set `testWorkOrderIds` to a handful of Sandbox work orders that cover:

- a work order with a routing and several operations;
- a partially completed work order;
- a work order with no routing (where the account allows it);
- a closed or cancelled work order.

## Synthetic data (outside NetSuite)

`external/lib/synthetic.js` builds deterministic planner data sets (seeded PRNG) of 10–10,000 operations for the performance tests. The sizes come from `PERF_SIZES`, the limits from `external/perf-limits.json`. Inside NetSuite, `settings.performance.maxSizeInNetSuite` (default 1000) caps the synthetic sizes.

## SANDBOX_WRITE

All of these are required. A request parameter alone never enables a write.

1. The account is a Sandbox (`runtime.envType === SANDBOX`).
2. The deployment parameter `custscript_sd_dfcpt_allow_write` is checked.
3. The caller's role is in `custscript_sd_dfcpt_write_roles`.
4. The request has `mode: "SANDBOX_WRITE"`, `confirmWrite: true` and a `writeReason` of at least 10 characters.

### Marker

Every record the framework creates is named with `FCPTEST-<executionId>`. Planning records are named `Downtime - FCPTEST-<executionId> <label>`. Every creation is written to the audit log (N/log AUDIT) and listed in the result's `createdRecords`.

### DOWNTIME_PROBE data set

`POST prepareTestData` with `scenarioId: "DOWNTIME_PROBE"` creates one planning record (`customrecord_sd_dfcp_plan_record`) with these values:

| Field | Value |
|---|---|
| `name` | `Downtime - FCPTEST-<executionId> DOWNTIME_PROBE` |
| `custrecord_sd_dfcp_plan_wc` | `settings.testWorkCenterId` (required, otherwise TEST_DATA_NOT_CONFIGURED) |
| `custrecord_sd_dfcp_plan_start` | One year from now, 02:00 UTC |
| `custrecord_sd_dfcp_plan_end` | Start + 1 h |
| `custrecord_sd_dfcp_plan_expt_hours` | 1 |
| Work order | Empty. A planning record with no work order is downtime in FCP (BR-PLN-005). |

Use a work center that only exists for testing, or that no planner user works on. The record is downtime, so it reduces the capacity shown in the planner for that hour.

### Cleanup

`POST cleanupTestData` (same authorization) deletes only planning records whose name starts with `Downtime - FCPTEST-<executionId>` (or `Downtime - FCPTEST-` with no execution id) **and** that have no work order. It deletes at most 200 per call.

- Each record is reported DELETED or DELETE_FAILED.
- There is no rollback. Records that cannot be deleted are listed for a person to remove.
- Inside a test run, the data manager deletes in reverse creation order and reports DELETED, DELETE_FAILED or NOT_DELETABLE per record. Leftovers appear in the result's `cleanup.leftovers`.

## REAL_TRANSACTION (real records)

Choose the records together with the planning owner and put them in `settings.realTransaction` before running (see REAL_TRANSACTIONS.md). Recommended:

- a released work order with a routing, at least 2 operations, quantity ≥ 2 and no completions yet (FCP-RTX-010 completes 1, FCP-RTX-011 the rest of one operation);
- one of its planning records, not locked, for FCP-RTX-001/002;
- a sequence number that is NOT on its routing for FCP-RTX-012;
- a work center and a future time slot where a 1-hour downtime does not disturb planning (FCP-RTX-020);
- a bin (`binId`) only if completing the last operation needs inventory detail.

## FCP-WOC-010: manual work order completion procedure

FCP-WOC-010 is registered but not automated, so the runner reports it as NOT_IMPLEMENTED. A work order completion consumes inventory, can need account-specific inventory detail and bins, and cannot always be undone. Run it by hand in Sandbox only.

**Preparation**

1. Create a test assembly item, named with FCPTEST, that has a routing of at least 2 steps.
2. Put the components in stock in a location that does not use bins, or in a bin associated with each item.
3. Create and release a work order named with FCPTEST, for quantity 10. Note its id.
4. Check that its planning records exist, one per operation, with status Not Started.

**Cases**

| # | Action | Expected (from the code) |
|---|---|---|
| 1 | Complete 4 of 10 on step 1 | Completion saved. `sd_dfcp_ss_plan_delayed` is queued (BR-WOC-001). The planning record of step 1 stays In Progress, with no duplicate records (BR-PLN-001). |
| 2 | Complete the remaining 6 on step 1 | The step 1 planning record becomes Completed. |
| 3 | Completion for an operation sequence that is not on the routing | NetSuite rejects it with STEP_NOT_ON_ROUTING. No planning record changes. |
| 4 | Completion into a bin not associated with the item | BIN_NOT_ASSOCIATED_WITH_ITEM. No planning record changes. |
| 5 | Inventory detail quantity different from the completed quantity | NetSuite rejects the save. No planning record changes. |
| 6 | Save the same completion again (edit and save, no changes) | No duplicate planning records. |

After each case, run `runTest` with `FCP-WOC-001` and `FCP-WOC-002`, and `runDataIntegrity`, in READ_ONLY mode with `testWorkOrderIds` set to the work order. Record the result by registering it with `registerExternalResults` or in the team's test log.

**Clean-up.** Completions cannot always be deleted once inventory has moved. Close the work order and mark the item inactive. List anything left behind.

BR-WOC-001 has a documentation conflict about the deployment id (code: `customdeploy_sd_dfcp_ue_woc_planning`; the FCP CHANGELOG: `customdeploy_sd_ue_manufac_op`). Confirm in Sandbox which deployment is active before running the procedure.

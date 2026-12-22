# Governance and Asynchronous Execution

## Documented limits

These were checked against Oracle NetSuite Help in December 2026. They are encoded in `core/dfcpt_governance.js` (`DOCUMENTED_LIMITS`) for reporting only. The live value always comes from `runtime.getCurrentScript().getRemainingUsage()`.

| Script type | Usage units per execution | Time limit |
|---|---|---|
| RESTlet | 5,000 | 300 s (SSS_TIME_LIMIT_EXCEEDED) |
| Scheduled script | 10,000 | – (the framework uses 45 min slices) |
| Map/Reduce getInputData | 10,000 | – |
| Map/Reduce map (per call) | 1,000 | 5 min |
| Map/Reduce reduce (per call) | 5,000 | 15 min |
| Map/Reduce summarize | 10,000 | – |
| Suitelet, User Event, Client | 1,000 | – |

Sources (Oracle NetSuite Help):

- Script type usage unit limits: https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N3351480.html
- RESTlet governance and time limit: https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_161591009480.html
- Map/Reduce governance: https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_4480364878.html
- Map/Reduce stage limits: https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_4640094112.html

## How the framework uses them

- **Usage per test.** Each test records `governanceUsed` (remaining before minus remaining after) and `governanceRemaining`. `assertGovernanceWithinLimit` compares a test's usage with `settings.performance.governanceLimitPerTest` (default 500).
- **Reserve.** The runner stops before a test when the remaining units would fall below `custscript_sd_dfcpt_reserve` (default 500, range 100–4000). It never starts a test it cannot finish within the reserve.
- **Synchronous budget.** A RESTlet run is synchronous only when it fits `custscript_sd_dfcpt_sync_max` tests (default 40) and `custscript_sd_dfcpt_sync_ms` (default 120 s; the maximum allowed is 280 s, below the 300 s RESTlet limit). When either budget runs out, the remaining tests are queued and the response explains why in `continuation`. The RESTlet never stays open for a long run.
- **Asynchronous engines.**

| Engine | Script | Work unit | Resume |
|---|---|---|---|
| SCHEDULED (default) | `customscript_sd_dfcpt_ss_runner` | Tests run in order within a 45 min slice and the governance reserve | Before the limits, it saves a checkpoint (completed test ids) and re-queues itself. At most `maxContinuations` (default 50) times. |
| MAP_REDUCE | `customscript_sd_dfcpt_mr_runner` | One reduce key per group of modules linked by test dependencies, with a 14 min slice inside the 15 min reduce limit | `summarize` counts the stored results. If tests remain, it re-queues the execution (at most `maxContinuations`), and the next run skips completed tests. |

- **Queueing.** `N/task` with the script id and the execution id parameter only, no deployment id. NetSuite picks a free deployment; each engine has two. If submission fails, the execution is marked FAILED with QUEUE_FAILED.
- **No duplicates.** A worker skips test ids that already have a stored result for the execution. A test is never run twice in one execution, even after a restart.
- **Cancellation.** Cooperative. `cancelExecution` sets CANCEL_REQUESTED, and the worker checks it before every test. Results already saved are kept, and the final status is CANCELLED.
- **Partial failures.** Each result is saved as soon as the test finishes. A crash in one test is its own ERROR and does not stop the run.
- **Timeouts.** An execution ends as TIMEOUT when its time or governance budget runs out and no continuation can be queued (for example, after `maxContinuations`). Tests that did not run are left out of the results; they are never PASSED.
- **REAL_TRANSACTION.** Always queued on the Scheduled Script, never synchronous in the RESTlet: a completion is followed by a wait for the delayed planning sync (`customscript_sd_dfcp_ss_plan_delayed`). SuiteScript has no sleep, so the wait checks the clock between polls (`settings.realTransaction.pollSeconds`, up to `completionWaitSeconds`) and stops early if the governance reserve is reached or the run is cancelled. Each poll's searches count against governance. Restores run even when the test fails.
- **Stale executions.** One RUNNING for longer than `staleExecutionHours` (default 6) no longer counts for concurrency, so a crashed worker cannot block new runs. Its status is not changed.

## Execution states

QUEUED → RUNNING → COMPLETED | COMPLETED_WITH_FAILURES | FAILED | CANCELLED | TIMEOUT.

- WAITING_EXTERNAL_RUNNER is used while selected external tests have no results yet.
- CANCEL_REQUESTED lies between RUNNING and CANCELLED.

## Measuring

`getPerformanceMetrics` reports per execution and per module:

- duration and governance totals;
- mean and median;
- p95, only with 20 or more samples;
- the slowest tests.

Inside a test, `context.metrics` counts the instrumented searches, record loads and writes of the framework's own wrappers. Calls inside FCP functions are not counted. They are measured as part of the test duration.

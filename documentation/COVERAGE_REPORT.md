# Coverage Report

Run on 2026-12-21: Node 22.18.0, Dynamic FCP commit 00fdbd6 (branch TESTER-FCP), local machine, **no NetSuite account**. Coverage of features is in `docs/FCP_TEST_COVERAGE_MATRIX.md`. It is feature coverage, not line coverage.

## What exists

| Item | Count |
|---|---|
| FCP JavaScript files with functions | 48 (1,045 named functions; 84 referenced by tests, 71 called by test code) |
| Features in the inventory | 81: COVERED 36, COVERED_PENDING_NETSUITE 20, NOT_COVERED 24, NOT_APPLICABLE 1 |
| Business rules | 55. Without a test: BR-COM-004, BR-PLN-010, BR-PLN-011, BR-PLN-012 |
| Registered tests | 97: 53 run inside NetSuite (27 SHARED, also runnable locally; 26 SERVER), 44 external (39 Jest, 5 Playwright) |
| Framework self-tests (Jest) | 73 (core 26, controller 36, catalog 4, client 7) |

### Feature coverage by module

| Module | Features | Covered | Pending NetSuite | Not covered | N/A |
|---|---|---|---|---|---|
| ATP | 3 | 0 | 0 | 3 | 0 |
| BOOKED_HOURS | 3 | 3 | 0 | 0 | 0 |
| CAPACITY | 5 | 1 | 2 | 2 | 0 |
| COMMIT | 7 | 4 | 2 | 1 | 0 |
| CONFIGURATION | 3 | 1 | 0 | 2 | 0 |
| CONSTRAINTS | 2 | 0 | 0 | 2 | 0 |
| DEPENDENCIES | 6 | 5 | 0 | 1 | 0 |
| DEPRECATED | 1 | 0 | 0 | 0 | 1 |
| DRAG_AND_DROP | 1 | 1 | 0 | 0 | 0 |
| FILTERS | 6 | 4 | 1 | 1 | 0 |
| INTEGRATION | 2 | 0 | 2 | 0 | 0 |
| OPTIMIZER | 7 | 7 | 0 | 0 | 0 |
| PENDING_CHANGES | 5 | 3 | 0 | 2 | 0 |
| PLANNING_RECORDS | 10 | 0 | 6 | 4 | 0 |
| USER_INTERFACE | 7 | 0 | 2 | 5 | 0 |
| WORK_CALENDARS | 9 | 7 | 1 | 1 | 0 |
| WORK_ORDERS | 4 | 0 | 4 | 0 | 0 |
| **Total** | 81 | 36 | 20 | 24 | 1 |

## What ran (locally)

`npx jest --ci`: 13 suites, **147 tests, 142 passed, 5 failed**.

- The 73 framework self-tests all pass.
- The 5 failures are FCP findings, listed below.

Report (`external/reports/fcp-report.json`, built by `node run-tests.js report`):

| Source | Total | Passed | Failed | Skipped | Not implemented | Pass rate |
|---|---|---|---|---|---|---|
| SIMULATION (server suites run locally on the imitation) | 53 | 26 | 1 | 25 | 1 | 96.3 % |
| Jest (planner bundle, FCP libraries) | 39 | 35 | 4 | 0 | 0 | 89.74 % |
| Playwright | 5 | 0 | 0 | 5 | 0 | – |
| NetSuite | not run | | | | | |
| **All** | 97 | 61 | 5 | 30 | 1 | 92.42 % |

How to read these rows:

- The 25 skipped server tests are the live tests, which run only in NetSuite (READ_ONLY or SANDBOX_WRITE).
- The 5 Playwright tests are skipped because no Sandbox planner URL is configured.
- Pass rate = passed / (passed + failed + errors).

The priority gate `--fail-on CRITICAL,HIGH` exits 1 because of the findings below.

## Findings in Dynamic FCP

Update 2026-12-21: 106 registered tests (TOOL_ASSIGNMENT added: 6 Jest tests on the planner bundle, 3 READ_ONLY tests in NetSuite). Full local run: 159 Jest tests, 151 passed, 8 failed (the 5 findings below plus FCP-TOOL-001, 003 and 004).

None of them was fixed. The FCP code was not changed.

| Test | Priority | What fails | Status of the cause |
|---|---|---|---|
| FCP-OPT-004 | CRITICAL | Under an active filter, with a hidden task filling an earlier day and a locked successor in the same work order, the optimizer places in-scope task 3 at 09:00 while its predecessor 2 ends at 12:00 (precedence violated). The same data without a filter is correct. | **Hypothesis.** Candidates: the capacity baseline of hidden tasks in `buildOptimalSchedule` combined with the locked-successor bound (`computeLockedSuccessorEarliestStart`, `findCalendarSlot`). Not isolated. |
| FCP-OPT-012 | HIGH | An unfiltered optimization moves a downtime block from 14:00–15:00 to 10:00–11:00. | **Confirmed in code.** `isOptimizationReschedulable()` excludes downtime on the filtered path; `buildOptimalSchedule()` has no downtime guard. Whether downtime must stay fixed is BR-OPT-008 (REQUIRES_VALIDATION). |
| FCP-DND-002 | HIGH | A drop at the 10:00 column gives 05:00 when the browser is in UTC and the NetSuite user in New York. The control case, with both zones the same, passes. | **Confirmed by experiment.** Only the browser time zone changes. `handlePlanningDrop` builds dates with browser-local `new Date(y, m, d, h)`, while the grid uses `NETSUITE_TIMEZONE`. Intended behaviour: BR-DND-002 (REQUIRES_VALIDATION). |
| FCP-DEP-003 | HIGH | `computeShiftAwareIdleMinutes` returns 420 instead of 180 for the idle gap 23:00 → 02:00 on a 22:00 + 8 h shift. | **Hypothesis.** `getShiftAwareDayHours` does not clamp the first day to the interval end when the interval ends the next day. |
| FCP-TOOL-001, 003, 004 | CRITICAL / HIGH | UAT defect: with UAT Test Machine selected (Test Config in Available Configurations), Tool Assignment shows "No tools mounted on the selected machine(s)". Reproduced on the real planner code when the routing step names no tool (001) or names an unmounted one (003), and with several machines (004). Controls 002, 005 and 006 pass. | **Confirmed by reproduction.** `refreshModalToolAssignments` only offers tools from `getCompatibleToolsForTask` (routing requirements). The machine's mounted configurations (`profileIds`) only filter that list and are never added to it. Expected behaviour: BR-TOOL-001, from the defect report (REQUIRES_VALIDATION). |
| FCP-BKH-004 | MEDIUM | A 16 h two-shift work center with 10 h booked (62.5 %) gets `high-utilization`; the legend's percentage bands give `medium`. Over-capacity is never assigned. | **Confirmed in code.** Fixed thresholds (> 4 h, > 8 h) in `renderBookedHoursSummaryView`. Which one is intended: BR-BKH-003 (REQUIRES_VALIDATION). |

FCP-WOC-010 is NOT_IMPLEMENTED by design: it is a manual procedure (TEST_DATA_GUIDE.md).

## Performance (synthetic data, local Node)

| Function | 10 | 100 | 500 | 1,000 |
|---|---|---|---|---|
| `optimizeScheduleForDateRange` (FCP-PERF-101) | 41 ms | 118 ms | 1,367 ms | 6,248 ms |
| `getFilteredTasks` (FCP-PERF-102) | 0.35 ms | 2.14 ms | 8.7 ms | 18.12 ms |
| `calculateAssignmentBookedHours` (FCP-PERF-102) | 0.75 ms | 4.19 ms | 18.55 ms | 35.65 ms |

- **Within limits.** All sizes are within `external/perf-limits.json`.
- **Optimizer growth.** The optimizer's time grows about 4.5 times each time the size doubles (500 → 1,000), which is roughly quadratic.
- **5,000 and 10,000 operations.** A run with `PERF_SIZES=5000,10000` was stopped after **56 minutes without finishing**. The optimizer loop is synchronous, so the Jest timeout could not interrupt it. No timing is reported for those sizes. Treat this as a likely scalability issue for large plans. It still needs to be confirmed in a browser with real data.

## Pending in NetSuite

- **Live tests.** The 26 SERVER tests and every live READ_ONLY check need a Sandbox. The 20 COVERED_PENDING_NETSUITE features are covered only by them.
- **Browser tests.** FCP-UI-001 to 005 need a Sandbox planner URL and a session.
- **Async engines and history.** The Scheduled and Map/Reduce engines, persistence, baselines and retention were verified only on the imitation.

# RESTlet API Reference

Endpoint: `https://<account>.restlets.api.netsuite.com/app/site/hosting/restlet.nl?script=customscript_sd_dfcpt_rl_controller&deploy=customdeploy_sd_dfcpt_rl_controller`

Authentication: NetSuite Token-Based Authentication (OAuth 1.0, HMAC-SHA256, `realm` = account id) or an OAuth 2.0 bearer token.

- **GET** takes the action and its parameters in the query string: `&action=<name>&...`.
- **POST** takes a JSON body `{ "action": "<name>", ... }` with `Content-Type: application/json`.

Actions are matched against a fixed allow-list per method. Unknown actions and unknown parameters are rejected. Nothing in a request is evaluated as code, SQL or a module path.

## Envelope

Every response, success or error, GET or POST, is a JSON document with `Content-Type: application/json`. It is built with `restlet.createResponse` (N/scriptTypes/restlet, NetSuite 2024.1+), so it does not depend on the request's Content-Type.

```json
{ "success": true, "action": "runModule", "environment": "SANDBOX", "frameworkVersion": "1.0.0",
  "timestamp": "2027-03-10T12:00:00.000Z", "...action fields...": "...",
  "governance": { "scriptKind": "RESTLET", "documentedLimit": 5000, "remaining": 4710, "used": 290, "reserve": 500 },
  "audit": [] }
```

On error:

```json
{ "success": false, "action": "...", "error": { "code": "INVALID_PARAMETER", "message": "...", "details": {} } }
```

`success` describes the request. Test failures appear in `status` and `summary` with `success: true`.

## GET actions

| Action | Parameters | Returns |
|---|---|---|
| `health` | – | `status` (OK or DEGRADED), registry counts and problems, persistence check, governance, settings error |
| `listModules` | – | Modules with test counts, server/external split, types |
| `listTests` | `module`, `type`, `tag`, `page`, `pageSize` | Paged test descriptions |
| `getTest` | `testId`* | Definition, dependencies, dependents, business rule details, diagnostic hints |
| `getCoverage` | – | Per-module implemented / executed / passing (from the last 10 stored executions) and feature coverage from the inventory |
| `getExecutionStatus` | `executionId`* | Status, mode, engine, task id and N/task status, progress, summary |
| `getExecutionResults` | `executionId`*, `status`, `module`, `page`, `pageSize`, `compact` | Paged results. `compact=false` adds stored details, with at most 50 per page. |
| `getExecutionHistory` | `page`, `pageSize`, `status` | Executions, newest first |
| `getFailedTests` | `executionId`*, `page`, `pageSize` | FAILED/ERROR results with failed assertions, sanitised error and diagnostics |
| `getPerformanceMetrics` | `executionId`* | Duration and governance statistics overall and per module (p95 only with ≥ 20 samples), slowest tests |
| `getDependencies` | `testId` or `module` | Depends-on and dependents, source references, rules |
| `getConfiguration` | – | Public configuration view, scenarios, data sets |
| `getBusinessRules` | `module` | Business rules with status and evidence |

`*` = required. `executionId` must match `FCP-TEST-YYYYMMDD-HHMMSS-XXXX`; `testId` must match `FCP-XXX-000`.

## POST run actions

Common parameters:

| Parameter | Meaning |
|---|---|
| `mode` | READ_ONLY (default), SIMULATION, SANDBOX_WRITE, E2E, REAL_TRANSACTION |
| `targets` | REAL_TRANSACTION only. Object with the real records and values the tests use: `workOrderId`, `planningRecordId`, `workCenterId`, `machineId`, `toolId`, `binId` (digits); `operationSequence`, `invalidOperationSequence`; `completedQuantity` (> 0); `shiftMinutes` (non-zero integer, at most 10080); `downtimeStart` (`YYYY-MM-DDTHH:mm[:ss]`, wall clock in the user's time zone); `downtimeHours` (0–72). Other keys are rejected. |
| `restore` | REAL_TRANSACTION only. `true` (default) undoes each test's changes afterwards; `false` keeps them. |
| `async` | `true` queues the run |
| `engine` | SCHEDULED or MAP_REDUCE |
| `compact` | Smaller results in the response |
| `page`, `pageSize` | Pagination of the results in the response |
| `label`, `commit` | Free label; git SHA of the code under test |
| `confirmWrite`, `writeReason` | Required with SANDBOX_WRITE, together with the server-side switches |

| Action | Extra parameters | Selection |
|---|---|---|
| `runAll` | `includeExternal` | Every server test; external tests only when `includeExternal=true` |
| `runModule` | `module`* | Tests of the module, server and external |
| `runTest` | `testId`* | The test and its dependencies |
| `runSuite` | `testIds`, `modules`, `types`, `tags` | Combination, with dependencies |
| `runRegression` / `runIntegration` / `runPerformance` | `module` | Tests of that type |
| `runDataIntegrity` | `module` | DATA_INTEGRITY tests (server only) |
| `runSmokeTests` | – | Tests tagged `smoke` |
| `runFailedTests` | `executionId`* | FAILED/ERROR tests of that execution, with dependencies |
| `validateScenario` | `scenarioId`* | Test list of a scenario (see `getConfiguration`) |

How a run proceeds:

- **Synchronous** when the server tests fit `custscript_sd_dfcpt_sync_max` and the remaining governance. If the time or governance budget runs out mid-run, the remainder is queued and `continuation` says why.
- **Asynchronous** otherwise: the response has `status: QUEUED`, `executionId`, `taskId` and `engine`. Poll with `getExecutionStatus`.
- **Waiting for external results**: when external (Jest/Playwright) tests are selected, the execution ends in WAITING_EXTERNAL_RUNNER until `registerExternalResults` delivers them.
- **E2E mode** runs nothing in NetSuite. It creates an execution that waits for external results.

Run response fields: `executionId`, `mode`, `status`, `async`, `plan`, `summary`, `performance`, `modules`, `results` (paged), `saveErrors`.

### REAL_TRANSACTION runs

Always queued on the Scheduled Script engine (the response has `status: QUEUED`, `async: true`). Example:

```json
{
  "action": "runTest",
  "testId": "FCP-RTX-001",
  "mode": "REAL_TRANSACTION",
  "confirmWrite": true,
  "writeReason": "Validate commit of planning dates on WO 1234",
  "restore": true,
  "targets": { "planningRecordId": "9876", "shiftMinutes": 60 }
}
```

Each result of a REAL_TRANSACTION run (`getExecutionResults` with `compact=false`) carries:

- `realChanges`: every change made (record, action, before/after values, time);
- `restore`: `{ restore, changes, outcomes[], leftovers[] }`. Each outcome is RESTORED, RESTORE_FAILED, NOT_RESTORABLE (NetSuite refused, e.g. a completion that cannot be deleted) or KEPT (`restore=false`). Leftovers are also named in the result `reason`.

A test whose target is missing or outside the allow-list is BLOCKED with `blockedBy.type = REAL_TARGET` and changes nothing.

## POST administration actions

| Action | Parameters | Notes |
|---|---|---|
| `compareExecutions` | `currentExecutionId`*, `baseExecutionId` or `useActiveBaseline=true`, `perfThresholdPct` | Classifies each test as NEW_FAILURE, EXISTING_FAILURE, FIXED, UNCHANGED, PERFORMANCE_REGRESSION, NEW_TEST, REMOVED_TEST or COVERAGE_REGRESSION. Also returns `regressions` and `totals`. |
| `approveBaseline` | `executionId`*, `note`* (5–1000 chars) | Finished executions only. Deactivates the previous baseline. Failures stay failures in later comparisons (EXISTING_FAILURE). Refused in Production. |
| `cancelExecution` | `executionId`* | Cooperative: the worker stops before its next test. Saved results are kept. |
| `registerExternalResults` | `runner`*, `results`* (1–2000), `executionId`, `commit` | Each result: `testId`, `status`, `durationMs`, `reason`, `cases`, `evidence`. Only registered external tests are accepted; others come back in `invalid`. Without `executionId` a new E2E execution is created. Refused in Production. |
| `prepareTestData` | `scenarioId` (DOWNTIME_PROBE), `confirmWrite`, `writeReason`, `mode` | SANDBOX_WRITE authorization required. Creates one marked downtime planning record. |
| `cleanupTestData` | `executionId`, `confirmWrite`, `writeReason`, `mode` | SANDBOX_WRITE authorization required. Deletes at most 200 planning records named `Downtime - FCPTEST-…` that have no work order. Reports leftovers. |

## Error codes

| Code | Meaning |
|---|---|
| ACTION_NOT_ALLOWED | Action not in the allow-list for the method |
| INVALID_PARAMETER, MISSING_PARAMETER, INVALID_JSON, REQUEST_TOO_LARGE | Request validation |
| ROLE_NOT_AUTHORIZED | Role not allowed |
| PRODUCTION_DISABLED, PRODUCTION_READ_ONLY | Production rules |
| WRITE_REQUIRES_SANDBOX, WRITE_DISABLED, WRITE_ROLE_NOT_AUTHORIZED, WRITE_NOT_CONFIRMED | Write gating |
| REAL_TRANSACTION_DISABLED, REAL_ROLE_NOT_AUTHORIZED, REAL_TARGET_NOT_ALLOWED | REAL_TRANSACTION gating (switch, role, allow-list) |
| TEST_NOT_FOUND, EXECUTION_NOT_FOUND, UNKNOWN_SCENARIO, NOTHING_TO_RUN | Selection |
| CONCURRENT_EXECUTION | An incompatible execution is active |
| PERSISTENCE_DISABLED | Needs `custscript_sd_dfcpt_persist` |
| QUEUE_FAILED | N/task submission failed. The execution is marked FAILED. |
| NO_BASELINE, EXECUTION_NOT_FINISHED, NOT_CANCELLABLE, EXECUTION_CLOSED, INVALID_RESULTS | Administration |
| TEST_DATA_NOT_CONFIGURED | `settings.testWorkCenterId` missing |
| UNEXPECTED_ERROR | Sanitised unexpected exception. The stack is included only outside Production. |

## Result object

```json
{ "testId": "FCP-DI-001", "module": "DATA_INTEGRITY", "name": "...", "status": "FAILED", "priority": "CRITICAL",
  "reason": "1 of 1 assertions failed.", "durationMs": 120, "governanceUsed": 10, "governanceRemaining": 4500,
  "expected": {}, "actual": {}, "assertions": [{ "assertion": "assertNoDuplicates", "status": "FAILED", "expected": "...", "actual": "...", "message": "...", "details": {} }],
  "metrics": {}, "evidence": [], "createdRecords": [], "cleanup": null, "error": null,
  "diagnostics": { "severity": "CRITICAL", "sourceFile": "...", "functionName": "...", "lineNumber": null,
    "relatedFunctions": [], "relatedRecords": [], "possibleCause": "...", "causeStatus": "HYPOTHESIS", "suggestedCorrection": "...", "reproduction": [] } }
```

`lineNumber` is filled in only when it is known. `causeStatus` is `CONFIRMED` only when a test proves the cause; otherwise it is `HYPOTHESIS`.

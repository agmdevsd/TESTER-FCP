# Configuration

All switches that widen what the framework may do are **server-side deployment parameters**. No request parameter can change them.

## RESTlet deployment parameters

| Parameter | Default | Meaning |
|---|---|---|
| `custscript_sd_dfcpt_roles` | empty | Roles allowed to call the RESTlet, as internal ids or script ids separated by commas. Empty means Administrator (3) only. |
| `custscript_sd_dfcpt_write_roles` | empty | Roles allowed to run SANDBOX_WRITE, `prepareTestData` and `cleanupTestData`. Empty means nobody. |
| `custscript_sd_dfcpt_allow_write` | F | Enables writes, and only in a Sandbox account (`runtime.envType`). |
| `custscript_sd_dfcpt_allow_prod` | F | Enables READ_ONLY and SIMULATION runs in Production. |
| `custscript_sd_dfcpt_allow_real` | F | Enables mode REAL_TRANSACTION in a Sandbox account. |
| `custscript_sd_dfcpt_allow_real_prod` | F | Enables REAL_TRANSACTION in Production. Needs `custscript_sd_dfcpt_allow_prod` as well. |
| `custscript_sd_dfcpt_real_roles` | empty | Roles allowed to run REAL_TRANSACTION (internal ids or script ids, comma-separated). Empty means nobody. |
| `custscript_sd_dfcpt_persist` | T | Stores executions and results. Required for async runs, history, baselines and E2E. |
| `custscript_sd_dfcpt_retention` | 30 | Days kept before purge. |
| `custscript_sd_dfcpt_reserve` | 500 | Governance units kept free (100–4000). |
| `custscript_sd_dfcpt_sync_max` | 40 | Above this many server tests, the run is queued. |
| `custscript_sd_dfcpt_sync_ms` | 120000 | Time budget of a synchronous request (maximum 280000, below the 300 s RESTlet limit). |
| `custscript_sd_dfcpt_max_scan` | 1000 | Maximum records a live data test scans. |
| `custscript_sd_dfcpt_settings` | empty | Settings JSON (below). Invalid JSON is reported by `health` as DEGRADED and the defaults are used. |

Async runs store a snapshot of this configuration in the execution record, so workers use the same settings as the request.

## Settings JSON keys (defaults)

```json
{
  "plannerScriptId": "customscript_sd_dfcp_sl_planner",
  "plannerDeploymentId": "customdeploy_sd_dfcp_sl_planner",
  "lookbackDays": 30,
  "syncGraceMinutes": 10,
  "maxRequestBytes": 102400,
  "maxTestIdsPerRequest": 200,
  "defaultPageSize": 100,
  "testWorkCenterId": null,
  "testWorkOrderIds": [],
  "toolAssignmentProbes": [],
  "performance": {
    "sizes": [10, 100, 500, 1000], "maxSizeInNetSuite": 1000,
    "limitsMs": { "10": 200, "100": 1000, "500": 4000, "1000": 8000 },
    "endpointLimitsMs": { "get_planning_data": 15000, "get_work_centers": 5000 },
    "governanceLimitPerTest": 500, "regressionThresholdPct": 25
  },
  "engine": "SCHEDULED",
  "staleExecutionHours": 6,
  "asyncSliceMinutes": 45,
  "maxContinuations": 50,
  "maxConcurrentRuns": 2
}
```

- `testWorkCenterId`: the work center used by FCP-PLN-001 and `prepareTestData` for isolated downtime records. Without it those tests are BLOCKED.
- `toolAssignmentProbes`: machine/configuration pairs that FCP-TOOL-012 checks: the machine is active, the configuration is in its Available Configurations, and `get_resources` sends it to the planner. Example for the UAT defect: `[{ "machineId": "<UAT Test Machine internal id>", "configId": "<Test Config internal id>" }]`. Empty means NOT_APPLICABLE.
- `syncGraceMinutes`: data-integrity status checks ignore planning records modified in the last N minutes, because the delayed sync may still be running.
- `staleExecutionHours`: an execution still QUEUED or RUNNING after this long no longer blocks new runs.
- `maxConcurrentRuns`: read-only runs allowed at the same time. A SANDBOX_WRITE run always runs alone.

### `realTransaction` (REAL_TRANSACTION allow-list)

```json
"realTransaction": {
  "workOrderIds": ["1234"],
  "workCenterIds": ["56"],
  "completionWaitSeconds": 180,
  "pollSeconds": 10,
  "maxShiftMinutes": 1440
}
```

| Key | Meaning |
|---|---|
| `workOrderIds` | Work orders whose planning records and completions the tests may change. A planning record is accepted when its work order is listed. |
| `workCenterIds` | Work centers on which real downtime may be created (FCP-RTX-020). |
| `completionWaitSeconds` | How long FCP-RTX-010/011 wait for the delayed planning sync after a completion. |
| `pollSeconds` | Interval between checks while waiting. |
| `maxShiftMinutes` | Largest move FCP-RTX-001 accepts. |

## Scheduled / Map/Reduce parameters

`custscript_sd_dfcpt_ss_exec` and `custscript_sd_dfcpt_mr_exec` hold the internal id of the execution record. The controller sets them through N/task. Leave them empty on the deployments.

## Runner (external/.env or CI secrets)

See `external/.env.example`:

| Variables | Purpose |
|---|---|
| `NS_ACCOUNT_ID`, `NS_SCRIPT_ID`, `NS_DEPLOY_ID` or `NS_RESTLET_URL` | Which RESTlet to call |
| `NS_AUTH` (`tba` or `oauth2`) and the TBA keys or `NS_OAUTH2_ACCESS_TOKEN` | Authentication |
| `NS_TIMEOUT_MS`, `NS_RETRIES` | Client timeouts and retries |
| `NS_ALLOW_PRODUCTION` | Opt-in to call a non-Sandbox account |
| `NS_E2E_PLANNER_URL`, `NS_E2E_STORAGE_STATE` | Playwright target and saved login |
| `FCP_SOURCE_DIR` | Location of the FCP source for local tests |
| `PERF_SIZES` | Synthetic sizes for local performance tests |

Local performance limits are in `external/perf-limits.json`.

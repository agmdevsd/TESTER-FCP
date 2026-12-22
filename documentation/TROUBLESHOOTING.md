# Troubleshooting

## RESTlet responses

| Symptom | Cause | What to do |
|---|---|---|
| HTTP 401/403, `INVALID_LOGIN_ATTEMPT` | Token, realm or signature | Check NS_ACCOUNT_ID (the realm is the account id in upper case, `_SB1` for Sandbox), the clock skew, and that the token's role can access the deployment (audience). |
| `INVALID_RETURN_DATA_FORMAT` ("You should return text") | Controller older than 1.0.1 deployed | Deploy the current `sd_dfcpt_rl_controller.js`. It always answers `application/json` through `restlet.createResponse`, whatever headers the request sends. |
| Test BLOCKED: "Missing NetSuite permission for role …" | The role that calls the RESTlet cannot read a record type the test needs | Grant that role at least View on the record named in the message (*Setup → Users/Roles → Manage Roles → Permissions → Custom Record*). Check the custom record's **Access Type** too: with *Use Permission List*, the role must be on the record type's own Permissions list. |
| `ROLE_NOT_AUTHORIZED` | Role not in `custscript_sd_dfcpt_roles` | Add the role id, or the script id such as `administrator`. |
| `PRODUCTION_DISABLED` | Production account | Expected. An administrator can enable read-only diagnostics with `custscript_sd_dfcpt_allow_prod`. |
| `WRITE_DISABLED` / `WRITE_ROLE_NOT_AUTHORIZED` / `WRITE_NOT_CONFIRMED` | SANDBOX_WRITE gating | See TEST_DATA_GUIDE.md. All four conditions are required. |
| `CONCURRENT_EXECUTION` | Another execution is active | `getExecutionHistory` with `status=RUNNING`. Cancel it, or wait. Runs RUNNING longer than `staleExecutionHours` are ignored. |
| `PERSISTENCE_DISABLED` | Async runs, history and baselines need stored results | Check `custscript_sd_dfcpt_persist` and deploy the three custom records. |
| `QUEUE_FAILED` | N/task could not submit | All deployments of the runner are busy, or not released. Check the status of `customdeploy_sd_dfcpt_ss_runner` / `_2` (or `_mr_runner` / `_2`). |
| `health` gives `DEGRADED` | Registry problems, settings JSON error, or the persistence check failed | The response lists each problem. A settings error means `custscript_sd_dfcpt_settings` is not valid JSON; the defaults are used. |
| Many tests NOT_APPLICABLE | No live data matched (empty Sandbox or a short `lookbackDays`) | Set `settings.testWorkOrderIds`. NOT_APPLICABLE is not counted as passed. |
| Live tests SKIPPED in SIMULATION | Live tests run only in READ_ONLY and SANDBOX_WRITE | Expected. |
| Execution stuck in QUEUED | No free deployment or the script is not released | Check *Customization → Scripting → Script Deployments* and the scheduled script status page. |
| Execution TIMEOUT | Budget exhausted with no continuation left | Increase `maxContinuations`, reduce the selection, or use MAP_REDUCE. |
| `SSS_TIME_LIMIT_EXCEEDED` in the RESTlet log | `custscript_sd_dfcpt_sync_ms` set too high | Keep it at 120000 or below. The 300 s limit includes the response. |
| `UNEXPECTED_ERROR` | Unhandled exception | The details are in the RESTlet execution log (AUDIT/ERROR). The response stack is reduced and only shown outside Production. |

## External runner

| Symptom | Cause | What to do |
|---|---|---|
| Exit code 3, "NetSuite is not configured" | NS_* variables missing | Copy `.env.example` to `.env` and fill it in. Use `--allow-unconfigured` only in CI jobs that should pass without NetSuite. |
| Exit code 2 | The RESTlet rejected the request | The error code is printed. See the table above. |
| Exit code 4 | Async execution still running at `--max-wait-ms` | Poll with `node run-tests.js status --execution <executionId>`, or raise `--max-wait-ms`. |
| "refusing Production" | URL or account is not a Sandbox | Expected. Production needs NS_ALLOW_PRODUCTION=true and the server-side switch. |
| Jest cannot find FCP sources | FCP_SOURCE_DIR wrong | Point it at the `src/FileCabinet/SuiteScripts/SD_DynamicFCP` folder of a DynamicFCPv2 checkout. |
| `fcp-report.json` misses tests | `jest-results.json` is replaced by each Jest run | Run the full `npm run test:unit` and `npm run test:integration` before `npm run test:report`. Do not run a filtered run in between. |
| Playwright tests all skipped | No NS_E2E_PLANNER_URL / NS_E2E_STORAGE_STATE, or the URL is not a Sandbox | See INSTALLATION.md, "Browser tests". |
| E2E login redirects | The storage state has expired | Generate it again (`npx playwright codegen --save-storage=...`) with a test user. |
| Large performance sizes take very long | The optimizer cost grows faster than linearly (COVERAGE_REPORT.md) | Use PERF_SIZES to choose sizes. 5,000 and 10,000 are not in the default list. |

## Postman

- Import the collection and **one** environment.
- Fill the credentials in the *current value* column.
- Run checks are skipped (shown as skipped, not failed) when the request itself was rejected. The separate "Execution has no FAILED or ERROR tests" check reports test failures.
- Requests that need an `executionId` read the `executionId` variable that the last run request set.

## REAL_TARGET_NOT_ALLOWED although the id is in Settings

`getConfiguration` → `realTransactionAllowList` shows 0:

- `settingsProvided: false`: the Settings (JSON) parameter of the RESTlet deployment is empty, or was saved on another deployment/script (e.g. the Scheduled Script).
- `settingsWarnings` lists ignored keys: the ids are not inside `"realTransaction": { ... }`.
- `settingsError`: the JSON is invalid.

Correct form: `{ "realTransaction": { "workOrderIds": ["13662"], "workCenterIds": [] } }`.

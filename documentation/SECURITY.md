# Security

## Authentication

The RESTlet relies on NetSuite authentication for RESTlets: Token-Based Authentication (OAuth 1.0, HMAC-SHA256) or OAuth 2.0. The framework never handles passwords.

- **External runner.** Reads its tokens from environment variables (`external/.env`, git-ignored; template `external/.env.example` with blank values). In GitHub Actions they come from the secrets of the `netsuite-sandbox` environment.
- **Postman.** The environments contain only placeholders. Fill credentials in Postman's *current value*, which is not exported.
- **Source tree.** `external/scripts/static-check.js` scans the whole source tree for secrets. The only exception is the published OAuth test vector used by a unit test, whose lines are marked `public-test-vector`.

## Access control (core/dfcpt_security.js → authorize)

Checks run in this order for every request:

1. **Action allow-list per method.** GET: 13 query actions. POST: 17 run and administration actions. Anything else gives ACTION_NOT_ALLOWED.
2. **Request size.** Limited by `settings.maxRequestBytes` (default 100 KB).
3. **Parameter schema per action.** Unknown parameters are rejected. Ids, modules, modes, pages and sizes are validated by pattern and range.
4. **Role.** Must be in `custscript_sd_dfcpt_roles` (default Administrator only).
5. **Production.**
   - Refused unless `custscript_sd_dfcpt_allow_prod` is checked.
   - Even then, only READ_ONLY and SIMULATION runs are allowed, plus REAL_TRANSACTION when its own Production switch is on (item 7).
   - No writes, no E2E, no baseline approval, no external result registration.
6. **Writes** (SANDBOX_WRITE mode, `prepareTestData`, `cleanupTestData`) need all of:
   - a Sandbox account (from `runtime.envType`, not from the request);
   - `custscript_sd_dfcpt_allow_write` checked;
   - a role in `custscript_sd_dfcpt_write_roles`;
   - `confirmWrite=true` and a `writeReason` in the request.

   A request parameter alone can never enable a write.
7. **Real transactions** (mode REAL_TRANSACTION, see REAL_TRANSACTIONS.md) need all of:
   - the server switch for the account type: `custscript_sd_dfcpt_allow_real` in Sandbox; in Production `custscript_sd_dfcpt_allow_prod` **and** `custscript_sd_dfcpt_allow_real_prod`;
   - a role in `custscript_sd_dfcpt_real_roles` (empty means nobody);
   - `confirmWrite=true`, a `writeReason` (10–300 characters) and `targets` in the request;
   - every work order and work center in `targets` on the server allow-list `settings.realTransaction` (checked before queueing, and again by each test for the records it reaches, e.g. the work order of a planning record).

   Records outside the allow-list are never changed (the test is BLOCKED). Every change is written to the execution log (N/log audit) with the user, role, reason and before/after values, and stored with the test result. REAL_TRANSACTION runs alone: no other execution may be active.

## What the code never does

- No `eval`, `new Function`, dynamic `require` from request values, or caller-supplied SQL/SuiteQL. The static check enforces this; the framework does not load `N/query`.
- Test suites are fixed AMD dependencies listed in `suites/dfcpt_suite_index.js`. A request selects tests by id from the registry, never by file or function name.
- Live data checks are read-only. Inconsistencies are reported, never fixed. Only the REAL_TRANSACTION tests change real records, and only allow-listed ones.
- Real changes use the same paths as users (planner `commit_changes`, NetSuite work order completion transform). No endpoint writes an arbitrary field or record.
- No browser APIs run in SuiteScript. Browser tests run in Playwright outside NetSuite.

## Data protection

- **Error messages.** Passed through `sanitiseMessage`: values of `authorization`, `oauth_*`, `token`, `secret`, `password` and `consumer_key` are redacted, e-mail addresses become `[email]`, and length is capped at 1000 characters.
- **Stack traces.** Returned only outside Production, at most 5 lines, file names without paths.
- **`registerExternalResults`.** Accepts only registered external test ids. Free-text fields are sanitised and truncated; evidence is limited to 20 short items.
- **Stored results.** Contain record ids and computed values, not record contents. Of each request, only `action`, `module`, `testId`, `scenarioId` and `label` are stored (`custrecord_sd_dfcpt_ex_request`). Headers and bodies are never stored.
- **Retention.** Results older than `custscript_sd_dfcpt_retention` days (default 30) are deleted by the daily `customdeploy_sd_dfcpt_ss_retention` deployment.
- **Audit.** Every run, write, approval and cancellation is logged with N/log AUDIT, including user, role and environment.

## Concurrency

- At most `settings.maxConcurrentRuns` executions can be active.
- A SANDBOX_WRITE run cannot start while another run is active (CONCURRENT_EXECUTION).
- Executions that have been RUNNING longer than `staleExecutionHours` are not counted.

## CI/CD

The workflow `.github/workflows/fcp-tests.yml` has two jobs:

- **`local`** runs on pull requests and has **no** NetSuite secrets. The FCP sources are read with a read-only token (`FCP_REPO_READ_TOKEN`). That token is not available to pull requests from forks.
- **`netsuite-sandbox`** runs only through `workflow_dispatch`, in the GitHub environment `netsuite-sandbox`. Protect that environment with required reviewers.

There is no deploy step, to Sandbox or to Production.

## Reporting a problem

Report a security problem in the framework to the FCP maintainers privately, not in a public issue.

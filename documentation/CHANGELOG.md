# Changelog

## 1.1.1 – 2026-12-22

### Changed
- `getConfiguration` and `health` report `settingsWarnings` (keys of the Settings JSON that were ignored, e.g. `workOrderIds` outside `realTransaction`) and `settingsProvided` (whether the parameter has a value).
- `realTransaction.workOrderIds` / `workCenterIds` accept an array of strings or numbers, or a comma-separated string.

## 1.1.0 – 2026-12-22

### Added
- Mode **REAL_TRANSACTION**: tests that change real records of the account, with restore per request (`restore`, default true). Gated by server switches (`custscript_sd_dfcpt_allow_real`, `custscript_sd_dfcpt_allow_real_prod`), real-transaction roles (`custscript_sd_dfcpt_real_roles`), `confirmWrite` + `writeReason`, request `targets` and the server allow-list `settings.realTransaction`. Always queued on the Scheduled Script.
- Suite REAL_TRANSACTIONS: FCP-RTX-001 (move dates through `commit_changes`), FCP-RTX-002 (assign machine/tool), FCP-RTX-010/011 (partial/full work order completion and planning status), FCP-RTX-012 (completion on an operation not on the routing), FCP-RTX-020 (real downtime, default priority).
- Read-only suites also run in REAL_TRANSACTION mode, so one run can combine both.
- Business rules BR-RTX-001..003, features F-RTX-001/002, Postman folder "Real transactions", documentation REAL_TRANSACTIONS.md.
- Results carry `realChanges` and `restore` (outcomes and leftovers). `getTest` lists `requiredTargets` / `optionalTargets`.

### Changed
- Undefined Postman variables inside `targets` are named in the INVALID_PARAMETER message.

## 1.0.3 – 2026-12-21

### Changed
- A test stopped by a NetSuite permission error (INSUFFICIENT_PERMISSION) is reported as BLOCKED, with the role that ran it (`blockedBy`), instead of ERROR.

## 1.0.2 – 2026-12-21

### Added
- TOOL_ASSIGNMENT module, from the UAT defect "No tools mounted on the selected machine(s)":
  - FCP-TOOL-001 to 006 (Jest, real planner bundle) on `refreshModalToolAssignments`. 001, 003 and 004 reproduce the defect and fail until it is fixed.
  - FCP-TOOL-010 to 012 (NetSuite, READ_ONLY): mounted configurations are active; `get_resources` hands them to the planner; optional probes for a known machine/configuration pair (`settings.toolAssignmentProbes`).
  - Business rules BR-TOOL-001 to 003 and features F-TOOL-001 to 004.
- The in-memory NetSuite stand-in can answer `https.requestSuitelet` for unit tests.

### Changed
- ROLE_NOT_AUTHORIZED reports the caller's role; INVALID_PARAMETER reports the value received and detects unresolved Postman variables.
- Postman: run requests send `"mode": "READ_ONLY"`; the collection carries default variables.

## 1.0.1 – 2026-12-21

### Fixed
- The RESTlet answered with INVALID_RETURN_DATA_FORMAT when a request had no `Content-Type: application/json` (typically GET). Every response is now built with `restlet.createResponse` (N/scriptTypes/restlet) as a JSON document with `Content-Type: application/json`, whatever the request headers. Requires NetSuite 2024.1 or later.
- Postman GET requests also send `Content-Type: application/json`.

## 1.0.0 – 2026-12-21

First version. Nothing has been deployed to a NetSuite account yet.

### Added

**RESTlet controller** (`customscript_sd_dfcpt_rl_controller`)
- 13 GET and 17 POST actions with allow-list dispatch, a parameter schema and one response envelope.

**Engine**
- Registry, runner, assertions (30), reporter, diagnostics, baselines and comparison, metrics, governance, security, history, logger and data manager.

**Async runners**
- Scheduled runner with checkpoints and continuations; daily retention deployment.
- Map/Reduce runner with groups of dependent modules.

**Custom records**
- `customrecord_sd_dfcpt_exec`, `customrecord_sd_dfcpt_result`, `customrecord_sd_dfcpt_baseline`.

**Server suites**
- Calendars, dependencies, configuration, commit/ATP, planning records, work orders, data integrity, integration and performance: 53 tests (27 SHARED, 26 SERVER).

**External catalog**
- 44 tests that run in Jest (39) and Playwright (5).

**External runner** (`external/`)
- NetSuite client (TBA HMAC-SHA256 / OAuth 2.0), CLI with polling and exit codes.
- Jest tests on the real planner bundle and the FCP server libraries.
- Playwright tests on the real planner page.
- JSON / HTML / JUnit reports and framework self-tests.

**Discovery documents** (`docs/`), generated from the FCP sources at commit 00fdbd6
- Architecture, feature inventory (81 features), business rules (55), function mapping (1,045 functions), dependency map, coverage matrix.

**Other**
- Postman collection (34 requests) and two environments.
- GitHub Actions workflow: local job without secrets; manual Sandbox job.

### Findings in Dynamic FCP reported by this version

FCP-OPT-004, FCP-OPT-012, FCP-DND-002, FCP-BKH-004, FCP-DEP-003 (see COVERAGE_REPORT.md). The Dynamic FCP code was not changed.

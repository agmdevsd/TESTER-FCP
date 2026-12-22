# Dynamic FCP Automated Testing Framework

A testing framework for the Dynamic FCP (Finite Capacity Planning) solution on NetSuite. It has three parts:

- **A RESTlet controller (SuiteScript 2.1)** discovers, runs, stores and compares tests inside NetSuite. Long runs are handed to a Scheduled Script or a Map/Reduce script.
- **A Node runner (`external/`)** runs the planner's browser code in Jest and the real planner page in Playwright. It also drives the RESTlet from a terminal or CI and writes JSON, HTML and JUnit reports.
- **Generated documentation** covers the FCP feature inventory, business rules, function mapping, dependency map and coverage matrix (`docs/`).

The framework never modifies Dynamic FCP code. It is read-only by default; writes to functional records need an explicitly enabled Sandbox deployment (see SECURITY.md).

## Documents

| Document | Content |
|---|---|
| INSTALLATION.md | Local setup: Node, FCP source, credentials |
| DEPLOYMENT.md | SDF deployment to a Sandbox, script parameters, roles |
| CONFIGURATION.md | Script parameters, settings JSON, runner environment variables |
| API_REFERENCE.md | RESTlet actions, parameters, response envelope, errors |
| TEST_CATALOG.md | Every registered test (generated) |
| TEST_DATA_GUIDE.md | Test data, SANDBOX_WRITE, cleanup, manual WOC procedure |
| SECURITY.md | Authentication, authorization, write gating, Production rules |
| GOVERNANCE.md | Usage units, time limits, async execution, checkpoints |
| REAL_TRANSACTIONS.md | REAL_TRANSACTION mode: enabling it, targets, scenarios, restore |
| TROUBLESHOOTING.md | Common errors and what to do |
| COVERAGE_REPORT.md | What is covered, what ran, results and findings |
| KNOWN_LIMITATIONS.md | Limits of the framework and items pending in NetSuite |
| CHANGELOG.md | Versions |
| ../docs/*.md | FCP architecture, inventory, rules, mapping, dependencies, coverage matrix |

## Quick start (local, no NetSuite needed)

```bash
cd external
npm ci
npm run test:unit          # framework self-tests (73)
npm run test:integration   # real FCP planner bundle + server libraries (74)
npm run test:report        # reports/fcp-report.html, fcp-report.json, fcp-junit.xml
```

## With a Sandbox

```bash
cp .env.example .env       # fill NS_* values (never commit .env)
npm run test:health
npm run test:smoke
node run-tests.js runRegression --publish   # runs in NetSuite and sends local Jest/Playwright results
```

## Status values

A REST call that worked returns `success: true` even when tests failed. The test outcome is in `status`, which is one of: QUEUED, RUNNING, WAITING_EXTERNAL_RUNNER, COMPLETED, COMPLETED_WITH_FAILURES, FAILED, CANCEL_REQUESTED, CANCELLED, TIMEOUT.

Each test result is one of PASSED, FAILED, ERROR, SKIPPED, BLOCKED, NOT_IMPLEMENTED or NOT_APPLICABLE. A test that did not run is never PASSED. A test that records no assertion is ERROR.

`passRate = passed / (passed + failed + errors) × 100`, or `null` when nothing ran. Coverage is reported separately.

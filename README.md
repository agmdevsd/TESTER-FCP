# TESTER-FCP

Automated testing framework for Dynamic FCP (Finite Capacity Planning) on NetSuite.

- `src/` – SDF project: the RESTlet controller, async runners, test suites and custom records (folder `SuiteScripts/SD_DynamicFCP_Testing`).
- `external/` – Node.js runner: Jest, Playwright, the RESTlet client and reports.
- `postman/` – Postman collection and environments.
- `docs/` – FCP discovery: architecture, feature inventory, business rules, function mapping, dependency map, coverage matrix.
- `documentation/` – framework documentation. Start with [documentation/README.md](documentation/README.md).
- `.github/workflows/fcp-tests.yml` – CI.

The system under test is the DynamicFCPv2 repository. This project only reads it.

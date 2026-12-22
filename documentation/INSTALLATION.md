# Installation

## Requirements

| Tool | Version | Used for |
|---|---|---|
| Node.js | 18.18 or later (verified with 22.18.0) | Jest, Playwright, CLI, generators |
| npm | bundled with Node | `npm ci` |
| SuiteCloud CLI | 3.x (verified locally: 3.2.0) with Java 17 | SDF validation and deployment |
| Playwright browsers | `npx playwright install chromium` | E2E only |

Runner dependencies: `jest` and `@playwright/test`. Nothing else is installed; `.env` loading, OAuth signing and reports use Node built-ins.

## 1. Repositories side by side

```
GitHub/
  DynamicFCPv2/    system under test (read-only for the framework)
  TESTER-FCP/      this framework
```

The local tests load the real FCP files. Resolution order:
1. `FCP_SOURCE_DIR`
2. `../DynamicFCPv2`
3. `./fcp-src`, which is where CI checks the FCP repository out

## 2. Runner

```bash
cd TESTER-FCP/external
npm ci
npm run test:unit
npm run test:integration
```

## 3. NetSuite credentials (optional, for Sandbox runs)

1. In the Sandbox, create an **Integration record** with Token-Based Authentication enabled. Note the consumer key and secret; NetSuite shows them once.
2. Create an **Access Token** for a user whose role is allowed by `custscript_sd_dfcpt_roles`. If that parameter is empty, only Administrator is allowed. The role also needs the permissions listed in DEPLOYMENT.md.
3. `cp .env.example .env` and fill in `NS_ACCOUNT_ID`, `NS_CONSUMER_KEY`, `NS_CONSUMER_SECRET`, `NS_TOKEN_ID` and `NS_TOKEN_SECRET`. `.env` is git-ignored.
4. `npm run test:health`

An account id without `_SB` is refused unless `NS_ALLOW_PRODUCTION=true`. Use that setting only for read-only diagnostics that an administrator enabled on the Production deployment.

If credentials are missing, NetSuite commands exit with code 3 and run nothing. Nothing is simulated.

## 4. Playwright (optional)

```bash
npx playwright install chromium
npx playwright codegen --save-storage=auth.json https://<ACCOUNT>-sb1.app.netsuite.com   # log in manually, then close
# .env: NS_E2E_PLANNER_URL=<planner Suitelet URL in the Sandbox>  NS_E2E_STORAGE_STATE=auth.json
npm run test:e2e
```

`auth.json` holds a session cookie. Keep it out of git; it is already ignored.

# Deployment (Sandbox)

Deploy only to an authorized Sandbox. Nothing in this repository deploys automatically, and the CI workflow has no deploy step.

## Prerequisites in the account

- Dynamic FCP is installed. The framework loads these files at runtime; they are listed as file dependencies in `src/manifest.xml`:
  - `/SuiteScripts/SD_DynamicFCP/lib/*.js`
  - `/SuiteScripts/SD_DynamicFCP/client/js/calendar_resolver.js`
- Features: Server SuiteScript, Custom Records, Manufacturing Routing.
- No existing object uses the ids `customscript_sd_dfcpt_*`, `customrecord_sd_dfcpt_*` or `custrecord_sd_dfcpt_*`. The repository and the FCP repository were checked; check the account before the first deploy with `suitecloud object:list --type customrecordtype`.

## Objects

| Object | Purpose |
|---|---|
| `customscript_sd_dfcpt_rl_controller` / `customdeploy_sd_dfcpt_rl_controller` | RESTlet. Audience: Administrator. Status RELEASED. |
| `customscript_sd_dfcpt_ss_runner` | Scheduled runner. Deployments `customdeploy_sd_dfcpt_ss_runner` and `_ss_runner_2` (both NOTSCHEDULED, used through N/task), plus `customdeploy_sd_dfcpt_ss_retention` (daily recurrence defined; set it to SCHEDULED to enable the retention purge). |
| `customscript_sd_dfcpt_mr_runner` | Map/Reduce runner. Deployments `customdeploy_sd_dfcpt_mr_runner` and `_mr_runner_2`. |
| `customrecord_sd_dfcpt_exec` / `_result` / `_baseline` | Execution history, results and approved baselines (technical data only). |

The controller queues workers without a `deploymentId`, so NetSuite picks a free deployment; that is why each worker has two.

## Steps

```bash
cd TESTER-FCP
suitecloud account:setup              # browser-based auth to the Sandbox (once)
suitecloud project:validate --server  # validation against the account
suitecloud project:deploy             # Sandbox only
```

After deploying:

1. Open the RESTlet deployment and review the parameters (CONFIGURATION.md). Keep `Allow Sandbox writes` off until needed.
2. To give a non-administrator role access:
   - add the role to the deployment audience;
   - add its internal id or script id to `custscript_sd_dfcpt_roles`;
   - grant it permissions on the three framework records (Full) and on the FCP records it reads: planning record, work orders, manufacturing operation tasks, work centers, work calendars (View);
   - include Scheduled/Map/Reduce script deployment status if it should queue runs.
3. Run `npm run test:health` from `external/`.
4. Optional: set `customdeploy_sd_dfcpt_ss_retention` to SCHEDULED.

## Production

This is not recommended. If an administrator decides to allow diagnostics:

- deploy the same objects;
- keep `Allow Sandbox writes` off (writes are refused in Production regardless);
- set `Allow Production read-only diagnostics` explicitly.

Without that parameter every action answers `PRODUCTION_DISABLED`.

## Rollback

Undeploy the RESTlet deployment, or set it to inactive. The framework records hold only test output and can be deleted. No FCP object is changed by this project.

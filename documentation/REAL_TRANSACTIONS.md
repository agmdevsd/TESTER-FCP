# REAL_TRANSACTION mode

Tests in this mode **change real records** of the account: planning records through the planner's own `commit_changes`, work order completions through NetSuite's transform, and downtime on work centers. Use it to check that FCP behaves correctly on real transactions, end to end.

The other modes are unchanged: READ_ONLY stays the default and never writes.

## 1. Enable it (deployment of `customscript_sd_dfcpt_rl_controller`)

| Parameter | Sandbox | Production |
|---|---|---|
| Allow REAL_TRANSACTION (Sandbox) `custscript_sd_dfcpt_allow_real` | ✔ | – |
| Allow Production read-only diagnostics `custscript_sd_dfcpt_allow_prod` | – | ✔ |
| Allow REAL_TRANSACTION in Production `custscript_sd_dfcpt_allow_real_prod` | – | ✔ |
| Real-transaction roles `custscript_sd_dfcpt_real_roles` | role id(s) | role id(s) |
| Persist results `custscript_sd_dfcpt_persist` | ✔ | ✔ |

Then add the allow-list to **Settings (JSON)**:

```json
{
  "realTransaction": {
    "workOrderIds": ["1234"],
    "workCenterIds": ["56"],
    "completionWaitSeconds": 180,
    "pollSeconds": 10,
    "maxShiftMinutes": 1440
  }
}
```

The role that runs the tests needs, besides the RESTlet: edit on the planning record (`customrecord_sd_dfcp_plan_record`), access to the planner Suitelet, create/delete Work Order Completion, view work orders and manufacturing operation tasks, and view the SDR Manufacturing Machine record (FCP-RTX-002 evidence).

## 2. Run a test

```json
{
  "action": "runTest",
  "testId": "FCP-RTX-010",
  "mode": "REAL_TRANSACTION",
  "confirmWrite": true,
  "writeReason": "Check planning status after a partial completion",
  "restore": true,
  "targets": { "workOrderId": "1234", "operationSequence": "10", "completedQuantity": 1 }
}
```

The response is `QUEUED` with an `executionId`. Poll `getExecutionStatus`, then read `getExecutionResults` with `compact=false`.

`runModule` with `module: REAL_TRANSACTIONS` runs all six; each one needs its own targets in the same `targets` object, and a test whose targets are missing is BLOCKED (nothing changed). Read-only suites (`WORK_ORDERS`, `DATA_INTEGRITY`, …) also run in this mode.

## 3. Scenarios

| Test | Targets | What it changes | Expected (independent oracle) | Restore |
|---|---|---|---|---|
| FCP-RTX-001 | `planningRecordId`, `shiftMinutes` (60) | Start/end of the planning record via `commit_changes` | Start/end = original instant + shift | Commits original dates, verifies them |
| FCP-RTX-002 | `planningRecordId`, `machineId`, `toolId` | Machine / tool of the planning record via `commit_changes` | Saved machine and tool = sent; evidence: tool mounted on machine? | Commits original machine/tool |
| FCP-RTX-010 | `workOrderId`, `operationSequence`, `completedQuantity` (1), `binId`? | Creates a partial Work Order Completion | Operation completed qty +N; planning status = In Progress (from NetSuite quantities); no duplicate planning records | Deletes the completion, puts planning statuses back |
| FCP-RTX-011 | `workOrderId`, `operationSequence`, `binId`? | Completes the remaining quantity of that operation | Planning status = Completed | Same |
| FCP-RTX-012 | `workOrderId`, `invalidOperationSequence` | Tries a completion on a step not on the routing | NetSuite rejects it; nothing created; planning unchanged | Only if NetSuite accepted it |
| FCP-RTX-020 | `workCenterId`, `downtimeStart`, `downtimeHours` (1) | Creates downtime via `commit_changes` (isNewDowntime) | Same wall clock start/end, hours, name, priority = max + 1 | Deletes it via `commit_changes` (isDeletedDowntime) |

The planner and the framework send dates as wall clock in the **user's time zone preference**; `downtimeStart` is given the same way.

## 4. Restore and leftovers

- `restore: true` (default): after each test, even a failed one, its changes are undone newest first and each undo is verified.
- `restore: false`: the changes stay; the result lists them as `KEPT`.
- What cannot be undone is reported, never hidden: `restore.leftovers` in the result, plus the reason text. Typical case: NetSuite refuses to delete a completion (later transactions, closed period) → `NOT_RESTORABLE`.
- Side effects outside the planning record that FCP itself performs (gap/lag sync of the work order after a commit, the delayed planning sync after a completion) are not reversed separately; they are re-run by the restore commit or by NetSuite's own completion deletion.

## 5. Safety

- No request parameter alone enables a write: switch + role + confirmation + allow-list are all required.
- Only allow-listed work orders and work centers are touched; the test is BLOCKED otherwise.
- REAL_TRANSACTION runs alone (no concurrent execution) and always asynchronously.
- Every change is audited in the execution log of the Scheduled Script with user, role, reason, before/after.
- In Production, use dedicated records agreed with the business, preferably with `restore: true`.

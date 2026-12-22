/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * REAL_TRANSACTION suite: tests that change REAL records of the account.
 *
 * Every test here:
 *  - runs only in mode REAL_TRANSACTION (dfcpt_security: server switch
 *    custscript_sd_dfcpt_allow_real / _allow_real_prod, real-transaction role,
 *    confirmWrite + writeReason, targets in the request);
 *  - changes only records named in the request `targets` that are ALSO on the
 *    server allow-list settings.realTransaction (work orders, work centers);
 *  - writes through the same paths as users: the planner Suitelet action
 *    commit_changes (lib/planner_commit_processor.js) and NetSuite's
 *    work order -> work order completion transform;
 *  - computes its expected values independently of the FCP code (epoch
 *    arithmetic, NetSuite operation task quantities, searches done before the
 *    change);
 *  - registers a restorer for each change. With restore=true (default) the
 *    runner undoes the changes after the test and verifies them; anything that
 *    cannot be undone is reported as a leftover. With restore=false the
 *    changes stay (outcome KEPT).
 *
 * Module REAL_TRANSACTIONS; each test is tagged with the functional area it
 * covers: COMMIT (planning changes), TOOL_ASSIGNMENT (machine/tool),
 * WO_COMPLETION and PLANNING_RECORDS (downtime).
 */
define(['./dfcpt_live_data'], function (Live) {
    var MODULE = 'REAL_TRANSACTIONS';
    var MODES = ['REAL_TRANSACTION'];
    var WOC = 'workordercompletion';
    var WO = 'workorder';
    var OPTASK = 'manufacturingoperationtask';
    var MACHINE = 'customrecord_sd_res_machine';
    var MACHINE_PROFILES = 'custrecord_sd_res_machine_profiles';
    var MINUTE = 60000;

    // Planning status of a record whose operation task has this NetSuite status (sd_dfcp_ue_wo_planning statusTable, BR-PLN-006).
    var STATUS_TEXT = { COMPLETE: 'Completed', PROGRESS: 'In Progress', START: 'In Progress', NOTSTART: 'Not Started' };

    function num(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }
    function str(v) { return v === null || v === undefined ? '' : String(v); }
    function time(d) { return d instanceof Date ? d.getTime() : null; }
    function multi(v) { return (Array.isArray(v) ? v : (v === null || v === undefined || v === '' ? [] : String(v).split(/\u0005|,/))).map(String).filter(Boolean); }

    function blocked(reason) { return { blocked: reason }; }

    function commitResult(res, taskId) {
        var json = res && res.json;
        var rows = (json && json.results) || [];
        var row = null;
        for (var i = 0; i < rows.length; i++) if (String(rows[i].taskId) === String(taskId)) { row = rows[i]; break; }
        return { http: res && res.code, success: !!(json && json.success === true), row: row, error: json && (json.error || json.message) || null,
            lagSyncErrors: json && json.lagSyncErrors || null };
    }

    function safeCommit(rt, changes, label) {
        try { return { res: rt.commit(changes, label) }; } catch (e) {
            if (e.name === 'DFCPT_API_UNAVAILABLE') return { blocked: e.message };
            throw e;
        }
    }

    /** Restorer for planning values changed through commit_changes: commits the original values back and verifies them. */
    function restoreByCommit(rt, id, changes, verify) {
        return function () {
            var back = rt.commit([{ taskId: id, changes: changes }], 'restore ' + id);
            var c = commitResult(back, id);
            if (!c.success) return { outcome: 'RESTORE_FAILED', reason: 'commit_changes rejected the restore: ' + str(c.error || (c.row && c.row.error)).slice(0, 300) };
            var problem = verify(rt.snapshotPlanning(id));
            return problem ? { outcome: 'RESTORE_FAILED', reason: problem } : { outcome: 'RESTORED' };
        };
    }

    // ---------------------------------------------------------------- planning (commit_changes)

    function planningTarget(ctx) {
        var rt = ctx.real;
        var id = rt.requireTarget('planningRecordId');
        var snap = rt.allowedPlanningRecord(id);
        if (!snap.wo) throw Object.assign(new Error('Planning record ' + id + ' has no work order: use FCP-RTX-020 for downtime.'), { name: 'DFCPT_BLOCKED_TARGET', details: { planningRecordId: String(id) } });
        return snap;
    }

    function moveDates(ctx) {
        var rt = ctx.real;
        var snap = planningTarget(ctx);
        var shift = rt.targets.shiftMinutes !== undefined ? parseInt(rt.targets.shiftMinutes, 10) : 60;
        var maxShift = (ctx.config.settings.realTransaction || {}).maxShiftMinutes || 1440;
        if (Math.abs(shift) > maxShift) return blocked('shiftMinutes ' + shift + ' exceeds settings.realTransaction.maxShiftMinutes (' + maxShift + ').');
        if (snap.locked === true || snap.locked === 'T') return blocked('Planning record ' + snap.id + ' is locked; the planner does not move locked tasks (BR-OPT-003).');
        if (!(snap.start instanceof Date) || !(snap.end instanceof Date)) return blocked('Planning record ' + snap.id + ' has no start/end date to move.');

        var tz = rt.userTimeZone();
        var expectedStart = snap.start.getTime() + shift * MINUTE;
        var expectedEnd = snap.end.getTime() + shift * MINUTE;
        var change = { taskId: snap.id, changes: { startDate: rt.toWallClock(new Date(expectedStart), tz), endDate: rt.toWallClock(new Date(expectedEnd), tz) } };
        var sent = safeCommit(rt, [change], 'move dates');
        if (sent.blocked) return blocked(sent.blocked);
        var c = commitResult(sent.res, snap.id);
        rt.recordChange({ type: Live.PLAN, id: snap.id, action: 'MOVE', before: { start: snap.start, end: snap.end }, after: { start: new Date(expectedStart), end: new Date(expectedEnd) } });
        var origStart = rt.toWallClock(snap.start, tz), origEnd = rt.toWallClock(snap.end, tz);
        rt.onRestore({ type: Live.PLAN, id: snap.id, field: 'start/end' }, restoreByCommit(rt, snap.id, { startDate: origStart, endDate: origEnd }, function (now) {
            var ds = Math.abs(time(now.start) - snap.start.getTime()), de = Math.abs(time(now.end) - snap.end.getTime());
            return ds < MINUTE && de < MINUTE ? null : 'Dates after restore differ from the originals by ' + Math.round(ds / MINUTE) + '/' + Math.round(de / MINUTE) + ' minutes.';
        }));
        var after = rt.snapshotPlanning(snap.id);
        return { id: snap.id, workOrderId: str(snap.wo), taskId: str(snap.task), tz: tz, shift: shift, commit: c,
            before: { start: snap.start.toISOString(), end: snap.end.toISOString() },
            expected: { start: new Date(expectedStart).toISOString(), end: new Date(expectedEnd).toISOString() },
            actual: { start: after.start instanceof Date ? after.start.toISOString() : null, end: after.end instanceof Date ? after.end.toISOString() : null },
            deltaMs: { start: time(after.start) === null ? null : time(after.start) - expectedStart, end: time(after.end) === null ? null : time(after.end) - expectedEnd },
            sent: change.changes };
    }

    function mountedProfiles(rt, machineId) {
        try {
            var m = rt.record.load({ type: MACHINE, id: machineId });
            return { ok: true, ids: multi(m.getValue(MACHINE_PROFILES)) };
        } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 300) }; }
    }

    function assignMachineTool(ctx) {
        var rt = ctx.real;
        var snap = planningTarget(ctx);
        var machineId = rt.targets.machineId !== undefined ? str(rt.targets.machineId) : null;
        var toolId = rt.targets.toolId !== undefined ? str(rt.targets.toolId) : null;
        if (!machineId && !toolId) return blocked('Give targets.machineId and/or targets.toolId.');
        var changes = {};
        if (machineId) changes.assignedMachineIds = [machineId];
        if (toolId) changes.assignedToolId = toolId;
        var sent = safeCommit(rt, [{ taskId: snap.id, changes: changes }], 'assign machine/tool');
        if (sent.blocked) return blocked(sent.blocked);
        var c = commitResult(sent.res, snap.id);
        rt.recordChange({ type: Live.PLAN, id: snap.id, action: 'ASSIGN', before: { machine: snap.machine, tool: snap.tool }, after: changes });
        var orig = {};
        if (machineId) orig.assignedMachineIds = multi(snap.machine).slice(0, 1);
        if (toolId) orig.assignedToolId = str(snap.tool);
        rt.onRestore({ type: Live.PLAN, id: snap.id, field: 'machine/tool' }, restoreByCommit(rt, snap.id, orig, function (now) {
            if (machineId && multi(now.machine).join(',') !== multi(snap.machine).slice(0, 1).join(',')) return 'Machine after restore: ' + multi(now.machine).join(',') + ', original: ' + multi(snap.machine).join(',');
            if (toolId && str(now.tool) !== str(snap.tool)) return 'Tool after restore: ' + str(now.tool) + ', original: ' + str(snap.tool);
            return null;
        }));
        var after = rt.snapshotPlanning(snap.id);
        var mounted = machineId ? mountedProfiles(rt, machineId) : null;
        return { id: snap.id, machineId: machineId, toolId: toolId, commit: c,
            before: { machine: multi(snap.machine), tool: str(snap.tool) }, after: { machine: multi(after.machine), tool: str(after.tool) },
            toolMountedOnMachine: mounted && mounted.ok && toolId ? mounted.ids.indexOf(toolId) !== -1 : null, mounted: mounted };
    }

    // ---------------------------------------------------------------- work order completion

    function operationTasks(ctx, woId) {
        var out = [];
        ctx.fcp.searchAll({ type: OPTASK, filters: [['workorder', 'anyof', woId]], columns: ['internalid', 'sequence', 'status', 'name'] }, function (r) {
            out.push({ id: String(r.getValue('internalid') || r.id), sequence: num(r.getValue('sequence')), statusId: String(r.getValue('status') || '').trim().toUpperCase(),
                statusText: r.getText('status') || '', name: r.getValue('name') });
            return null;
        }, 200);
        return out;
    }

    function operationQuantities(rt, taskId) {
        try {
            var t = rt.record.load({ type: OPTASK, id: taskId });
            return { input: num(t.getValue('inputquantity')), completed: num(t.getValue('completedquantity')), status: str(t.getValue('status')).toUpperCase() };
        } catch (e) { return { error: String(e.message || e).slice(0, 300) }; }
    }

    function planningOfWorkOrder(ctx, woId) {
        var out = [];
        ctx.fcp.searchAll({ type: Live.PLAN, filters: [[Live.F.wo, 'anyof', woId]], columns: ['internalid', Live.F.task, Live.F.status, Live.F.start, Live.F.end] }, function (r) {
            out.push({ id: String(r.getValue('internalid') || r.id), taskId: str(r.getValue(Live.F.task)), statusId: str(r.getValue(Live.F.status)),
                statusText: r.getText(Live.F.status) || '', startRaw: r.getValue(Live.F.start), endRaw: r.getValue(Live.F.end) });
            return null;
        }, 500);
        return out;
    }

    function completionIds(ctx, woId) {
        var ids = [];
        ctx.fcp.searchAll({ type: WOC, filters: [['createdfrom', 'anyof', woId], 'and', ['mainline', 'is', 'T']], columns: ['internalid'] }, function (r) {
            ids.push(String(r.getValue('internalid') || r.id));
            return null;
        }, 500);
        return ids;
    }

    /** Picks the select option of startoperation/endoperation that stands for an operation sequence (value or text). */
    function setOperation(rec, fieldId, sequence) {
        var wanted = String(sequence);
        var options = [];
        try { options = rec.getField({ fieldId: fieldId }).getSelectOptions() || []; } catch (e) { options = []; }
        for (var i = 0; i < options.length; i++) {
            if (String(options[i].value) === wanted || String(options[i].text).trim() === wanted) {
                rec.setValue({ fieldId: fieldId, value: options[i].value });
                return { value: String(options[i].value), text: String(options[i].text), options: options.length };
            }
        }
        // No list to match against (or no match): let NetSuite validate the raw value.
        rec.setValue({ fieldId: fieldId, value: wanted });
        return { value: wanted, text: null, options: options.length };
    }

    function createCompletion(rt, woId, sequence, quantity, binId) {
        var woc = rt.record.transform({ fromType: WO, fromId: woId, toType: WOC, isDynamic: true });
        var startOp = setOperation(woc, 'startoperation', sequence);
        var endOp = setOperation(woc, 'endoperation', sequence);
        woc.setValue({ fieldId: 'completedquantity', value: quantity });
        var inventory = null;
        if (binId) {
            var detail = woc.getSubrecord({ fieldId: 'inventorydetail' });
            detail.selectNewLine({ sublistId: 'inventoryassignment' });
            detail.setCurrentSublistValue({ sublistId: 'inventoryassignment', fieldId: 'binnumber', value: binId });
            detail.setCurrentSublistValue({ sublistId: 'inventoryassignment', fieldId: 'quantity', value: quantity });
            detail.commitLine({ sublistId: 'inventoryassignment' });
            inventory = { binId: String(binId), quantity: quantity };
        }
        var id = woc.save({ enableSourcing: true, ignoreMandatoryFields: false });
        return { id: String(id), startOperation: startOp, endOperation: endOp, inventory: inventory };
    }

    /** Restorer of a completion: delete it (NetSuite reverses its quantities), then put the WO's planning values back. */
    function restoreCompletion(rt, ctx, wocId, woId, planningBefore) {
        return function () {
            try { rt.record['delete']({ type: WOC, id: wocId }); } catch (e) {
                return { outcome: 'NOT_RESTORABLE', reason: 'NetSuite did not delete work order completion ' + wocId + ': ' + String(e.message || e).slice(0, 300) +
                    ' The completion and its inventory/WIP effects stay in the account.', details: { recordType: WOC, id: wocId } };
            }
            var fixed = [], failed = [];
            var nowRows = planningOfWorkOrder(ctx, woId);
            var byId = {};
            nowRows.forEach(function (r) { byId[r.id] = r; });
            planningBefore.forEach(function (b) {
                var n = byId[b.id];
                if (!n || n.statusId === b.statusId) return;
                try {
                    rt.record.submitFields({ type: Live.PLAN, id: b.id, values: { custrecord_sd_dfcp_plan_status: b.statusId || '' } });
                    fixed.push({ id: b.id, status: b.statusText });
                } catch (e) { failed.push({ id: b.id, error: String(e.message || e).slice(0, 200) }); }
            });
            if (failed.length) return { outcome: 'RESTORE_FAILED', reason: 'Completion deleted; ' + failed.length + ' planning status(es) could not be put back.', details: { failed: failed, fixed: fixed } };
            return { outcome: 'RESTORED', details: { deletedCompletion: wocId, planningStatusesRestored: fixed } };
        };
    }

    function completionScenario(ctx, full) {
        var rt = ctx.real;
        var woId = str(rt.requireTarget('workOrderId'));
        rt.assertWorkOrderAllowed(woId);
        var sequence = num(rt.requireTarget('operationSequence'));
        var ops = operationTasks(ctx, woId);
        var op = null;
        ops.forEach(function (o) { if (o.sequence === sequence) op = o; });
        if (!op) return blocked('Work order ' + woId + ' has no operation with sequence ' + sequence + '.');
        var qBefore = operationQuantities(rt, op.id);
        if (qBefore.error || qBefore.input === null) return blocked('Operation task ' + op.id + ' quantities cannot be read: ' + (qBefore.error || 'inputquantity is empty'));
        var remaining = qBefore.input - (qBefore.completed || 0);
        if (remaining <= 0) return blocked('Operation ' + sequence + ' of work order ' + woId + ' is already fully completed.');
        var qty = full ? remaining : (rt.targets.completedQuantity !== undefined ? num(rt.targets.completedQuantity) : 1);
        if (!full && qty >= remaining) return blocked('completedQuantity ' + qty + ' would complete the operation (remaining ' + remaining + '); use FCP-RTX-011 for a full completion.');

        var planningBefore = planningOfWorkOrder(ctx, woId);
        var wocBefore = completionIds(ctx, woId);
        var created;
        try { created = createCompletion(rt, woId, sequence, qty, rt.targets.binId); } catch (e) {
            return { rejected: { name: e.name, message: String(e.message || e).slice(0, 500) }, woId: woId, sequence: sequence, qty: qty };
        }
        rt.recordChange({ type: WOC, id: created.id, action: 'CREATE', createdFrom: woId, operation: sequence, quantity: qty, inventory: created.inventory });
        rt.onRestore({ type: WOC, id: created.id, workOrderId: woId }, restoreCompletion(rt, ctx, created.id, woId, planningBefore));

        // Independent oracle: NetSuite's own operation quantities after the save.
        var qAfter = operationQuantities(rt, op.id);
        var expectedText = qAfter.completed !== null && qAfter.input !== null && qAfter.completed >= qAfter.input ? 'Completed' : 'In Progress';
        var wait = rt.waitFor(function () {
            var rows = planningOfWorkOrder(ctx, woId).filter(function (r) { return r.taskId === op.id; });
            return rows.length && rows.every(function (r) { return r.statusText === expectedText; }) ? rows : null;
        });
        var planningAfter = planningOfWorkOrder(ctx, woId);
        var opAfter = operationTasks(ctx, woId).filter(function (o) { return o.id === op.id; })[0] || null;
        return { woId: woId, sequence: sequence, operationTaskId: op.id, qty: qty, created: created, quantities: { before: qBefore, after: qAfter },
            expectedText: expectedText, wait: { ok: wait.ok, waitedMs: wait.waitedMs, polls: wait.polls, stoppedBy: wait.stoppedBy || null },
            opStatusAfter: opAfter ? { id: opAfter.statusId, text: opAfter.statusText } : null,
            planningForOp: planningAfter.filter(function (r) { return r.taskId === op.id; }),
            planningTaskIds: planningAfter.map(function (r) { return r.taskId; }).filter(Boolean),
            newCompletions: completionIds(ctx, woId).filter(function (id) { return wocBefore.indexOf(id) === -1; }) };
    }

    function validateCompletion(out, ctx) {
        if (out.blocked) return { status: 'BLOCKED', reason: out.blocked };
        var a = ctx.assert;
        a.assertTrue(!out.rejected, 'NetSuite accepted the work order completion' + (out.rejected ? ': ' + out.rejected.name + ' ' + out.rejected.message : ''));
        if (out.rejected) return { expected: { saved: true }, actual: { rejected: out.rejected } };
        a.assertEqual(out.newCompletions.length, 1, 'Exactly one completion was created for the work order');
        a.assertWithinTolerance(out.quantities.after.completed, (out.quantities.before.completed || 0) + out.qty, 0.0001, 'Operation completed quantity increased by the completed quantity');
        a.assertTrue(out.wait.ok, 'Planning record(s) of operation ' + out.sequence + ' reached "' + out.expectedText + '" within the wait (' + Math.round(out.wait.waitedMs / 1000) + ' s)');
        a.assertArrayLength(out.planningForOp, 1, 'One planning record for the operation task (no duplicates)');
        a.assertNoDuplicates(out.planningTaskIds, 'No operation task has two planning records after the completion');
        if (out.opStatusAfter && STATUS_TEXT[out.opStatusAfter.id]) {
            a.assertEqual(STATUS_TEXT[out.opStatusAfter.id], out.expectedText, 'Operation task status agrees with its quantities');
        }
        return {
            expected: { planningStatus: out.expectedText, completed: (out.quantities.before.completed || 0) + out.qty },
            actual: { planningStatus: out.planningForOp.map(function (r) { return r.statusText; }), completed: out.quantities.after.completed, operationStatus: out.opStatusAfter },
            evidence: [{ recordType: WOC, id: out.created.id, workOrderId: out.woId, operation: out.sequence, quantity: out.qty, startOperation: out.created.startOperation },
                { wait: out.wait }]
        };
    }

    // ---------------------------------------------------------------- downtime

    function maxPriority(ctx, wcId) {
        var S = ctx.fcp.search;
        var rows = ctx.fcp.searchFirst({ type: Live.PLAN, filters: [[Live.F.wc, 'anyof', wcId]],
            columns: [S.createColumn({ name: Live.F.priority, summary: S.Summary.MAX })] }, 1);
        if (!rows.length) return 0;
        var v = parseFloat(rows[0].getValue({ name: Live.F.priority, summary: S.Summary.MAX }));
        return isNaN(v) ? 0 : v;
    }

    function parseWall(s) {
        var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(s || ''));
        if (!m) return null;
        return { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +(m[6] || 0) };
    }

    /** Wall clock + hours, by calendar arithmetic on the wall clock itself (the planner sends end = start + duration). */
    function addHoursWall(wall, hours) {
        var p = parseWall(wall);
        var d = new Date(Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) + Math.round(hours * 60) * MINUTE);
        function z(n) { return (n < 10 ? '0' : '') + n; }
        return d.getUTCFullYear() + '-' + z(d.getUTCMonth() + 1) + '-' + z(d.getUTCDate()) + 'T' + z(d.getUTCHours()) + ':' + z(d.getUTCMinutes()) + ':' + z(d.getUTCSeconds());
    }

    function downtimeScenario(ctx) {
        var rt = ctx.real;
        var wc = str(rt.requireTarget('workCenterId'));
        rt.assertWorkCenterAllowed(wc);
        var startWall = String(rt.requireTarget('downtimeStart'));
        if (startWall.length === 16) startWall += ':00';
        var hours = rt.targets.downtimeHours !== undefined ? num(rt.targets.downtimeHours) : 1;
        var endWall = addHoursWall(startWall, hours);
        var reason = 'FCPTEST ' + ctx.executionId;
        var before = maxPriority(ctx, wc);
        var tempId = 'downtime_' + ctx.executionId;
        var sent = safeCommit(rt, [{ taskId: tempId, isNewDowntime: true, changes: { workCenterId: wc, startDate: startWall, endDate: endWall,
            downtimeDuration: Math.round(hours * 60), downtimeReason: reason } }], 'create downtime');
        if (sent.blocked) return blocked(sent.blocked);
        var c = commitResult(sent.res, tempId);
        var savedId = c.row && c.row.savedId ? String(c.row.savedId) : null;
        if (savedId) {
            rt.recordChange({ type: Live.PLAN, id: savedId, action: 'CREATE_DOWNTIME', workCenterId: wc, start: startWall, end: endWall });
            rt.onRestore({ type: Live.PLAN, id: savedId, kind: 'downtime' }, function () {
                var back = rt.commit([{ taskId: savedId, isDeletedDowntime: true, changes: {} }], 'delete downtime ' + savedId);
                var d = commitResult(back, savedId);
                var exists = ctx.fcp.recordExists(Live.PLAN, savedId);
                if (exists) return { outcome: 'RESTORE_FAILED', reason: 'Downtime ' + savedId + ' still exists after commit isDeletedDowntime: ' + str(d.error || (d.row && d.row.error)).slice(0, 300) };
                return { outcome: 'RESTORED', details: { deleted: savedId } };
            });
        }
        var tz = rt.userTimeZone();
        var saved = savedId ? rt.snapshotPlanning(savedId) : null;
        return { wc: wc, tz: tz, commit: c, savedId: savedId, maxBefore: before, hours: hours, reason: reason,
            expected: { start: startWall, end: endWall, name: 'Downtime - ' + reason, priority: before + 1, expectedHours: Math.round(hours * 60) / 60 },
            actual: saved ? { start: saved.start instanceof Date ? rt.toWallClock(saved.start, tz) : null, end: saved.end instanceof Date ? rt.toWallClock(saved.end, tz) : null,
                name: saved.name, priority: num(saved.priority), expectedHours: num(saved.expected), workCenterId: str(saved.wc), workOrderId: str(saved.wo) } : null };
    }

    var tests = [
        {
            id: 'FCP-RTX-001', module: MODULE, tags: ['COMMIT'], priority: 'CRITICAL', type: ['INTEGRATION', 'REGRESSION'], executionContext: 'SERVER',
            readOnly: false, requiresTestData: true, allowedModes: MODES,
            name: 'Real commit: move a planning record and persist its dates',
            description: 'Moves targets.planningRecordId by targets.shiftMinutes (default 60) through the planner Suitelet action commit_changes, sending the wall clock in the user time zone like the planner page. Expected start/end = original epoch + shift. Restorer commits the original dates back and checks them.',
            requiredTargets: ['planningRecordId'], optionalTargets: ['shiftMinutes'],
            sourceRefs: [{ file: 'sd_dfcp_sl_planner.js', function: 'commitPlanningChanges' }, { file: 'lib/planner_commit_processor.js', function: 'applyChanges' }],
            businessRules: ['BR-COM-001', 'BR-COM-004', 'BR-RTX-001', 'BR-RTX-002'],
            diagnosticHints: { possibleCause: 'A difference that is a whole number of hours points to the time zone conversion (clientDateToUtc / user TIMEZONE preference). commit success=false: see commit.error / lagSyncErrors.' },
            estimatedUnits: 120,
            execute: moveDates,
            validate: function (out, ctx) {
                if (out.blocked) return { status: 'BLOCKED', reason: out.blocked };
                var a = ctx.assert;
                a.assertTrue(out.commit.success, 'commit_changes reported success' + (out.commit.error ? ': ' + out.commit.error : ''));
                a.assertNotNull(out.commit.row, 'commit_changes returned a result for the planning record');
                a.assertWithinTolerance(out.deltaMs.start, 0, MINUTE - 1, 'Saved start = original start + shift');
                a.assertWithinTolerance(out.deltaMs.end, 0, MINUTE - 1, 'Saved end = original end + shift');
                var row = out.commit.row || {};
                return { expected: out.expected, actual: out.actual,
                    evidence: [{ recordType: Live.PLAN, id: out.id, workOrderId: out.workOrderId, timeZone: out.tz, sent: out.sent },
                        { operationTask: out.taskId, operationTaskSkipped: row.operationTaskSkipped === undefined ? null : row.operationTaskSkipped,
                            operationTaskSkipReason: row.operationTaskSkipReason || null, note: 'BR-RTX-002: the commit processor builds the operation task update but does not save it.' }] };
            }
        },
        {
            id: 'FCP-RTX-002', module: MODULE, tags: ['TOOL_ASSIGNMENT'], priority: 'HIGH', type: ['INTEGRATION', 'REGRESSION'], executionContext: 'SERVER',
            readOnly: false, requiresTestData: true, allowedModes: MODES,
            name: 'Real commit: assign machine and tool to a planning record',
            description: 'Sends assignedMachineIds=[targets.machineId] and/or assignedToolId=targets.toolId through commit_changes and reads the planning record back (custrecord_sd_dfcp_plan_mach / _profile). Reports whether the tool is mounted on the machine (BR-TOOL-002). Restorer commits the original machine/tool.',
            requiredTargets: ['planningRecordId'], optionalTargets: ['machineId', 'toolId'],
            sourceRefs: [{ file: 'lib/planner_commit_processor.js', function: 'applyChanges' }, { file: 'client/js/modals.js', function: 'refreshModalToolAssignments' }],
            businessRules: ['BR-TOOL-002', 'BR-RTX-001'],
            estimatedUnits: 120,
            execute: assignMachineTool,
            validate: function (out, ctx) {
                if (out.blocked) return { status: 'BLOCKED', reason: out.blocked };
                var a = ctx.assert;
                a.assertTrue(out.commit.success, 'commit_changes reported success' + (out.commit.error ? ': ' + out.commit.error : ''));
                if (out.machineId) a.assertDeepEqual(out.after.machine, [out.machineId], 'Machine saved on the planning record');
                if (out.toolId) a.assertEqual(out.after.tool, out.toolId, 'Tool saved on the planning record');
                return { expected: { machine: out.machineId, tool: out.toolId }, actual: out.after,
                    evidence: [{ recordType: Live.PLAN, id: out.id, before: out.before },
                        { toolMountedOnMachine: out.toolMountedOnMachine, mountedProfiles: out.mounted }] };
            }
        },
        {
            id: 'FCP-RTX-010', module: MODULE, tags: ['WO_COMPLETION'], priority: 'CRITICAL', type: ['INTEGRATION', 'REGRESSION'], executionContext: 'SERVER',
            readOnly: false, requiresTestData: true, allowedModes: MODES,
            name: 'Real partial work order completion updates the planning status to In Progress',
            description: 'Transforms targets.workOrderId into a work order completion for operation targets.operationSequence with targets.completedQuantity (default 1, less than the remaining quantity), optional bin targets.binId. Expected planning status comes from NetSuite\'s own operation quantities after the save. Waits for the delayed planning sync (customscript_sd_dfcp_ss_plan_delayed). Restorer deletes the completion and puts the planning statuses back.',
            requiredTargets: ['workOrderId', 'operationSequence'], optionalTargets: ['completedQuantity', 'binId'],
            sourceRefs: [{ file: 'sd_dfcp_ue_wo_planning.js', function: 'afterSubmit' }, { file: 'sd_dfcp_ue_wo_planning.js', function: 'syncExistingPlanningRecords' }],
            businessRules: ['BR-WOC-001', 'BR-PLN-006', 'BR-RTX-003'],
            diagnosticHints: { possibleCause: 'Status not reached: customscript_sd_dfcp_ss_plan_delayed did not run within settings.realTransaction.completionWaitSeconds (queue busy, deployment not released) or the status mapping did not apply. Rejected: see the NetSuite error (STEP_NOT_ON_ROUTING, BIN_NOT_ASSOCIATED_WITH_ITEM, inventory detail).' },
            estimatedUnits: 400,
            execute: function (ctx) { return completionScenario(ctx, false); },
            validate: validateCompletion
        },
        {
            id: 'FCP-RTX-011', module: MODULE, tags: ['WO_COMPLETION'], priority: 'CRITICAL', type: ['INTEGRATION', 'REGRESSION'], executionContext: 'SERVER',
            readOnly: false, requiresTestData: true, allowedModes: MODES,
            name: 'Real full completion of an operation updates the planning status to Completed',
            description: 'Completes the remaining quantity of operation targets.operationSequence of targets.workOrderId (input quantity - completed quantity, read from the operation task) and expects the planning record of that operation to become Completed. Restorer deletes the completion.',
            requiredTargets: ['workOrderId', 'operationSequence'], optionalTargets: ['binId'],
            sourceRefs: [{ file: 'sd_dfcp_ue_wo_planning.js', function: 'afterSubmit' }],
            businessRules: ['BR-WOC-001', 'BR-PLN-006', 'BR-RTX-003'],
            estimatedUnits: 400,
            execute: function (ctx) { return completionScenario(ctx, true); },
            validate: validateCompletion
        },
        {
            id: 'FCP-RTX-012', module: MODULE, tags: ['WO_COMPLETION'], priority: 'HIGH', type: ['INTEGRATION', 'BUSINESS_RULE'], executionContext: 'SERVER',
            readOnly: false, requiresTestData: true, allowedModes: MODES,
            name: 'Completion on an operation that is not on the routing is rejected and changes nothing',
            description: 'Tries a completion of targets.workOrderId for targets.invalidOperationSequence (a sequence that is not on its routing). NetSuite must reject it; no completion is created and the planning records of the work order keep their status. The NetSuite error code is evidence (STEP_NOT_ON_ROUTING was seen historically) but no specific code is asserted.',
            requiredTargets: ['workOrderId', 'invalidOperationSequence'],
            sourceRefs: [{ file: 'sd_dfcp_ue_wo_planning.js', function: 'afterSubmit' }],
            businessRules: ['BR-RTX-003'],
            estimatedUnits: 150,
            execute: function (ctx) {
                var rt = ctx.real;
                var woId = str(rt.requireTarget('workOrderId'));
                rt.assertWorkOrderAllowed(woId);
                var seq = num(rt.requireTarget('invalidOperationSequence'));
                var onRouting = operationTasks(ctx, woId).some(function (o) { return o.sequence === seq; });
                if (onRouting) return blocked('Sequence ' + seq + ' IS on the routing of work order ' + woId + '; give a sequence that is not.');
                var planningBefore = planningOfWorkOrder(ctx, woId);
                var wocBefore = completionIds(ctx, woId);
                var saved = null, rejected = null;
                try { saved = createCompletion(rt, woId, seq, 1, null); } catch (e) { rejected = { name: e.name, message: String(e.message || e).slice(0, 500) }; }
                if (saved) {
                    rt.recordChange({ type: WOC, id: saved.id, action: 'CREATE', createdFrom: woId, operation: seq, unexpected: true });
                    rt.onRestore({ type: WOC, id: saved.id, workOrderId: woId }, restoreCompletion(rt, ctx, saved.id, woId, planningBefore));
                }
                var after = planningOfWorkOrder(ctx, woId);
                var changed = after.filter(function (r) {
                    var b = planningBefore.filter(function (x) { return x.id === r.id; })[0];
                    return !b || b.statusId !== r.statusId;
                });
                return { woId: woId, seq: seq, saved: saved, rejected: rejected, changed: changed,
                    newCompletions: completionIds(ctx, woId).filter(function (id) { return wocBefore.indexOf(id) === -1; }) };
            },
            validate: function (out, ctx) {
                if (out.blocked) return { status: 'BLOCKED', reason: out.blocked };
                var a = ctx.assert;
                a.assertNotNull(out.rejected, 'NetSuite rejected the completion on an operation that is not on the routing');
                a.assertArrayLength(out.newCompletions, 0, 'No completion was created');
                a.assertArrayLength(out.changed, 0, 'Planning records of the work order kept their status');
                return { expected: { rejected: true, newCompletions: 0 }, actual: { rejected: out.rejected, newCompletions: out.newCompletions.length, changed: out.changed },
                    evidence: [{ workOrderId: out.woId, invalidOperationSequence: out.seq, netsuiteError: out.rejected }] };
            }
        },
        {
            id: 'FCP-RTX-020', module: MODULE, tags: ['PLANNING_RECORDS'], priority: 'HIGH', type: ['INTEGRATION', 'BUSINESS_RULE'], executionContext: 'SERVER',
            readOnly: false, requiresTestData: true, allowedModes: MODES,
            name: 'Real downtime on a work center: create through commit, default priority, delete',
            description: 'Creates downtime on targets.workCenterId from targets.downtimeStart (wall clock in the user time zone) for targets.downtimeHours (default 1) through commit_changes (isNewDowntime), the planner path. Expected: same start/end wall clock, expected hours, name "Downtime - FCPTEST <execution>", priority = max priority of the work center before the change + 1. Restorer deletes it with isDeletedDowntime.',
            requiredTargets: ['workCenterId', 'downtimeStart'], optionalTargets: ['downtimeHours'],
            sourceRefs: [{ file: 'lib/planner_commit_processor.js', function: 'applyChanges' }, { file: 'sd_dfcp_ue_default_priority.js', function: 'beforeSubmit' }],
            businessRules: ['BR-PLN-008', 'BR-PLN-009', 'BR-RTX-001'],
            diagnosticHints: { possibleCause: 'Priority differs: sd_dfcp_ue_default_priority not deployed on the planning record, or another record was created on the work center meanwhile. Start differs by whole hours: time zone conversion.' },
            estimatedUnits: 120,
            execute: downtimeScenario,
            validate: function (out, ctx) {
                if (out.blocked) return { status: 'BLOCKED', reason: out.blocked };
                var a = ctx.assert;
                a.assertTrue(out.commit.success, 'commit_changes reported success' + (out.commit.error ? ': ' + out.commit.error : ''));
                a.assertNotNull(out.savedId, 'commit_changes returned the id of the new downtime');
                if (out.actual) {
                    a.assertEqual(out.actual.start, out.expected.start, 'Saved start = requested wall clock');
                    a.assertEqual(out.actual.end, out.expected.end, 'Saved end = start + duration');
                    a.assertEqual(out.actual.name, out.expected.name, 'Name = "Downtime - <reason>"');
                    a.assertEqual(out.actual.workCenterId, out.wc, 'Work center saved');
                    a.assertTrue(!out.actual.workOrderId, 'Downtime has no work order');
                    a.assertWithinTolerance(out.actual.expectedHours, out.expected.expectedHours, 0.001, 'Expected hours = duration');
                    a.assertEqual(out.actual.priority, out.expected.priority, 'Default priority = max(work center) + 1');
                }
                return { expected: out.expected, actual: out.actual, evidence: [{ recordType: Live.PLAN, id: out.savedId, workCenterId: out.wc, timeZone: out.tz }] };
            }
        }
    ];

    return { module: MODULE, tests: tests, _internal: { addHoursWall: addHoursWall, setOperation: setOperation, multi: multi } };
});

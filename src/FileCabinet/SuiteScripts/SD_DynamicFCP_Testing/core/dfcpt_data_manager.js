/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Test data manager. The only path through which a test may create or delete
 * functional records. It:
 *  - refuses every write unless the run was authorized for SANDBOX_WRITE in a
 *    Sandbox account (the decision is made once by the security manager and
 *    passed in as `writeAllowed`);
 *  - names every record with the FCPTEST marker and the execution id;
 *  - logs each side effect;
 *  - cleans up in reverse creation order and reports each record as
 *    DELETED, DELETE_FAILED or NOT_DELETABLE. There is no rollback: records
 *    NetSuite will not delete are listed so a person can remove them.
 *
 * N/record is injected.
 */
define(['./dfcpt_constants'], function (C) {

    function create(deps) {
        var record = deps.record;
        var log = deps.logger;
        var writeAllowed = deps.writeAllowed === true;
        var executionId = deps.executionId;
        var created = [];
        var cleanup = {};

        function marker(label) {
            return C.TEST_DATA_MARKER + '-' + executionId + (label ? ' ' + label : '');
        }

        function assertWritable(what) {
            if (!writeAllowed) {
                var e = new Error('Write blocked: ' + what + ' needs an authorized SANDBOX_WRITE run.');
                e.name = 'DFCPT_WRITE_BLOCKED';
                throw e;
            }
        }

        /**
         * @param {string} testId
         * @param {string} type record type
         * @param {Object} values fieldId -> value
         * @param {Object} [options] { deletable: true }
         */
        function createRecord(testId, type, values, options) {
            assertWritable('create ' + type);
            var rec = record.create({ type: type, isDynamic: false });
            Object.keys(values).forEach(function (f) { rec.setValue({ fieldId: f, value: values[f] }); });
            var id = rec.save({ ignoreMandatoryFields: false });
            var entry = { testId: testId, type: type, id: String(id), createdAt: new Date().toISOString(),
                deletable: !(options && options.deletable === false) };
            created.push(entry);
            if (log) log.audit('Test record created', entry);
            return entry;
        }

        /** Registers a record created indirectly (for example by a NetSuite process) so it is reported and cleaned. */
        function track(testId, type, id, options) {
            var entry = { testId: testId, type: type, id: String(id), createdAt: new Date().toISOString(),
                deletable: !(options && options.deletable === false), indirect: true };
            created.push(entry);
            if (log) log.audit('Test record tracked', entry);
            return entry;
        }

        function deleteOne(entry) {
            if (!entry.deletable) return { type: entry.type, id: entry.id, outcome: 'NOT_DELETABLE', reason: 'Marked as not deletable by the test.' };
            try {
                assertWritable('delete ' + entry.type);
                record.delete({ type: entry.type, id: entry.id });
                if (log) log.audit('Test record deleted', { type: entry.type, id: entry.id });
                return { type: entry.type, id: entry.id, outcome: 'DELETED' };
            } catch (e) {
                if (log) log.error('Test record delete failed', { type: entry.type, id: entry.id, error: e.message });
                return { type: entry.type, id: entry.id, outcome: 'DELETE_FAILED', reason: String(e.message || e).slice(0, 500) };
            }
        }

        /** Deletes the records created by one test, newest first. */
        function cleanupTest(testId) {
            var mine = created.filter(function (c) { return c.testId === testId && !c.cleaned; }).reverse();
            var report = mine.map(function (entry) {
                var r = deleteOne(entry);
                entry.cleaned = r.outcome === 'DELETED';
                return r;
            });
            cleanup[testId] = (cleanup[testId] || []).concat(report);
            return report;
        }

        return {
            writeAllowed: writeAllowed,
            marker: marker,
            createRecord: createRecord,
            track: track,
            cleanupTest: cleanupTest,
            createdBy: function (testId) {
                return created.filter(function (c) { return c.testId === testId; }).map(function (c) {
                    return { type: c.type, id: c.id, createdAt: c.createdAt, indirect: !!c.indirect };
                });
            },
            cleanupReport: function (testId) {
                var mine = created.filter(function (c) { return c.testId === testId; });
                if (!mine.length) return null;
                var report = cleanup[testId] || [];
                var leftovers = mine.filter(function (c) { return !c.cleaned; }).map(function (c) { return { type: c.type, id: c.id }; });
                return { attempted: report.length, results: report, leftovers: leftovers, complete: leftovers.length === 0 };
            },
            allCreated: function () { return created.slice(); }
        };
    }

    return { create: create };
});

/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Logger and audit trail. Wraps N/log (injected) with a fixed prefix and keeps
 * the audit entries of the current request, so they can be returned in
 * responses and written to execution records. Messages pass through the
 * security sanitiser, so tokens and e-mail addresses never reach the log.
 */
define(['./dfcpt_security'], function (Security) {

    function create(nsLog, base) {
        var entries = [];
        var ctx = base || {};

        function write(level, title, details) {
            var safeDetails = details === undefined ? '' : Security.sanitiseMessage(typeof details === 'string' ? details : JSON.stringify(details));
            var entry = { at: new Date().toISOString(), level: level, title: String(title).slice(0, 99), details: safeDetails };
            if (level === 'AUDIT') entries.push(entry);
            try {
                var fn = nsLog && nsLog[level.toLowerCase()];
                if (fn) fn({ title: '[DFCPT] ' + entry.title, details: (ctx.executionId ? ctx.executionId + ' ' : '') + safeDetails.slice(0, 3900) });
            } catch (e) { /* logging must never break a test run */ }
            return entry;
        }

        return {
            debug: function (t, d) { return write('DEBUG', t, d); },
            audit: function (t, d) { return write('AUDIT', t, d); },
            error: function (t, d) { return write('ERROR', t, d); },
            setExecution: function (id) { ctx.executionId = id; },
            auditTrail: function () { return entries.slice(); }
        };
    }

    return { create: create };
});

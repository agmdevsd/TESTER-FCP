/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * FILTERS and FORMATTING suites (server side): the filter/display/format
 * catalogs that drive the planner's configurable filters, tile fields and
 * conditional formatting (lib/filter_catalog.js, lib/display_catalog.js,
 * lib/format_catalog.js), plus live checks of the account's filter
 * definitions.
 */
define([], function () {
    function ref(fn, file) { return { file: file, function: fn }; }

    var tests = [
        {
            id: 'FCP-FLT-001', module: 'FILTERS', priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE', 'SMOKE'], tags: ['smoke'], executionContext: 'SHARED',
            name: 'Default filter definitions resolve to catalog entries with task attributes',
            description: 'Every DEFAULT_FILTER_DEFS entry hydrates to a catalog entry with a taskAttr, a label and a sort; catalog keys are unique.',
            sourceRefs: [ref('getDefaultDefs', 'lib/filter_catalog.js'), ref('hydrateDefault', 'lib/filter_catalog.js')],
            businessRules: ['BR-FLT-001'],
            execute: function (ctx) {
                var F = ctx.fcp.libs.filterCatalog;
                return { defaults: F.getDefaultDefs(), catalogKeys: F.FIELD_CATALOG.map(function (e) { return e.key; }) };
            },
            validate: function (out, ctx) {
                ctx.assert.assertGreaterThan(out.defaults.length, 0, 'There are default filter definitions');
                ctx.assert.assertNoDuplicates(out.catalogKeys, 'Catalog keys are unique');
                var incomplete = out.defaults.filter(function (d) { return !d.taskAttr || !d.label || typeof d.sort !== 'number'; });
                ctx.assert.check('defaultsComplete', incomplete.length === 0, 0, incomplete.length, 'Each default has taskAttr, label and sort', { incomplete: incomplete });
                ctx.assert.assertNoDuplicates(out.defaults.map(function (d) { return d.taskAttr; }), 'Default filters target distinct task attributes');
                return { actual: { defaults: out.defaults.map(function (d) { return { label: d.label, taskAttr: d.taskAttr }; }) } };
            }
        },
        {
            id: 'FCP-FLT-002', module: 'FILTERS', priority: 'MEDIUM', type: ['UNIT'], executionContext: 'SHARED',
            name: 'Filter plumbing lookup maps a task attribute back to its catalog key',
            sourceRefs: [ref('getCatalogKeyForPlumbing', 'lib/filter_catalog.js'), ref('textAttrFor', 'lib/filter_catalog.js')],
            execute: function (ctx) {
                var F = ctx.fcp.libs.filterCatalog;
                return F.FIELD_CATALOG.map(function (e) {
                    return { key: e.key, mapped: F.getCatalogKeyForPlumbing(e.taskAttr, e.field, e.join), textAttr: F.textAttrFor(e.taskAttr) };
                });
            },
            validate: function (rows, ctx) {
                var wrong = rows.filter(function (r) { return r.mapped !== r.key; });
                ctx.assert.check('roundTrip', wrong.length === 0, 0, wrong.length, 'Each catalog entry maps back to itself', { wrong: wrong });
                ctx.assert.assertNoDuplicates(rows.map(function (r) { return r.textAttr; }), 'Text attributes are distinct');
                return { actual: rows };
            }
        },
        {
            id: 'FCP-FLT-010', module: 'FILTERS', priority: 'HIGH', type: ['DATA_INTEGRITY'], executionContext: 'SERVER',
            allowedModes: ['READ_ONLY', 'SANDBOX_WRITE', 'REAL_TRANSACTION'],
            name: 'Active filter definitions are unique and complete',
            description: 'customrecord_sd_dfcp_filter_def active rows: a label and a task attribute each, and no two active rows on the same task attribute (the planner keys filter values by taskAttr).',
            sourceRefs: [ref('loadActiveFilterDefs', 'sd_dfcp_sl_planner.js'), ref('getFilteredTasks', 'client/js/filters.js')],
            businessRules: ['BR-FLT-002'],
            estimatedUnits: 60,
            execute: function (ctx) {
                return ctx.fcp.searchAll({
                    type: 'customrecord_sd_dfcp_filter_def',
                    filters: [['isinactive', 'is', 'F'], 'AND', ['custrecord_sd_dfcp_fd_active', 'is', 'T']],
                    columns: ['custrecord_sd_dfcp_fd_label', 'custrecord_sd_dfcp_fd_task_attr', 'custrecord_sd_dfcp_fd_field']
                }, function (r) {
                    return { id: r.id, label: r.getValue('custrecord_sd_dfcp_fd_label'), taskAttr: r.getValue('custrecord_sd_dfcp_fd_task_attr'),
                        field: r.getValue('custrecord_sd_dfcp_fd_field') };
                }, 500);
            },
            validate: function (res, ctx) {
                if (!res.rows.length) return { status: 'NOT_APPLICABLE', reason: 'No active filter definitions: the planner uses DEFAULT_FILTER_DEFS.' };
                var incomplete = res.rows.filter(function (r) { return !r.label || !r.taskAttr; });
                ctx.assert.check('filterDefsComplete', incomplete.length === 0, 0, incomplete.length, 'Active filter rows have label and task attribute', { rows: incomplete });
                ctx.assert.assertNoDuplicates(res.rows.map(function (r) { return r.taskAttr; }).filter(Boolean), 'No duplicate task attribute among active filters');
                return { actual: { active: res.rows.length } };
            }
        },
        {
            id: 'FCP-FMT-001', module: 'FORMATTING', priority: 'HIGH', type: ['UNIT', 'BUSINESS_RULE'], executionContext: 'SHARED',
            name: 'Tile style JSON accepts only known properties and hex colors',
            description: 'validateTileStyleJson rejects unknown properties, non-hex colors (blocks CSS injection through style values) and invalid JSON; it accepts a valid style.',
            sourceRefs: [ref('validateTileStyleJson', 'lib/format_catalog.js'), ref('styleObjectToInlineCss', 'lib/format_catalog.js')],
            businessRules: ['BR-FMT-001'],
            execute: function (ctx) {
                var F = ctx.fcp.libs.formatCatalog;
                function attempt(raw) { try { return { ok: true, value: F.validateTileStyleJson(raw) }; } catch (e) { return { ok: false, error: e.message }; } }
                return {
                    valid: attempt('{"backgroundColor":"#1a2b3c","color":"#FFF"}'),
                    injection: attempt('{"backgroundColor":"red;background:url(javascript:alert(1))"}'),
                    unknownKey: attempt('{"position":"absolute"}'),
                    badJson: attempt('{backgroundColor:'),
                    array: attempt('[1,2]'),
                    css: F.styleObjectToInlineCss({ backgroundColor: '#112233', fontWeight: 'bold', showLabel: true })
                };
            },
            validate: function (out, ctx) {
                ctx.assert.assertTrue(out.valid.ok, 'Valid hex style accepted');
                ctx.assert.assertFalse(out.injection.ok, 'CSS injection in a color value rejected');
                ctx.assert.assertFalse(out.unknownKey.ok, 'Unknown style property rejected');
                ctx.assert.assertFalse(out.badJson.ok, 'Invalid JSON rejected');
                ctx.assert.assertFalse(out.array.ok, 'JSON array rejected');
                ctx.assert.assertEqual(out.css, 'background-color: #112233; font-weight: bold', 'Inline CSS conversion skips showLabel');
                return { actual: out };
            }
        },
        {
            id: 'FCP-FMT-002', module: 'FORMATTING', priority: 'MEDIUM', type: ['UNIT'], executionContext: 'SHARED',
            name: 'View scope normalisation for conditional rules',
            description: 'normalizeViewScope maps planner view ids (for example "workcenter-tasks") to the stored scope names.',
            sourceRefs: [ref('normalizeViewScope', 'lib/format_catalog.js')],
            execute: function (ctx) {
                var F = ctx.fcp.libs.formatCatalog;
                return { workcenterTasks: F.normalizeViewScope('workcenter-tasks'), workcenterTasksCamel: F.normalizeViewScope('workCenterTasks') };
            },
            validate: function (out, ctx) {
                ctx.assert.assertEqual(out.workcenterTasks, 'workcenter', '"workcenter-tasks" -> "workcenter"');
                ctx.assert.assertEqual(out.workcenterTasksCamel, 'workcenter', '"workCenterTasks" -> "workcenter"');
                return { actual: out };
            }
        }
    ];

    return { module: 'CONFIGURATION', tests: tests };
});

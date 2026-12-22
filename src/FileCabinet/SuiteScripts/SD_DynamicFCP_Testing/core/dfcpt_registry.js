/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Test registry. Collects test definitions from the statically imported suite
 * modules and from the external (Node/Playwright) catalog, validates them, and
 * answers selection queries. Selection only filters the registered list: there
 * is no way for a request to load code by name.
 *
 * Pure module: no NetSuite APIs.
 */
define(['./dfcpt_constants'], function (C) {

    var ID_PATTERN = /^FCP-[A-Z]{2,6}-\d{3}$/;

    function asArray(v) {
        if (v === undefined || v === null || v === '') return [];
        return Array.isArray(v) ? v : [v];
    }

    function normalise(def, origin) {
        var types = asArray(def.type || def.types).map(function (t) { return String(t).toUpperCase(); });
        var context = String(def.executionContext || (origin === 'external' ? C.CONTEXTS.EXTERNAL_NODE : C.CONTEXTS.SERVER)).toUpperCase();
        var external = origin === 'external' || context === C.CONTEXTS.BROWSER || context === C.CONTEXTS.EXTERNAL_NODE;
        return {
            id: def.id,
            module: String(def.module || '').toUpperCase(),
            name: def.name || '',
            description: def.description || '',
            priority: String(def.priority || 'MEDIUM').toUpperCase(),
            types: types,
            executionContext: context,
            readOnly: def.readOnly !== false,
            requiresSandbox: def.requiresSandbox === true,
            requiresBrowser: def.requiresBrowser === true || context === C.CONTEXTS.BROWSER,
            requiresTestData: def.requiresTestData === true,
            dependencies: asArray(def.dependencies),
            tags: asArray(def.tags),
            sourceRefs: asArray(def.sourceRefs),
            businessRules: asArray(def.businessRules),
            diagnosticHints: def.diagnosticHints || null,
            estimatedUnits: typeof def.estimatedUnits === 'number' ? def.estimatedUnits : 50,
            allowedModes: asArray(def.allowedModes).map(function (m) { return String(m).toUpperCase(); }),
            requiredTargets: asArray(def.requiredTargets),
            optionalTargets: asArray(def.optionalTargets),
            external: external,
            notImplemented: def.notImplemented === true,
            origin: origin,
            setup: typeof def.setup === 'function' ? def.setup : null,
            execute: typeof def.execute === 'function' ? def.execute : null,
            validate: typeof def.validate === 'function' ? def.validate : null,
            teardown: typeof def.teardown === 'function' ? def.teardown : null
        };
    }

    /** Public, serialisable view of a definition (no functions). */
    function describe(t) {
        return {
            id: t.id, module: t.module, name: t.name, description: t.description, priority: t.priority,
            type: t.types, executionContext: t.executionContext, readOnly: t.readOnly,
            requiresSandbox: t.requiresSandbox, requiresBrowser: t.requiresBrowser,
            requiresTestData: t.requiresTestData, dependencies: t.dependencies, tags: t.tags,
            sourceRefs: t.sourceRefs, businessRules: t.businessRules, allowedModes: t.allowedModes,
            requiredTargets: t.requiredTargets, optionalTargets: t.optionalTargets,
            external: t.external, implemented: t.external ? !t.notImplemented : typeof t.execute === 'function'
        };
    }

    /**
     * @param {Array<{module:string, tests:Array}>} suites server-side suite modules
     * @param {Array} externalCatalog definitions of tests executed by the external runner
     */
    function create(suites, externalCatalog) {
        var tests = [];
        var byId = {};
        var problems = [];

        function add(def, origin, suiteName) {
            if (!def || !ID_PATTERN.test(String(def.id || ''))) {
                problems.push({ suite: suiteName, id: def && def.id, problem: 'Invalid test id (expected FCP-XXX-000)' });
                return;
            }
            if (byId[def.id]) {
                problems.push({ suite: suiteName, id: def.id, problem: 'Duplicate test id' });
                return;
            }
            var t = normalise(def, origin);
            if (!t.module) problems.push({ suite: suiteName, id: t.id, problem: 'Missing module' });
            if (C.PRIORITIES.indexOf(t.priority) === -1) problems.push({ suite: suiteName, id: t.id, problem: 'Unknown priority ' + t.priority });
            t.types.forEach(function (type) {
                if (!C.TEST_TYPES[type]) problems.push({ suite: suiteName, id: t.id, problem: 'Unknown type ' + type });
            });
            // A test declared notImplemented is a documented gap: reported as NOT_IMPLEMENTED, not a registry problem.
            if (!t.external && !t.notImplemented && !t.execute) problems.push({ suite: suiteName, id: t.id, problem: 'Server test has no execute()' });
            if (!t.external && !t.notImplemented && !t.validate) problems.push({ suite: suiteName, id: t.id, problem: 'Server test has no validate()' });
            tests.push(t);
            byId[t.id] = t;
        }

        (suites || []).forEach(function (suite) {
            (suite.tests || []).forEach(function (def) { add(def, 'server', suite.module || 'unknown'); });
        });
        (externalCatalog || []).forEach(function (def) { add(def, 'external', 'external-catalog'); });

        tests.forEach(function (t) {
            t.dependencies.forEach(function (dep) {
                if (!byId[dep]) problems.push({ id: t.id, problem: 'Unknown dependency ' + dep });
                else if (byId[dep].module !== t.module) problems.push({ id: t.id, problem: 'Dependency ' + dep + ' is in another module' });
            });
        });

        /**
         * @param {Object} criteria { ids, modules, types, tags, includeExternal, serverOnly }
         */
        function select(criteria) {
            var c = criteria || {};
            var ids = asArray(c.ids), modules = asArray(c.modules).map(function (m) { return String(m).toUpperCase(); });
            var types = asArray(c.types).map(function (m) { return String(m).toUpperCase(); });
            var tags = asArray(c.tags);
            return tests.filter(function (t) {
                if (ids.length && ids.indexOf(t.id) === -1) return false;
                if (modules.length && modules.indexOf(t.module) === -1) return false;
                if (types.length && !t.types.some(function (x) { return types.indexOf(x) !== -1; })) return false;
                if (tags.length && !t.tags.some(function (x) { return tags.indexOf(x) !== -1; })) return false;
                if (c.serverOnly && t.external) return false;
                if (c.includeExternal === false && t.external) return false;
                return true;
            });
        }

        /** Orders tests so that dependencies run first (stable, Kahn's algorithm). */
        function orderByDependencies(list) {
            var inList = {};
            list.forEach(function (t) { inList[t.id] = t; });
            var visited = {}, temp = {}, out = [];
            function visit(t) {
                if (visited[t.id]) return;
                if (temp[t.id]) { problems.push({ id: t.id, problem: 'Circular test dependency' }); return; }
                temp[t.id] = true;
                t.dependencies.forEach(function (dep) { if (inList[dep]) visit(inList[dep]); });
                temp[t.id] = false;
                visited[t.id] = true;
                out.push(t);
            }
            list.forEach(visit);
            return out;
        }

        function modules() {
            var map = {};
            tests.forEach(function (t) {
                var m = map[t.module] = map[t.module] || { module: t.module, total: 0, server: 0, external: 0, implemented: 0, types: {} };
                m.total++;
                if (t.external) m.external++; else m.server++;
                if (t.external || t.execute) m.implemented++;
                t.types.forEach(function (type) { m.types[type] = (m.types[type] || 0) + 1; });
            });
            return Object.keys(map).sort().map(function (k) { return map[k]; });
        }

        return {
            all: function () { return tests.slice(); },
            get: function (id) { return byId[id] || null; },
            select: select,
            orderByDependencies: orderByDependencies,
            modules: modules,
            describe: describe,
            problems: function () { return problems.slice(); },
            ID_PATTERN: ID_PATTERN
        };
    }

    return { create: create, describe: describe, ID_PATTERN: ID_PATTERN };
});

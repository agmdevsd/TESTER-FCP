/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Builds the context object every test receives:
 *   ctx.executionId, ctx.mode, ctx.environment, ctx.config
 *   ctx.fcp      - real Dynamic FCP modules and read helpers (adapter)
 *   ctx.data     - test data manager (writes only in authorized SANDBOX_WRITE)
 *   ctx.assert   - fresh assertion collector for this test
 *   ctx.metrics  - timers and counters for this test
 *   ctx.log      - logger
 *   ctx.state    - scratch space shared by setup/execute/validate/teardown
 *   ctx.fixtures - static fixtures and scenarios
 *
 * Pure module.
 */
define(['./dfcpt_assertions', './dfcpt_metrics'], function (Assertions, Metrics) {

    function createFactory(base) {
        return function contextFor(test) {
            var metrics = Metrics.create(base.clock, base.governance ? base.governance.remaining : null);
            var fcp = base.fcpFactory ? base.fcpFactory(metrics) : base.fcp;
            return {
                test: { id: test.id, module: test.module, name: test.name },
                executionId: base.executionId,
                mode: base.mode,
                environment: base.environment,
                user: base.user || null,
                config: base.config,
                fcp: fcp,
                data: base.data,
                real: base.realFactory ? base.realFactory(test) : null,
                fixtures: base.fixtures,
                governance: base.governance,
                log: base.logger,
                assert: Assertions.create(),
                metrics: metrics,
                state: {},
                isCancelled: base.isCancelled || function () { return false; }
            };
        };
    }

    return { createFactory: createFactory };
});

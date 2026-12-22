'use strict';

/**
 * Two Jest projects:
 *  - unit:        framework engine (registry, runner, assertions, security,
 *                 reporter, baseline, history, controller) and the server
 *                 suites run under Node with local NetSuite stand-ins.
 *  - integration: the REAL Dynamic FCP planner bundle loaded in a vm
 *                 (lib/planner-harness.js) on synthetic data.
 *
 * reporters/dfcpt-jest-reporter.js writes reports/jest-results.json with the
 * FCP test id of every test, which run-tests.js turns into JSON/HTML/JUnit and
 * can publish to the RESTlet with registerExternalResults.
 */
module.exports = {
  testTimeout: 60000,
  globalSetup: '<rootDir>/jest.global-setup.js',
  reporters: ['default', '<rootDir>/reporters/dfcpt-jest-reporter.js'],
  projects: [
    { displayName: 'unit', testEnvironment: 'node', testMatch: ['<rootDir>/unit/**/*.test.js'] },
    { displayName: 'integration', testEnvironment: 'node', testMatch: ['<rootDir>/integration/**/*.test.js'] }
  ]
};

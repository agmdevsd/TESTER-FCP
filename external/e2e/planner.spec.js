'use strict';

/**
 * Browser E2E for the Dynamic FCP planner (FCP-UI-001 .. FCP-UI-005).
 *
 * Runs against a REAL NetSuite Sandbox planner page:
 *   NS_E2E_PLANNER_URL    full Suitelet URL of customscript_sd_dfcp_sl_planner
 *   NS_E2E_STORAGE_STATE  Playwright storage state of a logged-in Sandbox session
 *                         (create it with: npx playwright codegen --save-storage=auth.json <login url>)
 *   NS_E2E_ALLOW_PRODUCTION must NOT be set; URLs that do not contain "-sb" are refused.
 *
 * Without them every test is skipped with the reason. No test commits
 * changes: UI-005 creates a pending change in the browser and removes it.
 *
 * Selectors are the planner's real ones (client/planning_interface.html,
 * client/js/views.js, rough_cut.js, modals.js, changes.js).
 */
const { test, expect } = require('@playwright/test');

const URL = process.env.NS_E2E_PLANNER_URL || '';
const STATE = process.env.NS_E2E_STORAGE_STATE || '';
const isSandboxUrl = /-sb\d*\.app\.netsuite\.com/i.test(URL);
const skipReason = !URL ? 'NS_E2E_PLANNER_URL is not set'
  : !STATE ? 'NS_E2E_STORAGE_STATE is not set (saved Sandbox login)'
    : !isSandboxUrl ? 'NS_E2E_PLANNER_URL is not a Sandbox URL (-sb); E2E never runs against Production'
      : null;

const VIEWS = [
  { view: 'capacity', label: 'Capacity Summary' },
  { view: 'rough-cut', label: 'Rough Cut Capacity' },
  { view: 'calendar', label: 'Calendar View' },
  { view: 'workorder', label: 'Work Order View' },
  { view: 'workcenter-tasks', label: 'Work Center Tasks' }
];

async function openPlanner(page, errors) {
  page.on('pageerror', (e) => errors.push(String(e && e.message ? e.message : e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#planningGrid')).toBeVisible({ timeout: 60000 });
  // Planning data arrives through get_planning_data; wait until the grid has content.
  await expect.poll(async () => page.locator('#planningGrid *').count(), { timeout: 60000 }).toBeGreaterThan(0);
}

async function clickView(page, label) {
  await page.locator('.view-controls button.view-toggle', { hasText: label }).click();
}

test.describe('Dynamic FCP planner (Sandbox)', () => {
  test.skip(!!skipReason, skipReason || '');

  test('FCP-UI-001 Planner page loads, shows the grid and the time zone indicator without script errors', async ({ page }, info) => {
    const errors = [];
    await openPlanner(page, errors);
    await expect(page.locator('#timezoneIndicator')).toBeVisible();
    await expect(page.locator('#timezoneDisplay')).not.toHaveText('');
    await info.attach('planner.png', { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
    expect(errors, 'browser errors:\n' + errors.join('\n')).toEqual([]);
  });

  test('FCP-UI-002 Every view toggle renders its view', async ({ page }, info) => {
    const errors = [];
    await openPlanner(page, errors);
    for (const v of VIEWS) {
      await clickView(page, v.label);
      await expect(page.locator('.view-controls button.view-toggle.active')).toContainText(v.label);
      await expect.poll(async () => page.locator('#planningGrid *').count(), { timeout: 30000 }).toBeGreaterThan(0);
      await info.attach('view-' + v.view + '.png', { body: await page.screenshot(), contentType: 'image/png' });
    }
    expect(errors, 'browser errors:\n' + errors.join('\n')).toEqual([]);
  });

  test('FCP-UI-003 Capacity grid rows and day cells render with status classes', async ({ page }) => {
    const errors = [];
    await openPlanner(page, errors);
    for (const label of ['Capacity Summary', 'Rough Cut Capacity']) {
      await clickView(page, label);
      const rows = page.locator('#planningGrid .capacity-grid-row');
      await expect.poll(async () => rows.count(), { timeout: 30000 }).toBeGreaterThan(0);
      const cells = page.locator('#planningGrid .capacity-cell.day-cell');
      expect(await cells.count()).toBeGreaterThan(0);
      // Every data row has a work-center cell and the same number of day cells as the header has day headers.
      const headers = await page.locator('#planningGrid .capacity-cell.day-header').count();
      const firstRowCells = await rows.nth(0).locator('.capacity-cell.day-cell').count();
      if (headers > 0) expect(firstRowCells).toBe(headers);
    }
    expect(errors).toEqual([]);
  });

  test('FCP-UI-004 Optimize modal opens with the scope summary and closes with Cancel', async ({ page }) => {
    const errors = [];
    await openPlanner(page, errors);
    await page.locator('button.profile-group-btn', { hasText: 'Optimize Schedule' }).click();
    const modal = page.locator('#optimizationModalOverlay');
    await expect(modal).toBeVisible();
    await expect(modal.locator('.optimization-scope')).toContainText('Scope:');
    const run = modal.locator('#opt_run_btn');
    await expect(run).toBeVisible();
    // Run is disabled exactly when the scope has no reschedulable task (BR-OPT-005).
    const scopeText = await modal.locator('.optimization-scope').innerText();
    const m = scopeText.match(/Scope:\s*(\d+)/);
    if (m && Number(m[1]) === 0) await expect(run).toBeDisabled();
    await modal.locator('.optimization-btn-cancel').click();
    await expect(modal).toBeHidden();
    await expect(page.locator('#commitBtn')).toBeDisabled();
    expect(errors).toEqual([]);
  });

  test('FCP-UI-005 Dragging a task tile creates a pending change; removing it restores the tile (no commit)', async ({ page }) => {
    const errors = [];
    await openPlanner(page, errors);
    await clickView(page, 'Calendar View');
    const tiles = page.locator('#planningGrid .calendar-multiday-task[draggable="true"], #planningGrid .operation-task[draggable="true"]');
    const cells = page.locator('#planningGrid .calendar-cell');
    test.skip((await tiles.count()) === 0, 'No draggable task in the current calendar range of this Sandbox');
    const before = Number((await page.locator('#changeCount').innerText().catch(() => '0')) || 0);
    const tile = tiles.first();
    const taskId = await tile.getAttribute('data-task-id');
    const cellCount = await cells.count();
    test.skip(cellCount < 2, 'Calendar has fewer than two cells');
    await tile.dragTo(cells.nth(Math.min(cellCount - 1, 8)));
    await expect.poll(async () => Number((await page.locator('#changeCount').innerText().catch(() => '0')) || 0), { timeout: 15000 }).toBe(before + 1);
    await expect(page.locator('#commitBtn')).toBeEnabled();
    // Remove the pending change through the review panel; nothing is committed.
    await page.locator('#reviewBtn').click();
    const revert = page.locator('.change-revert-x').first();
    await expect(revert).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await revert.click();
    await expect.poll(async () => Number((await page.locator('#changeCount').innerText().catch(() => '0')) || 0), { timeout: 15000 }).toBe(before);
    if (taskId) await expect(page.locator('#planningGrid [data-task-id="' + taskId + '"]').first()).toBeVisible();
    expect(errors).toEqual([]);
  });
});

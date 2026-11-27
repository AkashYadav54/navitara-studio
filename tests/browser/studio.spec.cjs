const { expect, test } = require('@playwright/test');
const runEditorControls = require('./editor-controls-flow.js');

test('saves editing controls, ducks audio, creates Shorts, and forks thumbnails', async ({ page, baseURL }) => {
  await runEditorControls(page, baseURL);
});

test('keeps navigation reachable on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/studio/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses = {
      '/auth/refresh': { user: { name: 'Browser QA' }, workspaces: [{ id: 'fixture', name: 'Test studio', role: 'owner' }] },
      '/workspace/summary': { worker: { status: 'ok' }, stats: { projects: 0, videosGenerated: 0, queued: 0, published: 0 }, credits: { used: 0, budget: 0 }, week: [] },
      '/projects': { items: [], total: 0 },
      '/workspace/calendar': { entries: [] },
      '/youtube/channels': { channels: [] },
    };
    return route.fulfill({ json: responses[path.slice('/api/studio'.length)] ?? {} });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome, Browser' })).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--action').trim())).toBe('#b2f4d7');
  await expect(page.getByRole('link', { name: 'Overview', exact: true })).toHaveCSS('background-color', 'rgb(32, 49, 41)');
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(page.getByRole('navigation', { name: 'Studio' })).toBeHidden();
  await page.getByRole('button', { name: 'Expand navigation' }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Appearance' }).selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(237, 243, 239)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

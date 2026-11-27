const { expect, test } = require('@playwright/test');

test('saves workflow project overrides and its monthly credit limit', async ({ page }) => {
  const workspace = 'fixture';
  let saved;
  await page.route('**/api/studio/**', (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'POST' && path.endsWith('/automation')) {
      const options = req.postDataJSON();
      saved = { id: 'workflow', name: options.name, enabled: false,
        graph: { ...options.graph, steps: options.graph.nodes.map((node) => node.stage) },
        settings: { preview: options.preview, attempts: options.attempts, dailyRunLimit: options.dailyRunLimit,
          projectOptions: options.projectOptions, monthlyBudget: options.monthlyBudget } };
      return route.fulfill({ json: saved });
    }
    const value = path.endsWith('/auth/refresh')
      ? { user: { name: 'QA' }, workspaces: [{ id: workspace, name: 'Test workspace', role: 'owner' }] }
      : path.endsWith('/projects') ? { items: [], total: 0 }
      : path.endsWith('/workspace/summary') ? { stats: {}, credits: { budget: 0, used: 0 }, worker: { status: 'ok' } }
      : path.endsWith('/automation') ? (saved ? [saved] : []) : [];
    return route.fulfill({ json: value });
  });
  await page.goto('/automation');
  await page.getByLabel('Workflow name').fill('Hindi render');
  await page.getByText('Project settings for this workflow', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('Hindi');
  await page.getByRole('combobox', { name: 'Export resolution', exact: true }).selectOption('1080p');
  await page.getByRole('spinbutton', { name: 'Target duration in seconds' }).fill('60');
  await page.getByRole('spinbutton', { name: /Estimated monthly credits/ }).fill('500');
  await page.getByRole('button', { name: 'Save workflow' }).click();
  await expect(page.getByRole('heading', { name: 'Run history' })).toBeVisible();
  expect(saved.settings.projectOptions).toEqual({ language: 'Hindi', resolution: '1080p', targetDuration: 60 });
  expect(saved.settings.monthlyBudget).toBe(500);
});

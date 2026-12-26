import { test, expect } from '../../fixtures/authenticated-page';
import { ensureProject } from '../../helpers/cluster';
import { deleteRepoOnFakeGithub, seedRepo } from '../../helpers/fakegithub';
import {
  selectAllProjects,
  selectProject,
  navigateToFunctionsList,
} from '../../helpers/navigation';
import { E2E_USER, PRESEEDED_FUNC_NAME, PRESEEDED_FUNC_PROJECT } from '../../helpers/constants';

const ALT_FUNC_NAME = 'ns-scoping-alt-func';
const ALT_PROJECT = 'alt-test-project';

test.describe('Project scoping', () => {
  test.beforeAll(async () => {
    await seedRepo(
      E2E_USER,
      ALT_FUNC_NAME,
      'main',
      ['serverless-function'],
      [
        {
          path: 'func.yaml',
          mode: '100644',
          content: `name: ${ALT_FUNC_NAME}\nruntime: node\nnamespace: ${ALT_PROJECT}\n`,
        },
        {
          path: 'index.js',
          mode: '100644',
          content: 'module.exports = async (context) => context;',
        },
      ],
    );
  });

  test.afterAll(async () => {
    await deleteRepoOnFakeGithub(E2E_USER, ALT_FUNC_NAME);
  });

  test('project scoping filters functions correctly', async ({ page }) => {
    await test.step('set up projects and navigate to functions list', async () => {
      await ensureProject(page, PRESEEDED_FUNC_PROJECT);
      await ensureProject(page, ALT_PROJECT);
      await navigateToFunctionsList(page);
      await page.getByRole('grid', { name: 'Functions' }).waitFor({ timeout: 30_000 });
    });

    await test.step('all-projects view shows functions from all projects', async () => {
      const grid = page.getByRole('grid', { name: 'Functions' });

      await expect(
        grid.locator(`tbody tr:has(td:text-is("${PRESEEDED_FUNC_NAME}"))`),
      ).toBeVisible();
      await expect(grid.locator(`tbody tr:has(td:text-is("${ALT_FUNC_NAME}"))`)).toBeVisible();
    });

    await test.step(`switch to "${PRESEEDED_FUNC_PROJECT}" project and verify only its function is shown`, async () => {
      await selectProject(page, PRESEEDED_FUNC_PROJECT);

      const grid = page.getByRole('grid', { name: 'Functions' });
      await expect(grid).toBeVisible({ timeout: 30_000 });

      await expect(
        grid.locator(`tbody tr:has(td:text-is("${PRESEEDED_FUNC_NAME}"))`),
      ).toBeVisible();
      await expect(grid.locator(`tbody tr:has(td:text-is("${ALT_FUNC_NAME}"))`)).not.toBeVisible();
    });

    await test.step(`switch to "${ALT_PROJECT}" project and verify only its function is shown`, async () => {
      await selectProject(page, ALT_PROJECT);

      const grid = page.getByRole('grid', { name: 'Functions' });
      await expect(grid).toBeVisible({ timeout: 30_000 });

      await expect(grid.locator(`tbody tr:has(td:text-is("${ALT_FUNC_NAME}"))`)).toBeVisible();
      await expect(
        grid.locator(`tbody tr:has(td:text-is("${PRESEEDED_FUNC_NAME}"))`),
      ).not.toBeVisible();
    });

    await test.step('switching back to all-projects restores both functions', async () => {
      await selectAllProjects(page);

      const grid = page.getByRole('grid', { name: 'Functions' });
      await expect(grid).toBeVisible({ timeout: 30_000 });

      await expect(
        grid.locator(`tbody tr:has(td:text-is("${PRESEEDED_FUNC_NAME}"))`),
      ).toBeVisible();
      await expect(grid.locator(`tbody tr:has(td:text-is("${ALT_FUNC_NAME}"))`)).toBeVisible();
    });
  });
});

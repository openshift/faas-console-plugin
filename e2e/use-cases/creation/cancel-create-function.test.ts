import { test, expect } from '../../fixtures/authenticated-page';
import { Request } from '@playwright/test';
import { navigateToCreatePage } from '../../helpers/navigation';
import { ensureProject } from '../../helpers/cluster';

const FUNC_NAME = 'test-func';
const PROJECT = 'create-test';

test.describe('Cancel create function', () => {
  test('user cancels creation and no resources are created', async ({ page }) => {
    const createRequests: Request[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/func/create') && req.method() === 'POST') {
        createRequests.push(req);
      }
    });

    await test.step('ensure project', async () => {
      await ensureProject(page, PROJECT);
    });

    await test.step('navigate to the create page', async () => {
      await navigateToCreatePage(page);
      await expect(page.locator('#owner')).toBeVisible({ timeout: 10_000 });
    });

    await test.step('partially fill the form', async () => {
      await page.locator('#repo').fill(FUNC_NAME);
      await page.locator('#name').fill(FUNC_NAME);
      await page.locator('#project').selectOption(PROJECT);
    });

    await test.step('click cancel and verify redirect to overview', async () => {
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(page).toHaveURL(/\/faas$/);
    });

    await test.step('verify no function creation request was made', async () => {
      expect(createRequests).toHaveLength(0);
    });
  });
});

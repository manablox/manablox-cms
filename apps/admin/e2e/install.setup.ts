import { expect, test as setup } from '@playwright/test';
import { createAccount, ownFrontend, signIn } from './support';

/**
 * The install wizard on an empty instance: the account every test signs in as, and the
 * smoke test's empty space (the basic setup's `article` would collide with the one it
 * creates). A retry on an installed instance only checks the account.
 */
setup('installs the instance', async ({ page }, info) => {
  await page.goto('/');
  await page.waitForURL(/\/(install|login)/);
  if (page.url().includes('/login')) {
    await signIn(page);
    return;
  }

  await createAccount(page, info);

  await expect(page.getByRole('heading', { name: 'Add your first space' })).toBeVisible();
  await page.getByRole('button', { name: /Create a space/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('Smoke Site');
  await expect(page.getByLabel('Technical name')).toHaveValue('smoke-site');
  await ownFrontend(page);
  await page.getByRole('radio', { name: /Empty space/ }).check();
  await page.getByRole('button', { name: 'Create space' }).click();

  await expect(page.getByRole('heading', { name: 'Your instance is ready' })).toBeVisible();
  await page.getByRole('button', { name: 'Go to the admin' }).click();
  await expect(page).not.toHaveURL(/\/install/);
});

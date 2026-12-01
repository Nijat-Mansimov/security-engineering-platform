import { expect, test, type Page } from '@playwright/test';

const username = process.env.E2E_USERNAME ?? '';
const password = process.env.E2E_PASSWORD ?? '';

async function signIn(page: Page, path = '/dashboard') {
  await page.goto(path);
  await page.waitForURL(/\/realms\/sep\/protocol\/openid-connect\/auth/);
  await page.getByLabel(/username or email/i).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((url) => url.pathname === path);
}

/** Removes a repository created by a test (keeps the plan's repository quota free). */
async function deleteRepository(page: Page, name: string) {
  await page.goto(`/${username}/${name}/settings`);
  await page.getByRole('button', { name: 'Delete repository' }).click();
  await page
    .getByRole('dialog')
    .getByLabel(/to confirm, type/i)
    .fill(`${username}/${name}`);
  await page.getByRole('button', { name: 'Delete this repository' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith(`/${username}/${name}`));
}

test.describe('public pages', () => {
  test('landing and pricing render without a session', async ({ page }) => {
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: /detection engineering, run like software/i }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Pricing' }).first().click();
    await expect(page.getByRole('heading', { name: /plans for every detection team/i })).toBeVisible();
    await expect(page.getByText('Community').first()).toBeVisible();
  });
});

test.describe('signed in', () => {
  test.skip(!username || !password, 'Set E2E_USERNAME and E2E_PASSWORD (dev realm test user)');

  test('dashboard, repository creation and repository pages', async ({ page }) => {
    await signIn(page);
    await expect(page.getByRole('heading', { name: /good (morning|afternoon|evening)/i })).toBeVisible();

    const name = `e2e-${Date.now().toString(36)}`;
    await page.goto(`/${username}/new`);
    await page.getByLabel(/repository name/i).fill(name);
    await page.getByRole('button', { name: 'Create repository' }).click();
    await expect(page).toHaveURL(new RegExp(`/${username}/${name}$`));
    await expect(page.getByRole('heading', { name })).toBeVisible();

    await page.getByRole('link', { name: 'Rules' }).first().click();
    await expect(page.getByRole('heading', { name: 'Detection rules' })).toBeVisible();
    await page.getByRole('link', { name: 'Pull requests' }).first().click();
    await expect(page.getByText(/no open pull requests/i)).toBeVisible();
    await page.getByRole('link', { name: 'Issues' }).first().click();
    await page.getByRole('link', { name: 'New issue' }).click();
    await page.getByLabel('Title').fill('False positive from EDR scanner');
    await page.getByRole('button', { name: 'Submit new issue' }).click();
    await expect(page.getByRole('heading', { name: /false positive from edr scanner/i })).toBeVisible();
    await deleteRepository(page, name);
  });

  test('adds a file in the browser, finds it and reads its commit', async ({ page }) => {
    await signIn(page);
    const name = `e2e-files-${Date.now().toString(36)}`;
    await page.goto(`/${username}/new`);
    await page.getByLabel(/repository name/i).fill(name);
    await page.getByRole('button', { name: 'Create repository' }).click();
    await expect(page).toHaveURL(new RegExp(`/${username}/${name}$`));

    await page.getByRole('button', { name: 'Add file' }).click();
    await page.getByRole('menuitem', { name: 'Create new file' }).click();
    await page.getByLabel('File name').fill('rules/windows/certutil.sigma.yml');
    await page
      .getByLabel('File contents', { exact: true })
      .fill('title: Certutil download\nid: e2e-certutil\nlevel: medium\n');
    await page.getByLabel('Commit directly to the main branch').check();
    await page.getByRole('button', { name: 'Commit changes' }).click();
    await expect(page).toHaveURL(new RegExp(`/${name}/blob/rules/windows/certutil\\.sigma\\.yml$`));
    await expect(page.getByText('title: Certutil download')).toBeVisible();

    await page.getByRole('link', { name: 'Edit this file' }).click();
    await page
      .getByLabel('File contents', { exact: true })
      .fill('title: Certutil download (edited)\nid: e2e-certutil\nlevel: high\n');
    await page.getByLabel('Commit directly to the main branch').check();
    await page.getByRole('button', { name: 'Commit changes' }).click();
    await expect(page.getByText('title: Certutil download (edited)')).toBeVisible();

    await page.getByRole('link', { name: 'Update certutil.sigma.yml' }).first().click();
    await expect(page.getByRole('heading', { name: 'Update certutil.sigma.yml' })).toBeVisible();
    await expect(page.getByText('level: high', { exact: false })).toBeVisible();

    await page.goto(`/search/repositories?q=${name}`);
    await expect(page.getByRole('link', { name: `${username}/${name}` })).toBeVisible();

    await page.goto(`/${username}/${name}`);
    await page.getByRole('button', { name: /go to file/i }).click();
    await page.getByLabel('Go to file').fill('certutil');
    await expect(page.getByRole('option', { name: /certutil\.sigma\.yml/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/blob\/rules\/windows\/certutil\.sigma\.yml$/);
    await deleteRepository(page, name);
  });

  test('converts an XQL query (strict mode) end to end', async ({ page }) => {
    await signIn(page);
    await page.goto(`/${username}/conversions/new`);
    await page.getByLabel('From').selectOption('cortex-xsiam:xql');
    await page.getByLabel('To').selectOption('splunk:spl');
    await expect(page.getByLabel('XQL case sensitivity')).toBeVisible();
    await page.getByRole('button', { name: /insert a xql process-creation query/i }).click();
    await page.getByRole('button', { name: 'Convert' }).click();
    await expect(page.getByText('Succeeded', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel('Converted query')).toContainText('process_name="powershell.exe"');
  });

  test('workspace areas load', async ({ page }) => {
    await signIn(page);
    for (const [path, heading] of [
      [`/${username}/coverage`, /mitre att&ck coverage/i],
      [`/${username}/conversions`, /conversions/i],
      [`/${username}/deployments`, /deployments/i],
      [`/${username}/integrations`, /integrations/i],
      [`/${username}/settings/billing`, /plan & usage/i],
      ['/settings/tokens', /git tokens/i],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible();
    }
  });
});

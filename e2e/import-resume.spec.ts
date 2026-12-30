import { test, expect, type Page } from '@playwright/test';

// A reload mid-import used to restore rows as 'pending'/'resolving' with nothing left
// to restart them: they read "Looking up…" forever and blocked "Confirm".

const DRAFT_KEY = 'wanderlist:draft:dev-fixture-import';

// Two recorded hits (auto-accepted) and two queries with no match.
const LINES = ['fushimi inari', 'nishiki market', 'nowhere one', 'nowhere two'];

/** Every query sent to the geocoder from here on. */
function recordLookups(page: Page): string[] {
  const queries: string[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/api/geocode')) queries.push(req.postDataJSON().q);
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) queries.length = 0;
  });
  return queries;
}

async function skipUnmatchedAndConfirm(page: Page) {
  for (const raw of ['nowhere one', 'nowhere two']) {
    await page.getByRole('button', { name: `Skip — keep “${raw}” as plain text` }).click();
  }
  await page.getByRole('button', { name: 'Confirm 4 places' }).click();
  // Committing clears the saved draft.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)).toBeNull();
}

test('a reload mid-import carries on with the lookups, once each', async ({ page }) => {
  await page.goto('/dev/fixture/import');
  await page.getByLabel('One place per line').fill(LINES.join('\n'));

  const first = page.waitForResponse('**/api/geocode', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Add places' }).click();
  await first;

  // Listening before the reload, so that no restored lookup is missed; the navigation
  // then drops whatever the old page had sent.
  const afterReload = recordLookups(page);
  await page.reload();

  // The saved rows are back; without this the "Looking up" check could pass before they are.
  await expect(page.getByRole('button', { name: 'Confirm 4 places' })).toBeVisible();
  await expect(page.getByText('Looking up', { exact: false })).toHaveCount(0, { timeout: 20_000 });
  expect(afterReload.length).toBeGreaterThan(0);
  expect(new Set(afterReload).size).toBe(afterReload.length);

  await skipUnmatchedAndConfirm(page);
});

test('a draft that is already stuck recovers on the next visit', async ({ page }) => {
  await page.goto('/dev/fixture');
  await page.evaluate(
    ([key, lines]) => {
      const rows = lines.map((raw, i) => ({
        id: `stuck-${i}`,
        raw,
        state: i === 0 ? 'resolving' : 'pending',
        candidates: [],
        selectedIndex: null,
        decision: null,
        origin: 'line',
      }));
      localStorage.setItem(
        key,
        JSON.stringify({
          planId: 'dev-fixture-import',
          sourceKind: 'paste',
          rawText: lines.join('\n'),
          rows,
          createdAt: new Date().toISOString(),
        }),
      );
    },
    [DRAFT_KEY, LINES] as const,
  );

  const lookups = recordLookups(page);
  await page.goto('/dev/fixture/import');

  await expect(page.getByRole('button', { name: 'Confirm 4 places' })).toBeVisible();
  await expect(page.getByText('Looking up', { exact: false })).toHaveCount(0, { timeout: 20_000 });
  // React strict mode runs effects twice in development; each row is still asked once.
  expect(lookups.sort()).toEqual([...LINES].sort());

  await skipUnmatchedAndConfirm(page);
});

test('a row that is still looking up can be removed', async ({ page }) => {
  // Never answered, so the row stays in its looking-up state.
  await page.route('**/api/geocode', () => {});
  await page.goto('/dev/fixture/import');
  await page.getByLabel('One place per line').fill('fushimi inari');
  await page.getByRole('button', { name: 'Add places' }).click();

  const remove = page.getByRole('button', { name: 'Remove "fushimi inari" from this import' });
  await remove.focus();
  await page.keyboard.press('Enter');

  await expect(page.getByText('Looking up', { exact: false })).toHaveCount(0);
});

test('a file added while restored lookups run does not undo their answers', async ({ page }) => {
  await page.goto('/dev/fixture/import');
  const lookups = recordLookups(page);
  // Holds the file back until the lookups that started before it have finished.
  await page.route('**/api/parse-file', async (route) => {
    await expect(page.getByText('Looking up', { exact: false })).toHaveCount(0, { timeout: 20_000 });
    await route.fulfill({ json: { text: 'nowhere two' } });
  });

  await page.getByLabel('One place per line').fill('fushimi inari\nnowhere one');
  await page.getByRole('button', { name: 'Add places' }).click();
  await expect(page.getByRole('button', { name: 'Confirm 2 places' })).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'more.txt', mimeType: 'text/plain', buffer: Buffer.from('nowhere two') });

  await expect(page.getByRole('button', { name: 'Confirm 3 places' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Looking up', { exact: false })).toHaveCount(0, { timeout: 20_000 });
  expect(lookups.sort()).toEqual(['fushimi inari', 'nowhere one', 'nowhere two']);
});

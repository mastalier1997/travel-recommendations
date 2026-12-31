import { test, expect, type Page } from '@playwright/test';

// /dev/fixture/saving autosaves to a URL that only this spec answers, so it plays the
// database: it keeps what was written and refuses a version that has moved on.

type Saved = { places: { name: string }[]; version: number };

async function fakeDatabase(page: Page, { delayMs = 0 } = {}) {
  const writes: Saved[] = [];
  let version = 1;
  await page.route('**/dev/fixture/save', async (route) => {
    const input = route.request().postDataJSON() as Saved;
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (input.version !== version) return route.fulfill({ json: { ok: false, conflict: true } });
    version += 1;
    writes.push(input);
    await route.fulfill({ json: { ok: true, version } });
  });
  return {
    writes,
    names: () => writes.at(-1)?.places.map((p) => p.name) ?? [],
  };
}

async function removeStop(page: Page, name: string) {
  await page.getByRole('button', { name: new RegExp(`^Actions for stop \\d+, ${name}`) }).click();
  await page.getByRole('button', { name: 'Remove from plan' }).click();
}

const stop = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^Actions for stop \\d+, ${name}`) });

const saveError = (page: Page) => page.getByRole('alert').filter({ hasText: 'Could not save' });

/** Whether closing the tab now would ask first. */
const asksBeforeClosing = (page: Page) =>
  page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

test('a failed save shows an error, and reconnecting saves every change', async ({ page, context }) => {
  const db = await fakeDatabase(page);
  await page.goto('/dev/fixture/saving');

  await context.setOffline(true);
  await page.unroute('**/dev/fixture/save'); // offline: the request has to fail for real
  await removeStop(page, 'Nishiki Market');
  await expect(saveError(page)).toBeVisible();
  expect(await asksBeforeClosing(page)).toBe(true);

  const back = await fakeDatabase(page);
  await context.setOffline(false);
  await expect.poll(() => back.writes.length).toBe(1);
  expect(back.names()).not.toContain('Nishiki Market');
  await expect(saveError(page)).toHaveCount(0);
  expect(db.writes).toHaveLength(0);
  await expect.poll(() => asksBeforeClosing(page)).toBe(false);
});

test('the next change after a failed save sends the earlier one too', async ({ page }) => {
  await page.route('**/dev/fixture/save', (route) => route.abort('connectionfailed'));
  await page.goto('/dev/fixture/saving');
  await removeStop(page, 'Nishiki Market');
  await expect(saveError(page)).toBeVisible();

  await page.unroute('**/dev/fixture/save');
  const db = await fakeDatabase(page);
  await removeStop(page, 'Kiyomizu-dera');

  await expect.poll(() => db.writes.length).toBe(1);
  expect(db.names()).not.toContain('Nishiki Market');
  expect(db.names()).not.toContain('Kiyomizu-dera');
});

test('a change made while a save is in flight is saved after it, without a conflict', async ({ page }) => {
  const db = await fakeDatabase(page, { delayMs: 2500 });
  await page.goto('/dev/fixture/saving');

  const sent = page.waitForRequest('**/dev/fixture/save');
  await removeStop(page, 'Nishiki Market');
  await sent;
  await removeStop(page, 'Kiyomizu-dera');

  await expect.poll(() => db.writes.length, { timeout: 15_000 }).toBe(2);
  expect(db.names()).not.toContain('Kiyomizu-dera');
  await expect(page.getByText('This plan was changed somewhere else', { exact: false })).toHaveCount(0);
});

test('leaving at once still saves, and coming straight back shows the change', async ({ page }) => {
  const db = await fakeDatabase(page, { delayMs: 1500 });
  await page.goto('/dev/fixture/saving');
  await removeStop(page, 'Nishiki Market');

  // Client-side navigation, well inside the 1.5 s debounce.
  await page.getByRole('button', { name: /^Account:/ }).click();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.goBack();

  // Back before the save has even landed: still the newer plan, not the one first loaded.
  await expect(stop(page, 'Kiyomizu-dera')).toBeVisible();
  await expect(stop(page, 'Nishiki Market')).toHaveCount(0);
  await expect.poll(() => db.writes.length, { timeout: 10_000 }).toBe(1);
  expect(db.names()).not.toContain('Nishiki Market');

  // And a further change builds on that save rather than conflicting with it.
  await removeStop(page, 'Kiyomizu-dera');
  await expect.poll(() => db.writes.length, { timeout: 10_000 }).toBe(2);
  expect(db.names()).not.toContain('Nishiki Market');
});

test('closing the tab asks only while something is unsaved', async ({ page }) => {
  const db = await fakeDatabase(page);
  await page.goto('/dev/fixture/saving');
  await expect(stop(page, 'Nishiki Market')).toBeVisible();
  expect(await asksBeforeClosing(page)).toBe(false);

  await removeStop(page, 'Nishiki Market');
  expect(await asksBeforeClosing(page)).toBe(true);

  await expect.poll(() => db.writes.length).toBe(1);
  await expect.poll(() => asksBeforeClosing(page)).toBe(false);
});

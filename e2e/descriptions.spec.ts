import { test, expect, type Page, type Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Stops without a description are looked up through /api/describe. The spec answers
// that call itself, to choose which places have a source and when the answer arrives.

type Asked = { places: { id: string; name: string }[] };

const description = (text: string) => ({
  text,
  source: 'wikipedia',
  sourceUrl: null,
  lang: 'en',
  fetchedAt: '2026-08-01T09:00:00.000Z',
});

/** Describes every place except those named in `without`. */
async function answer(route: Route, without: string[] = []) {
  const { places } = route.request().postDataJSON() as Asked;
  const descriptions = Object.fromEntries(
    places.map((p) => [p.id, without.includes(p.name) ? null : description(`About ${p.name}.`)]),
  );
  await route.fulfill({ json: { descriptions } });
}

/** The fixture planners' stand-in database — see e2e/autosave.spec.ts. */
async function fakeDatabase(page: Page) {
  type Saved = { places: { name: string; description: { text: string } | null }[] };
  const writes: Saved[] = [];
  await page.route('**/dev/fixture/save', async (route) => {
    writes.push(route.request().postDataJSON() as Saved);
    await route.fulfill({ json: { ok: true, version: writes.length + 1 } });
  });
  return {
    writes,
    descriptionOf: (name: string) => writes.at(-1)?.places.find((p) => p.name === name)?.description?.text,
  };
}

async function addStop(page: Page, name: RegExp, query: string) {
  await page.getByRole('combobox', { name: /search a place/i }).fill(query);
  await page.getByRole('option', { name }).click();
}

const NEW_STOP = 'Nishiki Tenmangū Shrine';

test('opening a plan describes its stops, a few at a time, each asked once', async ({ page }) => {
  const batches: string[][] = [];
  await page.route('**/api/describe', async (route) => {
    batches.push((route.request().postDataJSON() as Asked).places.map((p) => p.id));
    await answer(route);
  });
  await page.goto('/dev/fixture/large-trip');

  const cards = page.locator('#stops').getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Stop / }) });
  await expect(cards.first()).toBeVisible();
  const total = await cards.count();
  await expect(page.locator('#stops').getByText(/^About /)).toHaveCount(total, { timeout: 20_000 });

  const ids = batches.flat();
  expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(5);
  expect(new Set(ids).size).toBe(ids.length);
});

test('a stop added by search is described, saved with the plan and exported', async ({ page }) => {
  const db = await fakeDatabase(page);
  await page.route('**/api/describe', (route) => answer(route));
  await page.goto('/dev/fixture/saving');
  await addStop(page, new RegExp(NEW_STOP, 'i'), 'Nishiki Tenmangū');

  await expect(page.getByText(`About ${NEW_STOP}.`)).toBeVisible();
  await expect.poll(() => db.descriptionOf(NEW_STOP)).toBe(`About ${NEW_STOP}.`);

  // Away and back: the stop still has it.
  await page.getByRole('button', { name: /^Account:/ }).click();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.goBack();
  await expect(page.getByText(`About ${NEW_STOP}.`)).toBeVisible();

  await page.getByRole('button', { name: 'Export' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'GeoJSON' }).click();
  expect(await readFile(await (await download).path(), 'utf8')).toContain(`About ${NEW_STOP}.`);
});

test('a place with no source stays as it is and is not asked for again', async ({ page }) => {
  let asked = 0;
  await page.route('**/api/describe', async (route) => {
    asked += 1;
    await answer(route, [NEW_STOP]);
  });
  const db = await fakeDatabase(page);
  await page.goto('/dev/fixture/saving');
  const answered = page.waitForResponse('**/api/describe');
  await addStop(page, new RegExp(NEW_STOP, 'i'), 'Nishiki Tenmangū');
  await answered;

  // Another change to the plan does not start another round.
  await page.getByRole('button', { name: /^Actions for stop 1,/ }).click();
  await page.getByRole('button', { name: 'Remove from plan' }).click();
  await expect.poll(() => db.writes.length).toBeGreaterThan(0);
  await page.waitForTimeout(1000);

  expect(asked).toBe(1);
  expect(db.descriptionOf(NEW_STOP)).toBeUndefined();
  await expect(page.getByText(`About ${NEW_STOP}.`)).toHaveCount(0);
});

test('changes made while descriptions are on their way are kept', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/describe', async (route) => {
    await held;
    await answer(route);
  });
  await page.goto('/dev/fixture/large-trip');

  const names = page.locator('#stops').getByRole('button', { name: /^Stop / });
  await expect(names.first()).toBeVisible();
  const before = await names.allTextContents();
  const strip = (s: string) => s.replace(/^Stop \d+ of \d+: /, '');

  // Remove the first two stops, then bring the second one back.
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: /^Actions for stop 1,/ }).click();
    await page.getByRole('button', { name: 'Remove from plan' }).click();
  }
  await page.getByRole('button', { name: 'Undo' }).click();
  release();

  await expect(page.locator('#stops').getByText(/^About /)).toHaveCount(before.length - 1, { timeout: 20_000 });
  expect((await names.allTextContents()).map(strip)).toEqual(before.slice(1).map(strip));
  await expect(page.getByText(`About ${strip(before[1])}.`)).toBeVisible();
});

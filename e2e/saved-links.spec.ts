import { test, expect, type Page } from '@playwright/test';
import { stubTiles } from './helpers';

const INSTAGRAM = 'https://www.instagram.com/popular/bandung-streetwear/';

const field = (page: Page) => page.getByLabel('Add a link or note');
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name });
const saved = (page: Page) => page.getByRole('tabpanel', { name: /^Links & notes/ });

async function stubTitle(page: Page, title: string | null) {
  await page.route('**/api/link-title', (route) => route.fulfill({ json: { title } }));
}

async function openSaved(page: Page, fixture = 'single-area') {
  await stubTiles(page);
  await page.goto(`/dev/fixture/${fixture}`);
  await tab(page, /^Links & notes/).click();
  await expect(field(page)).toBeVisible();
}

async function save(page: Page, text: string) {
  await field(page).fill(text);
  await saved(page).getByRole('button', { name: 'Save', exact: true }).click();
}

test('a pasted link is saved with its page title, site and note', async ({ page }) => {
  await stubTitle(page, 'Streetwear in Bandung');
  await openSaved(page);
  await expect(page.getByText('Nothing saved yet.', { exact: false })).toBeVisible();

  await save(page, `${INSTAGRAM} shops to look up`);
  const link = saved(page).getByRole('link', { name: /^Streetwear in Bandung/ });
  await expect(link).toHaveAttribute('href', INSTAGRAM);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(saved(page).getByText('instagram.com', { exact: true })).toBeVisible();
  await expect(saved(page).getByText('shops to look up', { exact: true })).toBeVisible();
  await expect(tab(page, /^Links & notes \(1\)$/)).toBeVisible();
  await expect(field(page)).toHaveValue('');
});

test('without a page title the name comes from the address', async ({ page }) => {
  await page.route('**/api/link-title', (route) => route.abort());
  await openSaved(page);
  await save(page, INSTAGRAM);
  await expect(saved(page).getByRole('link', { name: /^Bandung Streetwear/ })).toBeVisible();
});

test('text without a link is a note; it can be edited, deleted and brought back', async ({ page }) => {
  await openSaved(page);
  await save(page, 'Buy a SIM card');
  await expect(saved(page).getByRole('link')).toHaveCount(0);

  await page.getByRole('button', { name: 'Actions for Buy a SIM card' }).click();
  await page.getByRole('button', { name: 'Edit note' }).click();
  const edit = saved(page).getByRole('textbox', { name: 'Note', exact: true });
  await expect(edit).toBeFocused();
  await edit.fill('Buy two SIM cards');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(saved(page).getByText('Buy two SIM cards', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Actions for Buy two SIM cards' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(saved(page).getByText('Buy two SIM cards', { exact: true })).toHaveCount(0);
  const undo = saved(page).getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  await undo.click();
  await expect(saved(page).getByText('Buy two SIM cards', { exact: true })).toBeVisible();
});

test('a draft survives switching tabs, and the arrow keys switch them', async ({ page }) => {
  await openSaved(page);
  await field(page).fill('half a thought');
  await tab(page, /^Links & notes/).press('ArrowLeft');
  await expect(tab(page, /^Stops/)).toBeFocused();
  await expect(field(page)).toBeHidden();
  await tab(page, /^Stops/).press('ArrowRight');
  await expect(field(page)).toHaveValue('half a thought');
});

test('links and notes are saved with the plan', async ({ page }) => {
  await stubTitle(page, 'Streetwear in Bandung');
  const writes: { savedItems: { url: string | null; title: string | null }[]; places: unknown[] }[] = [];
  await page.route('**/dev/fixture/save', async (route) => {
    writes.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, version: writes.length + 1 } });
  });
  await openSaved(page, 'saving');
  await save(page, INSTAGRAM);
  await expect.poll(() => writes.at(-1)?.savedItems[0]).toMatchObject({ url: INSTAGRAM, title: 'Streetwear in Bandung' });
  expect(writes.at(-1)!.savedItems).toHaveLength(3); // the two the fixture starts with are kept
  expect(writes.at(-1)!.places.length).toBeGreaterThan(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });

  test('the tab opens the sheet, and adding works there', async ({ page }) => {
    await stubTitle(page, null);
    await stubTiles(page);
    await page.goto('/dev/fixture/single-area');
    await expect(page.getByRole('button', { name: 'Expand stops list' })).toBeVisible();

    const notes = tab(page, /^Links & notes/);
    expect((await notes.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await notes.click();
    await expect(page.getByRole('button', { name: 'Collapse links and notes' })).toBeVisible();
    await save(page, INSTAGRAM);
    await expect(saved(page).getByRole('link', { name: /^Bandung Streetwear/ })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  });

  test('the collapsed sheet still shows the tabs and the whole summary', async ({ page }) => {
    await stubTiles(page);
    await page.goto('/dev/fixture/multi-country'); // the tallest summary: it has the country bar
    await expect(page.getByRole('button', { name: 'Expand stops list' })).toBeVisible();
    const button = page.getByRole('button', { name: /^(Optimize route|Re-optimize)$/ });
    const b = (await button.boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(915);
  });
});

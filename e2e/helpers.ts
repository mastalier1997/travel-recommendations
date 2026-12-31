import type { Page } from '@playwright/test';

/** Keep the map deterministic and offline: an empty style, no tiles. */
export async function stubTiles(page: Page) {
  await page.route('https://tiles.openfreemap.org/**', (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
}

/** MOCK mode always solves the route, so stub the client's own call to get the failure banner. */
export async function stubOptimizeFailure(page: Page, body: Record<string, unknown>) {
  await page.route('**/api/optimize', (route) =>
    route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify(body) }),
  );
}

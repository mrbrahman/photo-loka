// The frame dialog's query field (pl-search-bar in field mode) and its
// preview. See docs/frames.md.
import { test, expect } from '@playwright/test';

const FIELD = 'pl-frame-dialog pl-search-bar';
const INPUT = `${FIELD} #input`;
const CHIPS = `${FIELD} pl-search-terms sl-tag`;
const COUNT = 'pl-frame-dialog #preview-count';
const TILES = 'pl-frame-dialog .preview-item';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const item = (i) => ({ albumDate: '2024-01-01', albumName: 'A', data: { id: `u${i}`, type: 'image' } });

// Answers the dialog's API calls. Returns the search requests it saw.
async function mockApi(page, { total = 3, items = 3, saved = [] } = {}) {
  const searches = [];
  await page.route('**/api/search', async (route) => {
    const body = route.request().postDataJSON();
    searches.push(body);
    await route.fulfill({ contentType: 'application/json',
      body: JSON.stringify({ total, items: Array.from({ length: Math.min(items, body.limit) }, (_, i) => item(i)) }) });
  });
  await page.route('**/api/getSearchSuggestions**', (route) => route.fulfill({ contentType: 'application/json',
    body: JSON.stringify({ people: [{ name: 'John Smith', uuid: 'f1', cluster_id: 'c1' }], places: [{ name: 'Pune' }] }) }));
  await page.route('**/api/getFaceThumbnail**', (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/getThumbnail**', (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/admin/updateFrame/**', async (route) => {
    saved.push(route.request().postDataJSON());
    await route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  return searches;
}

async function open(page, query) {
  await page.goto('/frame-dialog.html' + (query !== undefined ? `?q=${encodeURIComponent(query)}` : ''));
  await page.waitForFunction(() => window.ready === true);
}

const chips = (page) => page.locator(CHIPS).evaluateAll((els) => els.map((e) => e.dataset.raw));
const value = (page) => page.locator(FIELD).evaluate((el) => el.value);

test.describe('the query field', () => {
  test("shows the frame's query as chips", async ({ page }) => {
    await mockApi(page);
    await open(page, 'album:trip type:video');
    expect(await chips(page)).toEqual(['album:trip', 'type:video']);
  });

  test('Enter turns what is typed into chips and does not search', async ({ page }) => {
    await mockApi(page);
    await open(page, 'album:trip');
    const navigations = [];
    await page.evaluate(() => document.addEventListener('pl-search', (e) => { window.__searched = e.detail.text; }));
    await page.locator(INPUT).click();
    await page.keyboard.type('beach');
    await page.keyboard.press('Enter');
    expect(await chips(page)).toEqual(['album:trip', 'beach']);
    expect(await page.evaluate(() => window.__searched)).toBeUndefined();
    expect(await value(page)).toBe('album:trip beach');
  });

  test('removing a chip and switching to Any term only change the query', async ({ page }) => {
    await mockApi(page);
    await open(page, 'album:trip beach');
    await page.evaluate(() => document.addEventListener('pl-search', (e) => { window.__searched = e.detail.text; }));
    await page.locator(CHIPS).first().locator('[part="remove-button"]').click();
    expect(await chips(page)).toEqual(['beach']);
    await page.locator(INPUT).click();
    await page.keyboard.type('sunset ');
    await page.locator(`${FIELD} .match [data-val=OR]`).click();
    expect(await value(page)).toBe('beach sunset logical:or');
    expect(await page.evaluate(() => window.__searched)).toBeUndefined();
  });

  test('a face from the suggestions is added as a chip', async ({ page }) => {
    await mockApi(page);
    await open(page, '');
    await page.locator(INPUT).click();
    await page.locator(`${FIELD} .row-scroll[data-row=people] .face`).first().click();
    expect(await chips(page)).toEqual(['people:"John Smith"']);
  });

  test('suggestions follow the collection; All collections asks for all', async ({ page }) => {
    const urls = [];
    await mockApi(page);
    page.on('request', (r) => { if (r.url().includes('getSearchSuggestions')) urls.push(new URL(r.url()).search); });
    await open(page);
    await expect.poll(() => urls).toContain('?collection_id=1');
    await page.locator('pl-frame-dialog #collection').click();
    await page.locator('pl-frame-dialog sl-option[value=all]').click();
    await expect.poll(() => urls).toContain('');
  });

  test('has no search button (it never searches)', async ({ page }) => {
    await mockApi(page);
    await open(page, 'album:trip');
    await page.locator(INPUT).click();
    await page.keyboard.type('beach');
    await expect(page.locator(`${FIELD} #go`)).toBeHidden();
  });

  test('Escape closes the suggestions but not the dialog', async ({ page }) => {
    await mockApi(page);
    await open(page);
    await page.locator(INPUT).click();
    await expect(page.locator(`${FIELD} #panel`)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(`${FIELD} #panel`)).toBeHidden();
    expect(await page.locator('pl-frame-dialog sl-dialog#dialog').evaluate((d) => d.open)).toBe(true);
  });

  test('saving with no search terms is refused; Save sends the query', async ({ page }) => {
    const saved = [];
    await mockApi(page, { saved });
    await open(page, '');
    await page.locator('pl-frame-dialog #save-btn').click();
    await expect(page.locator('pl-frame-dialog #search-error')).toBeVisible();
    expect(saved).toEqual([]);

    await page.locator(INPUT).click();
    await page.keyboard.type('album:trip"');   // ':' adds the quotes; '"' steps over the closing one
    await page.locator('pl-frame-dialog #save-btn').click();   // still typed, not a chip yet: included
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0].search_str).toBe('album:"trip"');
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 700 } });
    test('the chips stay in the box', async ({ page }) => {
      await mockApi(page);
      await open(page, 'album:trip beach');
      await expect(page.locator(CHIPS).first()).toBeVisible();
    });
  });
});

test.describe('the preview', () => {
  test('shows the match count and the first thumbnails, asking for only 30', async ({ page }) => {
    const searches = await mockApi(page, { total: 1234, items: 30 });
    await open(page, 'album:trip');
    await expect(page.locator(COUNT)).toHaveText('1,234 items match');
    await expect(page.locator(`${TILES} img`)).toHaveCount(30);
    await expect(page.locator(`${TILES}.more`)).toHaveText('+1,204 more');
    expect(searches.at(-1)).toEqual({ collection_id: 1, searchText: 'album:trip', limit: 30 });
  });

  test('updates by itself after the query changes', async ({ page }) => {
    const searches = await mockApi(page, { total: 3, items: 3 });
    await open(page, 'album:trip');
    await expect(page.locator(COUNT)).toHaveText('3 items match');
    await page.locator(INPUT).click();
    await page.keyboard.type('beach ');
    await expect.poll(() => searches.at(-1)?.searchText).toBe('album:trip beach');
  });

  test('with no search terms it says what to do', async ({ page }) => {
    const searches = await mockApi(page);
    await open(page, '');
    await expect(page.locator('pl-frame-dialog #preview-row')).toHaveText(/Add a search term/);
    expect(searches).toEqual([]);
  });

  test('no matches', async ({ page }) => {
    await mockApi(page, { total: 0, items: 0 });
    await open(page, 'album:nothing');
    await expect(page.locator(COUNT)).toHaveText('0 items match');
    await expect(page.locator('pl-frame-dialog #preview-row')).toHaveText(/No items match/);
  });
});

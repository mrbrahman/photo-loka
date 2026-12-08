// The people (faces) and places rows in the search box's panel, and their
// people: / location: value suggestions. See docs/search.md ("The search box").
import { test, expect } from '@playwright/test';

const INPUT = 'pl-search-bar #input';
const CHIPS = 'pl-search-bar pl-search-terms sl-tag';
const PEOPLE = 'pl-search-bar .row-scroll[data-row=people]';
const PLACES = 'pl-search-bar .row-scroll[data-row=places]';

// A 1x1 PNG for the face thumbnails.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const person = (name, i) => ({ name, uuid: `u${i}`, cluster_id: `c${i}` });
const SOME = {
  people: [person('John Smith', 1), person('Alice', 2), person('Grandma', 3)],
  places: [{ name: 'Pune' }, { name: 'New York' }],
};

// Answers the suggestions API (and face thumbnails) for the page.
async function suggest(page, data, { status = 200, brokenFace = '' } = {}) {
  await page.route('**/api/getSearchSuggestions**', (route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) }));
  await page.route('**/api/getFaceThumbnail**', (route) =>
    route.request().url().includes(`uuid=${brokenFace}&`) && brokenFace
      ? route.fulfill({ status: 404 })
      : route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
}

async function open(page, query = '') {
  await page.goto('/search.html' + (query ? `?q=${encodeURIComponent(query)}` : ''));
  await page.waitForFunction(() => window.ready === true);
}

const chips = (page) => page.locator(CHIPS).evaluateAll((els) => els.map((e) => e.dataset.raw));
const searches = (page) => page.evaluate(() => window.__searches);

test('the empty panel shows People (faces only) and Places, after the quick filters', async ({ page }) => {
  await suggest(page, SOME);
  await open(page);
  await page.locator(INPUT).click();
  await expect(page.locator(`${PEOPLE} .face`)).toHaveCount(3);
  await expect(page.locator(`${PEOPLE} .face`).first()).toHaveAttribute('title', 'John Smith');
  await expect(page.locator(`${PEOPLE} .face`).first()).toHaveText('');            // no name shown
  await expect(page.locator(`${PLACES} .chip`)).toHaveText(['Pune', 'New York']);
  const sections = await page.locator('pl-search-bar .sec').allInnerTexts();
  expect(sections.map((t) => t.trim().split('\n')[0].toUpperCase()))
    .toEqual(['QUICK FILTERS', 'PEOPLE', 'PLACES']);
});

test('clicking a face adds a face chip; Enter searches for the person', async ({ page }) => {
  await suggest(page, SOME);
  await open(page);
  await page.locator(INPUT).click();
  await page.locator(`${PEOPLE} .face`, { has: page.locator('img') }).first().click();
  expect(await chips(page)).toEqual(['people:"John Smith"']);
  const chip = page.locator(CHIPS).first();
  await expect(chip).toHaveAttribute('title', /^John Smith/);
  await expect(chip.locator('img')).toHaveCount(1);                               // a face, not a name
  expect(await searches(page)).toEqual([]);
  await page.keyboard.press('Enter');
  expect(await searches(page)).toEqual(['people:"John Smith"']);
});

test('clicking a place adds a location chip', async ({ page }) => {
  await suggest(page, SOME);
  await open(page);
  await page.locator(INPUT).click();
  await page.locator(`${PLACES} .chip`, { hasText: 'New York' }).click();
  expect(await chips(page)).toEqual(['location:"New York"']);
});

test('a typed people: chip for a suggested person shows their face', async ({ page }) => {
  await suggest(page, SOME);
  await open(page, 'people:Alice beach');
  await expect(page.locator(CHIPS).first().locator('img')).toHaveCount(1);
  await expect(page.locator(CHIPS).nth(1).locator('img')).toHaveCount(0);
});

test('typing people: or location: suggests from the lists', async ({ page }) => {
  await suggest(page, SOME);
  await open(page);
  await page.locator(INPUT).click();
  await page.keyboard.type('people:sm');          // a word of "John Smith"
  const rows = page.locator('pl-search-bar .opt[data-act=value]');
  await expect(rows).toHaveText(['John Smith']);
  await rows.first().click();
  expect(await chips(page)).toEqual(['people:"John Smith"']);

  await page.keyboard.type('location:n');
  await expect(rows).toHaveText(['New York']);
});

test('no rows when there is nothing to suggest, or the request fails', async ({ page }) => {
  await suggest(page, { people: [], places: [] });
  await open(page);
  await page.locator(INPUT).click();
  await expect(page.locator('pl-search-bar .sec', { hasText: 'Quick filters' })).toBeVisible();
  await expect(page.locator('pl-search-bar .row-scroll')).toHaveCount(0);

  await page.unrouteAll();
  await suggest(page, {}, { status: 500 });
  await open(page);
  await page.locator(INPUT).click();
  await expect(page.locator('pl-search-bar .sec', { hasText: 'Quick filters' })).toBeVisible();
  await expect(page.locator('pl-search-bar .row-scroll')).toHaveCount(0);
});

test('a face that fails to load shows a person icon', async ({ page }) => {
  await suggest(page, SOME, { brokenFace: 'u2' });
  await open(page);
  await page.locator(INPUT).click();
  const alice = page.locator(`${PEOPLE} .face[title=Alice]`);
  await expect(alice.locator('sl-icon[name=person]')).toHaveCount(1);
});

test.describe('a long row scrolls sideways', () => {
  const MANY = { people: Array.from({ length: 20 }, (_, i) => person(`Person ${i}`, i)), places: [] };
  const track = (page) => page.locator(`${PEOPLE} .track`);
  const scrollLeft = (page) => track(page).evaluate((t) => t.scrollLeft);

  test('arrows show only where there is more, and scroll the row', async ({ page }) => {
    await suggest(page, MANY);
    await open(page);
    await page.locator(INPUT).click();
    const prev = page.locator(`${PEOPLE} .arrow.prev`);
    const next = page.locator(`${PEOPLE} .arrow.next`);
    await expect(next).toBeVisible();
    await expect(prev).toBeHidden();
    await next.click();
    await expect.poll(() => scrollLeft(page)).toBeGreaterThan(0);
    await expect(prev).toBeVisible();
  });

  test('a mouse wheel scrolls it sideways', async ({ page }) => {
    await suggest(page, MANY);
    await open(page);
    await page.locator(INPUT).click();
    await track(page).hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => scrollLeft(page)).toBeGreaterThan(0);
  });

  test('picking a face keeps the row where it was', async ({ page }) => {
    await suggest(page, MANY);
    await open(page);
    await page.locator(INPUT).click();
    await track(page).evaluate((t) => { t.scrollLeft = 200; });
    await page.locator(`${PEOPLE} .face[title="Person 8"]`).click();
    expect(await chips(page)).toEqual(['people:"Person 8"']);
    expect(await scrollLeft(page)).toBe(200);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 600 } });
    test('there are no arrows (swipe instead)', async ({ page }) => {
      await suggest(page, MANY);
      await open(page);
      await page.locator(INPUT).click();
      await expect(page.locator(`${PEOPLE} .face`).first()).toBeVisible();
      await expect(page.locator(`${PEOPLE} .arrow.next`)).toBeHidden();
    });
  });
});

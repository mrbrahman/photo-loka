// Typing behaviour of the search box (pl-search-bar) and its chips
// (pl-search-terms). See docs/search.md ("The search box").
import { test, expect } from '@playwright/test';

const INPUT = 'pl-search-bar #input';
const CHIPS = 'pl-search-bar pl-search-terms sl-tag';   // chips inside the box
const PHONE_CHIPS = '#terms sl-tag';                    // chip row under the header

async function open(page, query = '') {
  await page.goto('/search.html' + (query ? `?q=${encodeURIComponent(query)}` : ''));
  await page.waitForFunction(() => window.ready === true);
}

const value = (page) => page.locator(INPUT).inputValue();
const caret = (page) => page.locator(INPUT).evaluate((el) => el.selectionStart);
const chips = (page, sel = CHIPS) => page.locator(sel).evaluateAll((els) => els.map((e) => e.dataset.raw));
const searches = (page) => page.evaluate(() => window.__searches);
const left = (locator) => locator.evaluate((el) => el.getBoundingClientRect().left);

// Click the box and type, as a user would.
async function type(page, text) {
  await page.locator(INPUT).click();
  await page.keyboard.type(text);
}

// Click the first suggestion row for a key typed so far.
async function pickKey(page, typed) {
  await type(page, typed);
  await page.locator('pl-search-bar .opt[data-act=key]').first().click();
}

test.describe('quotes for free-text keys', () => {
  test('picking a key from the list inserts quotes with the cursor between', async ({ page }) => {
    await open(page);
    await pickKey(page, 'al');
    await expect(page.locator(INPUT)).toHaveValue('album:""');
    expect(await caret(page)).toBe(7);
  });

  test('picking filename also inserts quotes', async ({ page }) => {
    await open(page);
    await pickKey(page, 'filen');
    await expect(page.locator(INPUT)).toHaveValue('filename:""');
  });

  for (const [typed, expected, cursor] of [
    ['album:', 'album:""', 7],
    ['Tags:', 'Tags:""', 6],      // aliases and any letter case
    ['loc:', 'loc:""', 5],
    ['filename:', 'filename:""', 10],
    ['raw:', 'raw:""', 5],
  ]) {
    test(`typing "${typed}" adds quotes`, async ({ page }) => {
      await open(page);
      await type(page, typed);
      await expect(page.locator(INPUT)).toHaveValue(expected);
      expect(await caret(page)).toBe(cursor);
    });
  }

  for (const typed of ['type:', 'rating:', 'date:', 'al:', 'beach:']) {
    test(`typing "${typed}" adds no quotes`, async ({ page }) => {
      await open(page);
      await type(page, typed);
      await expect(page.locator(INPUT)).toHaveValue(typed);
    });
  }

  test('a colon in the middle of a term is left alone', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).fill('albumx');
    await page.locator(INPUT).evaluate((el) => { el.focus(); el.setSelectionRange(5, 5); });
    await page.keyboard.type(':');
    await expect(page.locator(INPUT)).toHaveValue('album:x');
  });

  test('typing the quotes yourself still works', async ({ page }) => {
    await open(page);
    await type(page, 'album:"trip to park"');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to park"');
  });

  test('a closing quote steps over the existing one, a space inside quotes does not stage', async ({ page }) => {
    await open(page);
    await pickKey(page, 'al');
    await page.keyboard.type('trip to park');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to park"');
    expect(await chips(page)).toEqual([]);
    await page.keyboard.type('"');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to park"');
  });

  test('Backspace between an empty pair of quotes removes both', async ({ page }) => {
    await open(page);
    await type(page, 'camera:');
    await expect(page.locator(INPUT)).toHaveValue('camera:""');
    await page.keyboard.press('Backspace');
    await expect(page.locator(INPUT)).toHaveValue('camera:');
  });
});

test.describe('a space outside quotes makes a chip', () => {
  test('words and quoted values become chips without searching', async ({ page }) => {
    await open(page);
    await type(page, 'album:"trip to park" beach ');
    await expect(page.locator(INPUT)).toHaveValue('');
    expect(await chips(page)).toEqual(['album:"trip to park"', 'beach']);
    expect(await searches(page)).toEqual([]);
  });

  test('several quoted terms typed by hand', async ({ page }) => {
    await open(page);
    await type(page, 'album:"trip to park" people:"john smith" tags:"a b" ');
    expect(await chips(page)).toEqual(['album:"trip to park"', 'people:"john smith"', 'tags:"a b"']);
  });

  test('an empty quoted term is dropped', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).fill('people:"" ');
    await expect(page.locator(INPUT)).toHaveValue('');
    expect(await chips(page)).toEqual([]);
  });

  test('picking a value from the list stages it', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).fill('type:');
    await page.locator('pl-search-bar .opt[data-act=value]').nth(1).click();
    expect(await chips(page)).toEqual(['type:video']);
  });
});

test.describe('Enter runs the search', () => {
  test('it searches the staged chips plus what is typed', async ({ page }) => {
    await open(page);
    await type(page, 'album:"trip to park" beach');
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['album:"trip to park" beach']);
    expect(await chips(page)).toEqual(['album:"trip to park"', 'beach']);
  });

  test('typed text is added to the running search', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach');
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['album:trip beach']);
  });

  test('Enter with nothing typed or staged does nothing', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, '');
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual([]);
  });
});

test.describe('Backspace and the (x) button', () => {
  test('Backspace in an empty box pulls the last chip back as text', async ({ page }) => {
    await open(page);
    await type(page, 'album:"trip to park" beach type:video ');
    await page.keyboard.press('Backspace');
    await expect(page.locator(INPUT)).toHaveValue('type:video');
    expect(await caret(page)).toBe('type:video'.length);   // not quoted: cursor at the end
    expect(await chips(page)).toEqual(['album:"trip to park"', 'beach']);
  });

  test('a quoted chip comes back with the cursor inside the quotes, ready to edit', async ({ page }) => {
    await open(page);
    await type(page, 'album:"trip to park" ');
    await page.keyboard.press('Backspace');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to park"');
    expect(await caret(page)).toBe('album:"trip to park"'.length - 1);

    await page.keyboard.type('s');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to parks"');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to par"');

    // a space inside the quotes does not stage; one after the closing quote does
    await page.keyboard.type(' x');
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to par x"');
    expect(await chips(page)).toEqual([]);
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    expect(await chips(page)).toEqual(['album:"trip to par x"']);
  });

  test('(x) clears the staged chips before the running search', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    expect(await chips(page)).toEqual(['album:trip', 'beach']);
    await page.locator('pl-search-bar #clear').click();
    expect(await chips(page)).toEqual(['album:trip']);
    expect(await searches(page)).toEqual([]);
    await page.locator('pl-search-bar #clear').click();
    expect(await searches(page)).toEqual(['']);   // an empty search = cleared
  });
});

test.describe('the panel fills the box; only Enter searches', () => {
  const preset = (page, label) => page.locator('pl-search-bar .chip[data-act=preset]', { hasText: label });

  for (const [label, term] of [['Portrait', 'raw:"aspectratio < 1"'], ['Landscape', 'raw:"aspectratio > 1"']]) {
    test(`${label} is added as a labelled chip and searches on Enter`, async ({ page }) => {
      await open(page);
      await page.locator(INPUT).click();
      await preset(page, label).click();
      await expect(page.locator(CHIPS)).toHaveText(label);
      expect(await searches(page)).toEqual([]);
      await page.keyboard.press('Enter');
      expect(await searches(page)).toEqual([term]);
    });
  }

  test('several quick filters can be added; the panel stays open', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');   // quick filters show when no word is half-typed
    await preset(page, '5 stars').click();
    await preset(page, 'Videos').click();
    await expect(page.locator('pl-search-bar #panel')).toBeVisible();
    expect(await chips(page)).toEqual(['album:trip', 'beach', 'rating:5', 'type:video']);
    expect(await searches(page)).toEqual([]);
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['album:trip beach rating:5 type:video']);
  });

  test('the date filters and the date picker share a line', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).click();
    const dateLine = page.locator('pl-search-bar .chips[data-group=date] .chip');
    await expect(dateLine).toHaveText(['Last year', 'This week in past years', 'Pick dates...']);
    await expect(page.locator('pl-search-bar .chips[data-group=item] .chip'))
      .toHaveText(['5 stars', 'Videos', 'Portrait', 'Landscape']);
  });

  test('a picked date range is added as a chip', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).click();
    await page.locator('pl-search-bar [data-act=pick-dates]').click();
    await page.locator('pl-search-bar #from').evaluate((el) => { el.value = '2025-06-01'; });
    await page.locator('pl-search-bar #to').evaluate((el) => { el.value = '2025-06-15'; });
    await page.locator('pl-search-bar #apply-dates').click();
    expect(await chips(page)).toEqual([`raw:"album_date >= '2025-06-01' and album_date <= '2025-06-15'"`]);
    expect(await searches(page)).toEqual([]);
  });

  test('a recent replaces the chips; Escape brings the old ones back', async ({ page }) => {
    await open(page);
    await type(page, 'beach type:video');
    await page.keyboard.press('Enter');                       // saved as a recent
    await page.evaluate(() => { document.querySelector('pl-search-bar').query = 'sunset'; });
    await page.locator(INPUT).click();
    await page.locator('pl-search-bar .opt[data-act=recent]').first().click();
    expect(await chips(page)).toEqual(['beach', 'type:video']);
    expect(await searches(page)).toEqual(['beach type:video']);   // only the first Enter
    await page.keyboard.press('Escape');
    expect(await chips(page)).toEqual(['sunset']);
  });

  test('a recent runs on Enter', async ({ page }) => {
    await open(page);
    await type(page, 'beach type:video');
    await page.keyboard.press('Enter');
    await page.evaluate(() => { document.querySelector('pl-search-bar').query = ''; });
    await page.locator(INPUT).click();
    await page.locator('pl-search-bar .opt[data-act=recent]').first().click();
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['beach type:video', 'beach type:video']);
  });

  test('a help example is added as a chip', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).click();
    await page.locator('pl-search-bar #opt-help').click();
    await page.locator('pl-search-bar .example', { hasText: 'type:video' }).click();
    expect(await chips(page)).toEqual(['type:video']);
    expect(await searches(page)).toEqual([]);
  });
});

test.describe('editing the chips of the running search', () => {
  const chip = (page, n) => page.locator(CHIPS).nth(n);

  test('clicking a chip turns it into text; Enter searches the edit', async ({ page }) => {
    await open(page, 'album:"trip to park" beach');
    await chip(page, 0).click({ position: { x: 25, y: 10 } });
    await expect(page.locator(INPUT)).toHaveValue('album:"trip to park"');
    expect(await caret(page)).toBe('album:"trip to park"'.length - 1);   // inside the quotes
    expect(await chips(page)).toEqual(['beach']);
    expect(await searches(page)).toEqual([]);                           // results unchanged until Enter

    await page.keyboard.type('s');
    await page.keyboard.press('Enter');
    // the edited term goes back where it was
    expect(await searches(page)).toEqual(['album:"trip to parks" beach']);
  });

  test('the text field opens where the chip was, between its neighbours', async ({ page }) => {
    await open(page, 'album:x people:y beach');
    await chip(page, 1).click({ position: { x: 25, y: 10 } });
    await expect(page.locator(INPUT)).toHaveValue('people:y');
    expect(await chips(page)).toEqual(['album:x', 'beach']);
    const x = await left(page.locator(INPUT));
    expect(x).toBeGreaterThan(await left(chip(page, 0)));   // after album:x
    expect(x).toBeLessThan(await left(chip(page, 1)));      // before beach
  });

  test('a term typed in the middle becomes a chip right there', async ({ page }) => {
    await open(page, 'album:x people:y beach');
    await chip(page, 1).click({ position: { x: 25, y: 10 } });
    await page.keyboard.press('Control+A');
    await page.keyboard.type('sunset ');
    expect(await chips(page)).toEqual(['album:x', 'sunset', 'beach']);
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['album:x sunset beach']);
  });

  test('Backspace takes the chip just before the text field, wherever it is', async ({ page }) => {
    await open(page, 'album:x people:y beach');
    await chip(page, 1).click({ position: { x: 25, y: 10 } });
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expect(page.locator(INPUT)).toHaveValue('album:x');
    expect(await chips(page)).toEqual(['beach']);
  });

  test('the x on a chip still removes it and searches', async ({ page }) => {
    await open(page, 'album:trip beach');
    await chip(page, 0).locator('[part="remove-button"]').click();
    expect(await searches(page)).toEqual(['beach']);
    await expect(page.locator(INPUT)).toHaveValue('');
  });

  test('Escape puts a chip taken out back, unchanged', async ({ page }) => {
    await open(page, 'album:trip beach');
    await chip(page, 1).click({ position: { x: 25, y: 10 } });
    await expect(page.locator(INPUT)).toHaveValue('beach');
    await page.keyboard.press('Escape');
    await expect(page.locator(INPUT)).toHaveValue('');
    expect(await chips(page)).toEqual(['album:trip', 'beach']);
    expect(await searches(page)).toEqual([]);
  });

  test('Escape on a chip from the middle puts it back in the middle', async ({ page }) => {
    await open(page, 'album:trip beach people:j');
    await chip(page, 1).click({ position: { x: 25, y: 10 } });
    await page.keyboard.press('Escape');
    expect(await chips(page)).toEqual(['album:trip', 'beach', 'people:j']);
    // and the text field is back at the end
    expect(await left(page.locator(INPUT))).toBeGreaterThan(await left(chip(page, 2)));
  });

  test('Backspace in an empty box takes out the last chip of the running search', async ({ page }) => {
    await open(page, 'album:trip beach');
    await page.locator(INPUT).click();
    await page.keyboard.press('Backspace');
    await expect(page.locator(INPUT)).toHaveValue('beach');
    expect(await chips(page)).toEqual(['album:trip']);
    expect(await searches(page)).toEqual([]);
    // delete the text and press Enter: that searches without the chip
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['album:trip']);
  });

  test('taking out the only chip and pressing Enter clears the search', async ({ page }) => {
    await open(page, 'album:trip');
    await page.locator(INPUT).click();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['']);
  });

  test('(x) clears the text, then puts the taken chip back', async ({ page }) => {
    await open(page, 'album:trip beach');
    await page.locator(INPUT).click();
    await page.keyboard.press('Backspace');
    await page.locator('pl-search-bar #clear').click();          // clears the text
    expect(await chips(page)).toEqual(['album:trip']);
    await page.locator('pl-search-bar #clear').click();          // puts the chip back
    expect(await chips(page)).toEqual(['album:trip', 'beach']);
    expect(await searches(page)).toEqual([]);
  });

  test('clicking a new (not yet searched) chip edits it too', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    await chip(page, 1).click({ position: { x: 25, y: 10 } });
    await expect(page.locator(INPUT)).toHaveValue('beach');
    expect(await chips(page)).toEqual(['album:trip']);
  });

  test('what was typed is kept as chips when another chip is clicked', async ({ page }) => {
    await open(page, 'album:trip beach');
    await type(page, 'sunset');
    await chip(page, 0).click({ position: { x: 25, y: 10 } });
    await expect(page.locator(INPUT)).toHaveValue('album:trip');
    expect(await chips(page)).toEqual(['beach', 'sunset']);
  });
});

test.describe('the search button', () => {
  const GO = 'pl-search-bar #go';

  test('is hidden while nothing is waiting to be searched', async ({ page }) => {
    await open(page, 'album:trip');
    await expect(page.locator(GO)).toBeHidden();
    await page.locator(INPUT).click();
    await expect(page.locator(GO)).toBeHidden();
  });

  test('shows for typed text and searches like Enter', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach');
    await expect(page.locator(GO)).toBeVisible();
    await page.locator(GO).click();
    expect(await searches(page)).toEqual(['album:trip beach']);
    await expect(page.locator(GO)).toBeHidden();
  });

  test('shows for new chips, such as a quick filter', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).click();
    await page.locator('pl-search-bar .chip[data-act=preset]', { hasText: 'Videos' }).click();
    await expect(page.locator(GO)).toBeVisible();
    await page.locator(GO).click();
    expect(await searches(page)).toEqual(['type:video']);
  });

  test('shows when a chip is taken out to edit, or AND/OR changes', async ({ page }) => {
    await open(page, 'album:trip beach');
    await page.locator(CHIPS).first().click({ position: { x: 25, y: 10 } });
    await expect(page.locator(GO)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(GO)).toBeHidden();

    await page.locator(INPUT).click();
    await page.locator('pl-search-bar .match [data-val=OR]').click();
    await expect(page.locator(GO)).toBeVisible();
  });

  test('an empty quoted term alone does not count', async ({ page }) => {
    await open(page);
    await type(page, 'album:');   // becomes album:""
    await expect(page.locator(INPUT)).toHaveValue('album:""');
    await expect(page.locator(GO)).toBeHidden();
  });
});

test.describe('AND / OR', () => {
  const MATCH = 'pl-search-bar .match';
  const modeChip = (page) => page.locator('pl-search-bar #mode');

  test('the box has no AND/OR switch, so adding chips does not shift the text field', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    await expect(page.locator('pl-search-bar pl-search-terms .logic')).toHaveCount(0);
    await expect(modeChip(page)).toBeHidden();
  });

  test('the panel offers the choice only with two or more terms', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, '');
    await expect(page.locator(MATCH)).toHaveCount(0);
    await page.keyboard.type('beach ');
    await expect(page.locator(MATCH)).toBeVisible();
    await expect(page.locator(`${MATCH} .seg.on`)).toHaveText('All terms');
  });

  test('"Any term" switches to OR (Enter searches) and shows an "Any of" chip; clicking it goes back', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    await page.locator(`${MATCH} [data-val=OR]`).click();
    expect(await searches(page)).toEqual([]);
    await expect(page.locator(`${MATCH} .seg.on`)).toHaveText('Any term');
    await page.keyboard.press('Enter');
    expect(await searches(page)).toEqual(['album:trip beach logical:or']);
    await expect(modeChip(page)).toHaveText('Any of');
    expect(await chips(page)).toEqual(['album:trip', 'beach']);   // logical: is not a chip

    await modeChip(page).click();
    expect(await searches(page)).toEqual(['album:trip beach logical:or', 'album:trip beach']);
    await expect(modeChip(page)).toBeHidden();
  });

  test('a recent OR search is labelled "Any of"', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    await page.locator(`${MATCH} [data-val=OR]`).click();
    await page.keyboard.press('Enter');
    await page.locator(INPUT).click();
    await expect(page.locator('pl-search-bar .recent-text').first()).toHaveText(/^Any of: album: trip/);
  });

  test('the panel shows OR as selected when it is on', async ({ page }) => {
    await open(page, 'album:trip beach logical:or');
    await type(page, '');
    await expect(page.locator(`${MATCH} .seg.on`)).toHaveText('Any term');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 500 } });

  test('staged chips show in the row under the header', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    expect(await chips(page, PHONE_CHIPS)).toEqual(['album:trip', 'beach']);
  });

  test('the panel is a card that leaves the gallery visible, and tapping outside closes it', async ({ page }) => {
    await open(page);
    await page.locator(INPUT).click();
    const panel = page.locator('pl-search-bar #panel');
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box.x).toBe(12);                          // inset from the edges like the header
    expect(390 - (box.x + box.width)).toBe(12);
    expect(box.y + box.height).toBeLessThan(500 - 100);   // only as tall as it needs
    await page.mouse.click(195, 480);                // tap the gallery below it
    await expect(panel).toBeHidden();
  });

  test('the box does not scroll the placeholder out of view', async ({ page }) => {
    await open(page);
    const scrolled = await page.locator('pl-search-bar').evaluate((bar) => bar.shadowRoot.getElementById('strip').scrollLeft);
    expect(scrolled).toBe(0);
  });

  test('the AND/OR switch stays in the chip row', async ({ page }) => {
    await open(page, 'album:trip beach');
    await expect(page.locator('#terms .logic')).toBeVisible();
  });

  test('tapping a chip in the row edits it in the box', async ({ page }) => {
    await open(page, 'album:trip beach');
    await page.locator(PHONE_CHIPS).first().click({ position: { x: 25, y: 10 } });
    await expect(page.locator(INPUT)).toHaveValue('album:trip');
    expect(await chips(page, PHONE_CHIPS)).toEqual(['beach']);
    expect(await searches(page)).toEqual([]);
  });

  test('removing a staged chip does not search', async ({ page }) => {
    await open(page, 'album:trip');
    await type(page, 'beach ');
    await page.locator('#terms').evaluate((row) =>
      row.shadowRoot.querySelectorAll('sl-tag')[1]
        .dispatchEvent(new CustomEvent('sl-remove', { bubbles: true, composed: true })));
    expect(await chips(page, PHONE_CHIPS)).toEqual(['album:trip']);
    expect(await searches(page)).toEqual([]);
  });
});

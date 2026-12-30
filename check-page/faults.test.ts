// Pages that are broken on purpose. They show that the check of the real pages can fail.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { look, watch } from './look.ts';

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

const document = (body: string, lang = 'en') =>
  `<!doctype html><html lang="${lang}"><head><meta name="viewport" content="width=device-width"><title>Page</title></head><body><main><h1>Page</h1>${body}</main></body></html>`;

async function problems(html: string): Promise<string> {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
  const page = await context.newPage();
  const errors = watch(page);
  await page.setContent(html);
  const found = [...errors, ...await look(page)].join('\n');
  await context.close();
  return found;
}

test('a good page has no problem', async () => {
  assert.equal(await problems(document('<p>Text</p>')), '');
});

const faults: [string, string, RegExp][] = [
  ['sideways scrolling', '<div style="width:500px;height:10px"></div>', /^Scrolls sideways/],
  ['an error in the console', '<script>console.error("Broken")</script>', /^Console: Broken/],
  ['a script that throws', '<script>throw new Error("Thrown")</script>', /^Script: Thrown/],
  ['text cut off by its box', '<p style="width:60px;overflow:hidden;white-space:nowrap">A long line of text</p>', /^Cut off: "A long line/],
  ['text cut off in a list that opens', '<details><summary>More</summary><p style="height:4px;overflow:hidden">Hidden line</p></details>', /^Cut off: "Hidden line/],
  ['text outside the window', '<p style="position:relative;left:-40px">Left of the page</p>', /^Cut off: "Left of/],
  ['low contrast', '<p style="color:#bbb">Pale</p>', /^Accessibility: text_contrast_sufficient/],
  ['targets that are too small and too close (WCAG 2.2)', '<a href="#a" style="display:inline-block;width:8px;height:8px;overflow:hidden" aria-label="a"></a><a href="#b" style="display:inline-block;width:8px;height:8px" aria-label="b"></a>', /Accessibility: target_spacing_sufficient/],
  ['a link without a name', '<a href="#a"></a>', /^Accessibility: a_text_purpose/],
  ['an image without a text', '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">', /^Accessibility: img_alt_valid/],
];

for (const [name, body, expected] of faults) {
  test(`finds ${name}`, async () => assert.match(await problems(document(body)), expected));
}

test('finds a page with an unknown language', async () => {
  assert.match(await problems(document('<p>Text</p>', 'nonsense!')), /^Accessibility: html_lang_valid/);
});

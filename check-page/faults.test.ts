// Pages that are broken on purpose. They show that the check of the real pages can fail.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { look, watch } from './look.ts';
import { keyboard, motion, overlaps, textSize, traces, unread } from './use.ts';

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
  ['text cut off by a box that scrolls sideways and is no strip of tabs', '<div style="width:60px;overflow-x:auto;white-space:nowrap">A long line of text</div>', /^Cut off: "A long line/],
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

// The same for the checks of the use of the page.
const HOST = 'https://page.test';

/** Opens a page of its own host, so that it can store something, and answers with what `check` finds. */
async function used(html: string, check: (page: Page) => Promise<string[]>, headers: Record<string, string> = {}): Promise<string> {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });
  try {
    await context.route('**/*', (route) => {
      const { pathname, host } = new URL(route.request().url());
      if (host === 'page.test' && pathname === '/') return route.fulfill({ body: html, contentType: 'text/html', headers });
      if (pathname === '/worker.js') return route.fulfill({ body: '', contentType: 'text/javascript' });
      return route.fulfill({ status: 204 });
    });
    const found = traces(context, HOST);
    const page = await context.newPage();
    await page.goto(`${HOST}/`);
    return [...await check(page), ...await found(page)].join('\n');
  } finally {
    await context.close();
  }
}

// A focus that can be seen, as the pages have it. The faults that take it away come after it.
const FOCUS = '<style>:focus-visible { outline: 3px solid #000 }</style>';
const list = '<details><summary>More</summary><p>Text</p></details>';

test('a page that can be used has no problem', async () => {
  assert.equal(await used(document(`${FOCUS}<a href="#a">One</a>${list}<a href="#b">Two</a>`), async (page) =>
    [...await keyboard(page), ...await overlaps(page), ...await motion(page)]), '');
});

const uses: [string, string, (page: Page) => Promise<string[]>, RegExp][] = [
  ['a text that stands only in a title', '<svg role="img" aria-label="Days"><title>1 May: 99%</title></svg>',
    (page) => unread(page, 'body', ['1 May: 99%']), /^Can't be read: 1 May/],
  ['a part that the keyboard skips', '<a href="#a" tabindex="-1">One</a><a href="#b">Two</a>', keyboard, /^Keyboard: Tab goes to a "Two" instead of a "One"/],
  ['an order that jumps back', '<div style="display:flex;flex-direction:column-reverse"><a href="#a">One</a><a href="#b">Two</a></div>', keyboard, /a "Two" comes after something/],
  ['a focus that can’t be seen', '<style>:focus-visible { outline: none }</style><a href="#a">One</a>', keyboard, /a "One" doesn't show that it has the focus/],
  ['a focus that is too pale', '<style>:focus-visible { outline: 3px solid #ddd }</style><a href="#a">One</a>', keyboard, /doesn't show that it has the focus/],
  ['a focus behind something', '<a href="#a">One</a><div style="position:fixed;inset:0;background:#fff"></div>', keyboard, /a "One" has the focus out of sight/],
  ['a list that doesn’t open', `${list}<script>document.querySelector("summary").onclick = (event) => event.preventDefault()</script>`, keyboard, /Enter doesn't open summary "More"/],
  ['a keyboard trap', '<a href="#a">One</a><a href="#b" id="b">Two</a><script>b.onkeydown = (event) => event.preventDefault()</script>', keyboard, /the focus is trapped at a "Two"/],
  ['text on top of text', '<p>First line</p><p style="margin-top:-30px">Second line</p>', overlaps, /^On top of each other: "First line" and "Second line"/],
  ['text on top of a picture', '<svg width="100" height="40"></svg><p style="margin-top:-30px">Text</p>', overlaps, /"Text" and a picture \(svg\)/],
  ['text that is cut off only when it is larger', '<p style="height:24px;overflow:hidden">Text</p>', async (page) => {
    assert.deepEqual(await look(page), []);
    await textSize(page, 32);
    return look(page);
  }, /^Cut off: "Text"/],
  ['an animation', '<style>p { animation: a 9s infinite } @keyframes a { to { opacity: .5 } }</style><p>Text</p>', motion, /p has an animation/],
  ['a transition', '<style>a { transition: color 1s }</style><a href="#a">One</a>', motion, /a has a transition/],
  ['smooth scrolling', '<style>html { scroll-behavior: smooth }</style>', motion, /html scrolls smoothly/],
  ['a cookie from a script', '<script>document.cookie = "seen=1"</script>', async () => [], /^Cookie set: seen/],
  ['local storage', '<script>localStorage.setItem("a", "1")</script>', async () => [], /local storage/],
  ['session storage', '<script>sessionStorage.setItem("a", "1")</script>', async () => [], /session storage/],
  ['a database', '<script>indexedDB.open("a")</script>', async () => [], /a database/],
  ['a cache', '<script>caches.open("a")</script>', async () => [], /a cache/],
  ['a service worker', '<script>navigator.serviceWorker.register("/worker.js")</script>', async (page) => {
    await page.evaluate(() => navigator.serviceWorker.ready);
    return [];
  }, /a service worker/],
  ['a request to another host', '<img alt="" src="https://elsewhere.test/pixel.png">', async () => [], /^Request to another host: https:\/\/elsewhere\.test\/pixel\.png/],
  ['a connection to another host', '<link rel="preconnect" href="https://elsewhere.test">', async () => [], /a connection to https:\/\/elsewhere\.test/],
];

for (const [name, body, check, expected] of uses) {
  test(`finds ${name}`, async () => assert.match(await used(document(FOCUS + body), check), expected));
}

test('finds text that only a script writes', async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.setContent(document('<p></p><script>document.querySelector("p").textContent = "All fine"</script>'));
  assert.deepEqual(await unread(page, 'body', ['All fine']), ['Can\'t be read: All fine']);
  await context.close();
});

test('finds a cookie from the server', async () => {
  assert.match(await used(document(''), async () => [], { 'set-cookie': 'seen=1' }), /^Cookie set: seen/);
});

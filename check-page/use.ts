// What a visitor needs beside the look: the keyboard, room for large text, no motion and no traces.
// Each check answers with one line for each thing that is wrong.
import type { BrowserContext, Page } from 'playwright';

/**
 * Goes through the page with Tab and back with Shift+Tab, and opens and closes each list that opens with
 * Enter and with Space. To be called on a page that was just loaded.
 */
export async function keyboard(page: Page): Promise<string[]> {
  const found: string[] = [];
  // Numbered in the order of the document, which is the order a reader expects.
  const parts = await page.evaluate(async () => {
    await document.fonts.ready;
    const usable = 'a[href], area[href], button, input:not([type=hidden]), select, textarea, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable], [onclick]';
    return [...document.querySelectorAll(usable)].filter((element) => element.checkVisibility()).map((element, index) => {
      element.setAttribute('data-part', String(index));
      return { name: `${element.localName} "${element.textContent!.trim().slice(0, 40)}"`, summary: element.localName === 'summary' };
    });
  });
  const at = () => page.evaluate(() => {
    const element = document.activeElement;
    return !element || element === document.body ? -1 : Number(element.getAttribute('data-part') ?? -2);
  });
  const name = (index: number) => parts[index]?.name ?? (index === -1 ? 'nothing' : 'something else');

  let before = { top: -Infinity, bottom: -Infinity, right: -Infinity };
  for (const [index, part] of parts.entries()) {
    await page.keyboard.press('Tab');
    const got = await at();
    if (got !== index) return [...found, `Keyboard: Tab goes to ${name(got)} instead of ${part.name}`];
    const focus = await page.evaluate(() => {
      const element = document.activeElement!;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
      const light = (color: string) => channels(color).slice(0, 3)
        .map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
        .reduce((sum, value, channel) => sum + value * [0.2126, 0.7152, 0.0722][channel]!, 0);
      // The outline stands around the element, on what is behind it.
      let behind = 'rgb(255, 255, 255)';
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const color = getComputedStyle(parent).backgroundColor;
        if ((channels(color)[3] ?? 1) > 0) { behind = color; break; }
      }
      const [low, high] = [light(style.outlineColor), light(behind)].sort((a, b) => a - b) as [number, number];
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        shown: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2 && (high + 0.05) / (low + 0.05) >= 3,
        reached: !!top && element.contains(top),
        top: box.top + scrollY, bottom: box.bottom + scrollY, left: box.left, right: box.right,
      };
    });
    if (!focus.shown) found.push(`Keyboard: ${part.name} doesn't show that it has the focus`);
    if (!focus.reached) found.push(`Keyboard: ${part.name} has the focus out of sight`);
    // Further down, or further right in the same line.
    const below = focus.top >= before.bottom - 1;
    const beside = focus.bottom > before.top && focus.left >= before.right - 1;
    if (!below && !beside) found.push(`Keyboard: ${part.name} comes after something that stands below or right of it`);
    before = focus;

    if (part.summary) {
      for (const key of ['Enter', 'Space']) {
        for (const open of [true, false]) {
          await page.keyboard.press(key);
          const is = await page.evaluate(() => (document.activeElement!.parentElement as HTMLDetailsElement).open);
          if (is !== open) found.push(`Keyboard: ${key} doesn't ${open ? 'open' : 'close'} ${part.name}`);
        }
      }
    }
  }
  // After the last part the focus leaves the page, or starts again at the first one.
  await page.keyboard.press('Tab');
  const after = await at();
  if (after !== -1 && after !== 0) found.push(`Keyboard: the focus is trapped at ${name(after)}`);
  if (after === 0) await page.keyboard.press('Shift+Tab');
  for (let index = parts.length - 1; index >= 0; index--) {
    // From outside the page, the first Shift+Tab comes back to the last part.
    if (index < parts.length - 1 || after !== 0) await page.keyboard.press('Shift+Tab');
    const got = await at();
    if (got !== index) return [...found, `Keyboard: Shift+Tab goes to ${name(got)} instead of ${parts[index]!.name}`];
  }
  return found;
}

/** Text that lies on other text or on a picture. Opens all lists first. */
export const overlaps = (page: Page) => page.evaluate(async () => {
  for (const list of document.querySelectorAll('details')) list.open = true;
  await document.fonts.ready;
  const boxes: { box: DOMRect; of: Node; name: string }[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = node.textContent!.trim();
    if (!text || !node.parentElement!.checkVisibility() || node.parentElement!.closest('svg')) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) boxes.push({ box, of: node, name: `"${text.slice(0, 40)}"` });
  }
  for (const picture of document.querySelectorAll('svg, img, progress, meter')) {
    if (picture.checkVisibility()) boxes.push({ box: picture.getBoundingClientRect(), of: picture, name: `a picture (${picture.localName})` });
  }
  const found: string[] = [];
  for (const [index, one] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      if (one.of === other.of) continue;
      // Two pixels come from rounding and from letters that reach out of their line.
      const x = Math.min(one.box.right, other.box.right) - Math.max(one.box.left, other.box.left);
      const y = Math.min(one.box.bottom, other.box.bottom) - Math.max(one.box.top, other.box.top);
      if (x > 2 && y > 2) found.push(`On top of each other: ${one.name} and ${other.name}`);
    }
  }
  return found;
});

/** Sets the size of text that a visitor chooses in the browser. It is 16 pixels unless changed. */
export async function textSize(page: Page, pixels: number): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  await session.send('Page.setFontSizes', { fontSizes: { standard: pixels, fixed: pixels } });
}

/** What moves or would move on its own or on use. To be called with reduced motion asked for. */
export const motion = (page: Page) => page.evaluate(() => {
  const found = document.getAnimations().map(() => 'Motion: an animation runs');
  for (const element of document.querySelectorAll('*')) {
    const name = element.localName;
    if (['marquee', 'blink', 'video', 'animate', 'animateTransform', 'animateMotion', 'set'].includes(name)) found.push(`Motion: <${name}>`);
    if (name === 'img' && /\.(gif|webp|apng)\b|^data:image\/(gif|webp|apng)/i.test(element.getAttribute('src')!)) found.push('Motion: a picture that can move');
    for (const part of ['', '::before', '::after', '::details-content']) {
      const style = getComputedStyle(element, part);
      const what = `${name}${part}`;
      if (style.animationName !== 'none') found.push(`Motion: ${what} has an animation`);
      if (style.transitionDuration.split(', ').some((time) => parseFloat(time) > 0)) found.push(`Motion: ${what} has a transition`);
      if (style.scrollBehavior === 'smooth') found.push(`Motion: ${what} scrolls smoothly`);
    }
  }
  return [...new Set(found)];
});

/**
 * Watches from now on for cookies and requests to other hosts. The answer is asked for after the page has
 * loaded, and then also says what the page has stored in the browser.
 */
export function traces(context: BrowserContext, origin: string): (page: Page) => Promise<string[]> {
  const found: string[] = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol !== 'data:' && url.origin !== origin) found.push(`Request to another host: ${url.href}`);
  });
  return async (page) => {
    await page.waitForLoadState('networkidle');
    // Those of the server and those of a script.
    for (const { name } of await context.cookies()) found.push(`Cookie set: ${name}`);
    const stored = await page.evaluate(async () => {
      const list: string[] = [];
      if (localStorage.length) list.push('local storage');
      if (sessionStorage.length) list.push('session storage');
      if ((await indexedDB.databases()).length) list.push('a database');
      if ((await caches.keys()).length) list.push('a cache');
      if ((await navigator.serviceWorker?.getRegistrations())?.length) list.push('a service worker');
      // A connection opened ahead of time is no request, but it reaches the other host all the same.
      for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~=preconnect], link[rel~=dns-prefetch]')) {
        if (new URL(link.href).origin !== location.origin) list.push(`a connection to ${link.href}`);
      }
      return list;
    });
    return [...found, ...stored.map((what) => `Stored or opened: ${what}`)];
  };
}

/**
 * The texts that can't be read in this part of the page. Lists that open count as read, because the keyboard
 * opens them without JavaScript. The text of a title or of a label for screen readers doesn't count.
 */
export async function unread(page: Page, selector: string, texts: string[]): Promise<string[]> {
  for (const summary of await page.locator(`${selector} summary`).all()) {
    if (!(await summary.evaluate((element) => (element.parentElement as HTMLDetailsElement).open))) await summary.press('Enter');
  }
  const shown = (await page.locator(selector).allInnerTexts()).join('\n').replace(/\s+/g, ' ');
  return texts.filter((text) => !shown.includes(text.replace(/\s+/g, ' '))).map((text) => `Can't be read: ${text}`);
}

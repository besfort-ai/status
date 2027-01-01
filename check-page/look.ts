import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';

/** Puts `ace` into the page: the accessibility rules as one script for browsers. */
const RULES = await readFile(fileURLToPath(import.meta.resolve('accessibility-checker-engine')), 'utf8');

/** What the rules answer, as far as it is used here. */
type Report = { results: { ruleId: string; value: [string, string]; message: string; snippet: string }[] };

/** The errors of the page, filled from now on. */
export function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`Console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`Script: ${error.message}`));
  return errors;
}

/** What is wrong with the look of the page as it is now, one line each. Opens all lists first. */
export async function look(page: Page): Promise<string[]> {
  const layout = await page.evaluate(async () => {
    for (const list of document.querySelectorAll('details')) list.open = true;
    await document.fonts.ready;
    const found: string[] = [];
    const { scrollWidth, clientWidth: width } = document.documentElement;
    if (scrollWidth > width) found.push(`Scrolls sideways: ${scrollWidth} pixels wide in a window of ${width}`);

    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    // One pixel more or less comes from rounding.
    const outside = (box: DOMRect, frame: DOMRect) => ({
      x: box.left < frame.left - 1 || box.right > frame.right + 1,
      y: box.top < frame.top - 1 || box.bottom > frame.bottom + 1,
    });
    const cut = (box: DOMRect, from: Element) => {
      // The strip of tabs scrolls sideways on purpose, so what is beside it can be reached. Only up and down counts there.
      const strip = from.closest('[role="tablist"]');
      const sideways = !!strip && getComputedStyle(strip).overflowX === 'auto';
      if (!sideways && (box.left < -1 || box.right > width + 1)) return true;
      for (let element: Element | null = from; element && element !== document.body; element = element.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(element);
        const out = outside(box, element.getBoundingClientRect());
        if ((out.x && overflowX !== 'visible' && element !== strip) || (out.y && overflowY !== 'visible')) return true;
      }
      return false;
    };
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const text = node.textContent!.trim();
      const parent = node.parentElement!;
      if (!text || !parent.checkVisibility()) continue;
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((box) => cut(box, parent))) found.push(`Cut off: "${text.slice(0, 60)}"`);
    }
    return found;
  });
  // Run this way, the script is not held back by the content security policy of the page.
  await page.evaluate(RULES);
  // WCAG 2.2 A and AA also holds the rules of the versions before it.
  const { results } = await page.evaluate<Report>('new ace.Checker().check(document, ["WCAG_2_2"])');
  // The rest are passed rules, advice, and questions that only a person can answer.
  const failed = results.filter(({ value }) => value[0] === 'VIOLATION' && value[1] === 'FAIL');
  return [...layout, ...failed.map(({ ruleId, message, snippet }) => `Accessibility: ${ruleId}, ${message}: ${snippet}`)];
}

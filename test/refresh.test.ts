import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

/** As much of an element as public/checks.js needs. */
class Element {
  nodeType = 1;
  nodeName: string;
  values: Record<string, string>;
  childNodes: Element[];
  classList = { remove: () => undefined, contains: () => false };
  style = {};
  textContent = '';

  constructor(nodeName: string, values: Record<string, string> = {}, ...childNodes: Element[]) {
    this.nodeName = nodeName;
    this.values = values;
    this.childNodes = childNodes;
  }

  get attributes() { return Object.entries(this.values).map(([name, value]) => ({ name, value })); }
  get offsetWidth() { return 0; }
  hasAttribute(name: string) { return name in this.values; }
  getAttribute(name: string) { return this.values[name] ?? null; }
  setAttribute(name: string, value: string) { this.values[name] = value; }
  removeAttribute(name: string) { delete this.values[name]; }
  isEqualNode(other: Element): boolean {
    return this.nodeName === other.nodeName && JSON.stringify(this.values) === JSON.stringify(other.values)
      && this.childNodes.length === other.childNodes.length && this.childNodes.every((node, index) => node.isEqualNode(other.childNodes[index]!));
  }
  insertBefore(node: Element, before: Element | null) {
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    return node;
  }
  copy(): Element { return new Element(this.nodeName, { ...this.values }, ...this.childNodes.map((node) => node.copy())); }
}

test('a list that was opened stays open when the page brings its results up to date', async () => {
  const details = (lines: number) => new Element('DETAILS', {}, ...Array.from({ length: lines }, () => new Element('LI')));
  const main = new Element('MAIN', {}, details(1));
  const header = new Element('HEADER');
  const fresh = new Element('MAIN', {}, details(2));
  const spare = new Element('P');
  const listeners: Record<string, (event: object) => void> = {};

  runInNewContext(readFileSync(`${import.meta.dirname}/../public/checks.js`, 'utf8'), {
    document: {
      body: new Element('BODY', {}, header, main),
      querySelector: (selector: string) => ({ header, main })[selector],
      addEventListener: (name: string, listener: (event: object) => void) => { listeners[name] = listener; },
      importNode: (node: Element) => node.copy(),
      dispatchEvent: () => true,
    },
    DOMParser: class {
      parseFromString() {
        return { title: '', querySelector: (selector: string) => ({ header: new Element('HEADER'), main: fresh, '#messages': spare })[selector] };
      }
    },
    Node: { ELEMENT_NODE: 1 }, WeakSet, Date, AbortController, setTimeout, clearTimeout,
    setInterval: () => 0,
    addEventListener: () => undefined,
    fetch: async () => new Response(''),
    location: { pathname: '/checks', search: '' },
    history: { replaceState: () => undefined },
  });
  // The button and the line below it are not part of this test.
  Object.assign(main, { querySelector: () => spare });

  const opened = main.childNodes[0]!;
  opened.setAttribute('open', '');
  const link = { pathname: '/checks', search: '' };
  listeners.click!({ target: { closest: () => link }, button: 0, preventDefault: () => undefined });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(main.childNodes[0], opened);
  assert.equal(opened.childNodes.length, 2);
  assert.equal(opened.hasAttribute('open'), true);
});

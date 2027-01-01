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

/** Runs public/checks.js on a page with this `main`. Each time it loads the page again, it finds `fresh`. */
function start(main: Element, fresh: Element, post: () => Promise<Response> = async () => new Response('')) {
  const header = new Element('HEADER');
  const button = new Element('BUTTON');
  const line = new Element('P');
  const listeners: Record<string, (event: object) => void> = {};
  const events: { type: string; detail?: { state?: string } }[] = [];
  /** What the script asked for, with the method and the address. */
  const requests: string[] = [];
  /** The addresses the script put into the bar at the top of the browser. */
  const addresses: string[] = [];

  runInNewContext(readFileSync(`${import.meta.dirname}/../public/checks.js`, 'utf8'), {
    document: {
      body: new Element('BODY', {}, header, main),
      querySelector: (selector: string) => ({ header, main })[selector],
      addEventListener: (name: string, listener: (event: object) => void) => { listeners[name] = listener; },
      importNode: (node: Element) => node.copy(),
      dispatchEvent: (event: CustomEvent) => events.push(event),
    },
    DOMParser: class {
      parseFromString() {
        return { title: '', querySelector: (selector: string) => ({ header: new Element('HEADER'), main: fresh, '#messages': line })[selector] };
      }
    },
    Node: { ELEMENT_NODE: 1 }, WeakSet, Date, AbortController, AbortSignal, CustomEvent, setTimeout, clearTimeout,
    setInterval: () => 0,
    addEventListener: () => undefined,
    fetch: async (url: string, { method = 'GET' }: RequestInit) => {
      requests.push(`${method} ${url}`);
      return method === 'POST' ? post() : new Response('');
    },
    location: { pathname: '/checks', search: '' },
    history: { replaceState: (_state: unknown, _title: string, url: string) => addresses.push(url) },
  });
  Object.assign(main, { querySelector: (selector: string) => ({ 'form button': button, '#test': line })[selector] });
  return { listeners, button, line, events, requests, addresses };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a list that was opened stays open when the page brings its results up to date', async () => {
  const details = (lines: number) => new Element('DETAILS', {}, ...Array.from({ length: lines }, () => new Element('LI')));
  const main = new Element('MAIN', {}, details(1));
  const { listeners } = start(main, new Element('MAIN', {}, details(2)));

  const opened = main.childNodes[0]!;
  opened.setAttribute('open', '');
  const link = { pathname: '/checks', search: '' };
  listeners.click!({ target: { closest: () => link }, button: 0, preventDefault: () => undefined });
  await settled();

  assert.equal(main.childNodes[0], opened);
  assert.equal(opened.childNodes.length, 2);
  assert.equal(opened.hasAttribute('open'), true);
});

test('Show more keeps the view with the messages in the address, so it is open again after a reload', () => {
  const { listeners, addresses } = start(new Element('MAIN'), new Element('MAIN'));
  const link = { pathname: '/checks', search: '?messages=all', hash: '#messages' };
  listeners.click!({ target: { closest: () => link }, button: 0, preventDefault: () => undefined });
  assert.deepEqual(addresses, ['/checks?messages=all#tab-alerts']);
});

const telegram = (accepted: boolean) => ({ name: 'Telegram', accepted });
const webhook = (accepted: boolean) => ({ name: 'the webhook', accepted });
const UNCLEAR = 'It isn’t clear whether the test went out. Look whether it arrived before you send another one.';

const answers: [name: string, post: () => Response, text: string, state: 'sent' | 'failed'][] = [
  ['both ways accepted it', () => Response.json({ accepted: true, ways: [telegram(true), webhook(true)] }),
    'Accepted by Telegram and the webhook.', 'sent'],
  ['only Telegram accepted it', () => Response.json({ accepted: false, ways: [telegram(true), webhook(false)] }),
    'Accepted by Telegram. Not accepted by the webhook.', 'failed'],
  ['only the webhook accepted it', () => Response.json({ accepted: false, ways: [telegram(false), webhook(true)] }),
    'Accepted by the webhook. Not accepted by Telegram.', 'failed'],
  ['neither way accepted it', () => Response.json({ accepted: false, ways: [telegram(false), webhook(false)] }),
    'Not accepted by Telegram and the webhook.', 'failed'],
  ['the webhook is the only way and accepted it', () => Response.json({ accepted: true, ways: [webhook(true)] }),
    'Accepted by the webhook.', 'sent'],
  ['the webhook is the only way and didn’t accept it', () => Response.json({ accepted: false, ways: [webhook(false)] }),
    'Not accepted by the webhook.', 'failed'],
  ['there is no webhook and Telegram accepted it', () => Response.json({ accepted: true }),
    'Sent. Telegram accepted the message.', 'sent'],
  ['there is no webhook and Telegram didn’t accept it', () => Response.json({ accepted: false }),
    'Not sent. Telegram didn’t accept the message.', 'failed'],
  ['the sign-in has run out', () => new Response('', { status: 401 }), 'Not sent. Your sign-in has run out.', 'failed'],
  ['the server answers with an error', () => new Response('', { status: 503 }), UNCLEAR, 'failed'],
  ['no answer comes', () => { throw new TypeError('Failed to fetch'); }, UNCLEAR, 'failed'],
];

for (const [name, post, text, state] of answers) {
  test(`the line below the test button when ${name}`, async () => {
    let release = () => undefined as void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const { listeners, button, line, events, requests } = start(new Element('MAIN'), new Element('MAIN'), () => waiting.then(post));
    const states = () => events.filter(({ type }) => type === 'checks:test').map(({ detail }) => detail?.state);
    let prevented = 0;
    const form = { action: '/checks/test', matches: (selector: string) => selector === '#messages form' };
    const submit = () => listeners.submit!({ target: form, preventDefault: () => { prevented += 1; } });

    submit();
    submit();
    assert.deepEqual([button.textContent, button.getAttribute('aria-disabled'), line.textContent], ['Sending…', 'true', '']);
    assert.deepEqual(states(), ['sending']);
    release();
    await settled();

    assert.equal(line.textContent, text);
    assert.deepEqual(states(), ['sending', state]);
    assert.deepEqual([button.textContent, button.hasAttribute('aria-disabled')], ['Send a test', false]);
    assert.equal(prevented, 2, 'the browser doesn’t send the form itself');
    assert.deepEqual(requests, ['POST /checks/test', 'GET /checks'], 'one test, and then the page with the new message');
  });
}

// Keeps the page with all checks up to date without loading it again, so nothing on it jumps.
// With scripts turned off, the page loads again every minute.
{
  const EVERY = 60_000;
  const RETRY = 10_000;
  const TIMEOUT = 15_000;
  /** Results that were loaded longer ago than this are no longer shown as current. */
  const OLD = 150_000;

  const header = document.querySelector('header');
  const main = document.querySelector('main');
  const version = (page) => page.querySelector('meta[name="version"]')?.content;

  /** Everything the server sent. Whatever another script adds to the page is not in here and stays as it is. */
  const own = new WeakSet();
  const claim = (node) => {
    own.add(node);
    node.childNodes.forEach(claim);
    return node;
  };
  claim(document.body);

  let loaded = Date.now();
  let next = loaded + EVERY;
  let failures = 0;
  let stale = false;
  let sending = false;
  let answer = '';
  let request;

  const tell = (name, detail) => document.dispatchEvent(new CustomEvent(`checks:${name}`, { detail }));

  function sync(have, want) {
    // Whether a list is open is up to whoever reads the page.
    const kept = (name) => have.nodeName === 'DETAILS' && name === 'open';
    for (const { name } of [...have.attributes]) if (!want.hasAttribute(name) && !kept(name)) have.removeAttribute(name);
    for (const { name, value } of want.attributes) if (have.getAttribute(name) !== value) have.setAttribute(name, value);
    syncChildren(have, want);
  }

  /** Changes only what is different, so marked text, focus and scroll position stay. */
  function syncChildren(have, want) {
    const old = [...have.childNodes].filter((node) => own.has(node));
    const fresh = [...want.childNodes];
    let at = 0;
    let last;
    const add = (node) => {
      last = have.insertBefore(claim(document.importNode(node, true)), old[at] ?? last?.nextSibling ?? null);
    };
    const keep = () => { last = old[at++]; };

    fresh.forEach((node, index) => {
      const here = old[at];
      if (!here) return add(node);
      if (here.isEqualNode(node)) return keep();
      if (node.nodeType === Node.ELEMENT_NODE) {
        const later = old.findIndex((other, position) => position > at && other.isEqualNode(node));
        if (later > 0) {
          while (at < later) old[at++].remove();
          return keep();
        }
      }
      const comesLater = here.nodeType === Node.ELEMENT_NODE && fresh.some((other, position) => position > index && other.isEqualNode(here));
      if (comesLater || here.nodeName !== node.nodeName) return add(node);
      if (here.nodeType === Node.ELEMENT_NODE) sync(here, node);
      else here.nodeValue = node.nodeValue;
      keep();
    });
    old.slice(at).forEach((node) => node.remove());
  }

  // The views. Without scripts they all stand below each other, and the links at the top jump to them.
  const tabs = document.querySelector('.tabs');
  const named = (hash) => hash === '#messages' ? 'alerts' : /^#tab-(overview|health|quotas|queue|alerts)$/.exec(hash ?? '')?.[1];
  let view = named(location.hash) ?? 'overview';

  function select() {
    if (!tabs) return;
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Views');
    for (const tab of tabs.querySelectorAll('a')) {
      const id = tab.getAttribute('href').slice(5);
      const panel = document.getElementById(`tab-${id}`);
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(id === view));
      tab.setAttribute('aria-controls', `tab-${id}`);
      tab.setAttribute('tabindex', id === view ? '0' : '-1');
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', `link-${id}`);
      panel.hidden = id !== view;
    }
  }

  function choose(id, focus) {
    view = id;
    history.replaceState(history.state, '', `${location.pathname}${location.search}#tab-${id}`);
    select();
    if (focus) document.getElementById(`link-${id}`).focus({ preventScroll: true });
    reveal();
  }

  /** Scrolls the strip of tabs sideways until the chosen one is in it. The page stays where it is. */
  function reveal() {
    const tab = document.getElementById(`link-${view}`);
    const left = tab.offsetLeft - tabs.offsetLeft;
    tabs.scrollLeft = Math.max(Math.min(tabs.scrollLeft, left), left + tab.offsetWidth - tabs.clientWidth);
  }

  if (tabs) {
    select();
    reveal();
    addEventListener('hashchange', () => {
      view = named(location.hash) ?? view;
      select();
      reveal();
    });
    main.addEventListener('click', (event) => {
      const id = named(event.target.closest?.('a[href^="#tab-"]')?.getAttribute('href'));
      if (!id || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      choose(id, true);
    });
    tabs.addEventListener('keydown', (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const all = [...tabs.querySelectorAll('a')];
      const at = all.indexOf(event.target);
      const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: all.length - 1, ' ': at }[event.key];
      if (at < 0 || to === undefined) return;
      event.preventDefault();
      choose(all[(to + all.length) % all.length].getAttribute('href').slice(5), true);
    });
  }

  const write = (element, text) => {
    element.textContent = text;
    claim(element);
  };

  /** The button and the line below it while a test is on its way, and after it. */
  function showTest() {
    const button = main.querySelector('form button');
    if (sending) {
      button.style.minWidth = `${button.offsetWidth}px`;
      button.setAttribute('aria-disabled', 'true');
    } else {
      button.removeAttribute('aria-disabled');
    }
    write(button, sending ? 'Sending…' : 'Send a test');
    write(main.querySelector('#test'), answer);
  }

  function show(page) {
    if (version(page) !== version(document) && !sending) return location.reload();
    document.title = page.title;
    sync(header, page.querySelector('header'));
    main.classList.remove('old');
    syncChildren(main, page.querySelector('main'));
    // What the server sends has no view chosen, so the choice is put back at once.
    select();
    showTest();
    const results = page.querySelector('#results');
    if (results) tell('update', JSON.parse(results.textContent));
  }

  /** Says instead of the heading that the results are old. The next good answer puts everything back. */
  function showOld(heading, text, link) {
    // Said once. Saying it again would take the focus off the link and make screen readers repeat it.
    if (header.classList.contains('old') && document.title === heading) return;
    document.title = heading;
    header.className = 'intro old';
    main.classList.add('old');
    const line = header.querySelector('p');
    const from = header.querySelector('.from')?.textContent ?? line.dataset.from;
    line.dataset.from = from;
    line.setAttribute('role', 'status');
    write(header.querySelector('h1'), heading);
    line.textContent = `${text} The results below are from ${from}. `;
    if (link) {
      const again = document.createElement('a');
      again.href = location.pathname + location.search;
      again.textContent = link;
      line.append(again);
    }
    claim(line);
  }

  function failed(signedOut, asked) {
    failures += 1;
    next = Date.now() + (failures === 1 ? RETRY : EVERY);
    if (!signedOut && !asked && failures === 1 && Date.now() - loaded < OLD) return;
    if (signedOut) showOld('Signed out', 'Your sign-in has run out.', 'Sign in again');
    else showOld('Not up to date', 'The newest results can’t be loaded. This page keeps trying.', 'Load the page again');
    if (!stale) tell('stale');
    stale = true;
  }

  /** Loads the page in the background. A newer call takes the place of one that is still running. */
  async function load({ asked = false } = {}) {
    request?.abort();
    const mine = request = new AbortController();
    const timeout = setTimeout(() => mine.abort(), TIMEOUT);
    const slow = setTimeout(() => {
      if (mine === request && !stale && Date.now() - loaded > OLD) showOld('Loading the newest results', 'One moment.');
    }, 700);
    const begun = Date.now();
    let page;
    let signedOut = false;
    try {
      // The sign-in is on another address, so an answer that leads there means that it has run out.
      const response = await fetch(location.pathname + location.search, { redirect: 'manual', cache: 'no-store', signal: mine.signal });
      signedOut = response.type === 'opaqueredirect' || response.status === 401;
      if (response.ok) page = new DOMParser().parseFromString(await response.text(), 'text/html');
    } catch {
      // No answer: handled below like any other answer that isn't the page.
    }
    clearTimeout(timeout);
    clearTimeout(slow);
    if (mine !== request) return;
    request = undefined;
    if (!page?.querySelector('#messages')) return failed(signedOut, asked);
    // The time it was asked for: when a computer sleeps in between, the answer can be hours old.
    loaded = begun;
    next = loaded + EVERY;
    failures = 0;
    stale = false;
    show(page);
  }

  function look() {
    if (document.hidden || request || sending || Date.now() < next) return;
    answer = '';
    load();
  }
  setInterval(look, 5000);
  document.addEventListener('visibilitychange', look);
  addEventListener('online', () => { if (failures) next = 0; look(); });

  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('#messages a');
    if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    // The messages are in this view. With it in the address, it is open again when the page loads again.
    history.replaceState(history.state, '', `${link.pathname}${link.search}#tab-alerts`);
    load({ asked: true });
  });

  document.addEventListener('submit', async (event) => {
    if (!event.target.matches('#messages form')) return;
    event.preventDefault();
    if (sending) return;
    sending = true;
    answer = '';
    showTest();
    tell('test', { state: 'sending' });
    let accepted;
    let ways;
    let signedOut = false;
    try {
      const response = await fetch(event.target.action, {
        method: 'POST', headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
      });
      signedOut = response.type === 'opaqueredirect' || response.status === 401;
      if (response.ok) ({ accepted, ways } = await response.json());
    } catch {
      // No answer, so nobody knows whether the message went out.
    }
    sending = false;
    const by = (wanted) => ways.filter((way) => way.accepted === wanted).map(({ name }) => name).join(' and ');
    answer = ways ? [by(true) && `Accepted by ${by(true)}.`, by(false) && `Not accepted by ${by(false)}.`].filter(Boolean).join(' ')
      : accepted ? 'Sent. Telegram accepted the message.'
      : accepted === false ? 'Not sent. Telegram didn’t accept the message.'
      : signedOut ? 'Not sent. Your sign-in has run out.'
      : 'It isn’t clear whether the test went out. Look whether it arrived before you send another one.';
    showTest();
    tell('test', { state: accepted ? 'sent' : 'failed' });
    load();
  });
}

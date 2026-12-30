# Status

**A status page for your services, and a message on your phone when one of them is down.**

![The page says "All systems operational". Then a message arrives on the phone, "Shop: down since 14:04", and the page turns red. Four minutes later a second message says that the shop is back, and the page is green again.](.github/preview.gif)

Ours is live at [status.besfort.ai](https://status.besfort.ai).

- Checks every two minutes, and again before it raises an alarm
- One message when a service goes down, one when it is back, and a short summary every Monday
- Uptime and outages of the last 90 days
- A message before a certificate, domain or key runs out, on the day you enter
- A second page only for you, with response times and the reason for each outage
- Light and dark, as your system is set or as the visitor chooses. The choice stays in their browser
- No cookies and no trackers on the public page, and it works without JavaScript

## Make it yours

You need Node.js 26 or newer and a Cloudflare account with your domain in it. For the messages you also need Telegram or [an address of your own](docs/setup.md#send-the-messages-to-your-own-address).

1. Copy this repo and run `npm install`.
2. Put your name, address, description, links and services in [`src/config.ts`](src/config.ts).
3. Replace the logo in `src/logo.ts` and the pictures in `public/`. The colors are in `public/style.css`.
4. Run `npm run dev` to see it on your computer. Open `http://localhost:8787/__scheduled` to run a check, and load the page again after a minute.
5. [Put it online](docs/setup.md).

Do you have an older copy? [Bring it up to date](docs/setup.md#bring-your-copy-up-to-date) and keep its history.

## Check the look of the page

`npm run check-page` opens the public page, `/checks` and the page for when the status can't be shown in Chromium, with made-up results, at 1280, 390 and 320 pixels, on a light and on a dark system. It fails when a page scrolls sideways, cuts off text, writes an error to the console or breaks a WCAG 2.2 A or AA rule that a program can test. It also tries the public page as some visitors use it: without JavaScript, with the keyboard alone, at 200% zoom, with text twice as large, with reduced motion and with forced colours. It chooses each theme with the switch, also from another tab and when the browser stores nothing, and checks that a print is always light. And it fails when the page, `/feed.xml` or `/status.json` sets a cookie, stores something in the browser without a choice of theme or asks another host for anything. The rules come from IBM's [accessibility-checker-engine](https://github.com/IBMa/equal-access) (Apache 2.0). Run `npm ci` first. The first run downloads Chromium. What it needs is in `check-page/`, so the page itself gets no new package.

## License

MIT, see [LICENSE](LICENSE). The Inter font is under the SIL Open Font License, see [public/fonts/OFL.txt](public/fonts/OFL.txt). The Besfort name and logo are not included, see [TRADEMARKS.md](TRADEMARKS.md).

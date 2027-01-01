# Status

**A status page for your services, and a message on your phone when one of them is down.**

![The page says "All systems operational". Then a message arrives on the phone, "Shop: down since 14:04", and the page turns red. Four minutes later a second message says that the shop is back, and the page is green again.](.github/preview.gif)

Ours is live at [status.besfort.ai](https://status.besfort.ai).

- Checks every two minutes, and again before it raises an alarm
- One message when a service goes down, one when it is back, and a short summary every Monday
- Uptime and outages of the last 90 days
- A message before a certificate, domain or key runs out, on the day you enter
- A message when [telemetry you send](docs/setup.md#send-telemetry-about-your-agents) shows that an agent is out of quota or idle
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

`npm run check-page` checks the public page, `/checks`, and the unavailable page in Chromium across desktop and mobile viewports in light and dark mode. It verifies layout, console cleanliness, WCAG 2.2 A/AA rules via IBM's [accessibility-checker-engine](https://github.com/IBMa/equal-access) (Apache 2.0), keyboard navigation, zoom, reduced motion, forced colors, theme switching, and that no cookies, unexpected storage, or third-party requests occur. Run `npm ci` first; the first run downloads Chromium.

## License

MIT, see [LICENSE](LICENSE). The Inter font is under the SIL Open Font License, see [public/fonts/OFL.txt](public/fonts/OFL.txt). The Besfort name and logo are not included, see [TRADEMARKS.md](TRADEMARKS.md).

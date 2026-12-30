# Status

**A status page for your services, and a message on your phone when one of them is down.**

![The page says "All systems operational". Then a message arrives on the phone, "Shop: down since 14:04", and the page turns red. Four minutes later a second message says that the shop is back, and the page is green again.](.github/preview.gif)

Ours is live at [status.besfort.ai](https://status.besfort.ai).

- Checks every two minutes, and again before it raises an alarm
- One message when a service goes down, one when it is back, and a short summary every Monday
- Uptime and outages of the last 90 days
- A second page only for you, with response times and the reason for each outage
- No cookies and no trackers on the public page, and it works without JavaScript

## Make it yours

You need Node.js 26 or newer and a Cloudflare account with your domain in it. For the messages you also need Telegram or [an address of your own](docs/setup.md#send-the-messages-to-your-own-address).

1. Copy this repo and run `npm install`.
2. Put your name, address, description, links and services in [`src/config.ts`](src/config.ts).
3. Replace the logo in `src/logo.ts` and the pictures in `public/`. The colors are in `public/style.css`.
4. Run `npm run dev` to see it on your computer. Open `http://localhost:8787/__scheduled` to run a check, and load the page again after a minute.
5. [Put it online](docs/setup.md).

## License

MIT, see [LICENSE](LICENSE). The Inter font is under the SIL Open Font License, see [public/fonts/OFL.txt](public/fonts/OFL.txt). The Besfort name and logo are not included, see [TRADEMARKS.md](TRADEMARKS.md).

# Status

Checks our website every two minutes, shows the result on one page and sends a message to a phone when something breaks. It runs as one [Cloudflare Worker](https://developers.cloudflare.com/workers/) with a small [D1](https://developers.cloudflare.com/d1/) database.

## What it does

- It asks for each address like a visitor and waits up to 10 seconds for the whole answer.
- The answer has to be a success. If you set a word, the answer also has to contain it, so a page that loads but is empty counts as down.
- A failed check is repeated twice, 10 seconds apart. Only when all three fail is the service down.
- You get one message when a service goes down and one when it is back. If a message can't be sent, it is sent again with the next round.
- During planned maintenance a service isn't checked, so it raises no alarm and doesn't count against the uptime.
- The page shows the uptime for 24 hours, 7, 30 and 90 days, and the outages of the last 90 days. It works without JavaScript and sets no cookies.

It can't tell you about an outage of Cloudflare itself, because it runs there.

## Add a service

Add one entry in [`src/config.ts`](src/config.ts):

```ts
{ id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' }
```

To check something without showing it on the page, put it as a JSON list in the same form into the Worker's secret `MORE_SERVICES`: `npx wrangler secret put MORE_SERVICES`.

Keep both lists together to 16 services or fewer: a round makes up to three requests for each one, and one more for the message. Planned maintenance goes into `src/config.ts` too.

## Set it up for yourself

1. Copy this repo and run `npm install`.
2. Put your own services and address in `src/config.ts`, your name in `src/page.ts` and `src/check.ts`, and your logo in `src/page.ts` and `public/`.
3. Run `npx wrangler d1 create status` and put the id it shows into `wrangler.jsonc`.
4. Run `npx wrangler d1 execute status --remote --file schema.sql`.
5. Make a Telegram bot with [@BotFather](https://t.me/BotFather) and press Start in the chat with it.
6. Run `npx wrangler deploy`, then `npx wrangler secret put TELEGRAM_TOKEN` and `npx wrangler secret put TELEGRAM_CHAT`. The second one is the number of your chat with the bot. You find it as `chat.id` in the answer of `https://api.telegram.org/bot<token>/getUpdates`, after you have pressed Start.
7. Connect your own address to the Worker in the Cloudflare dashboard.

`npm run dev` starts it on your computer. Open `/__scheduled` there to run a round of checks. `npm test` runs the tests.

## Licence

MIT, see [LICENSE](LICENSE). The Sora font is under the SIL Open Font License, see [public/fonts/OFL.txt](public/fonts/OFL.txt). The Besfort name and logo are not included, see [TRADEMARKS.md](TRADEMARKS.md).

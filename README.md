# Status

Checks our website every two minutes, shows the result on one page and sends a message to a phone when something breaks. It runs as one [Cloudflare Worker](https://developers.cloudflare.com/workers/) with a small [D1](https://developers.cloudflare.com/d1/) database.

## What it does

- It asks for each address like a visitor and waits up to 10 seconds for the whole answer.
- The answer has to be a success. If you set a word, the answer also has to contain it, so a page that loads but is empty counts as down.
- A failed check is repeated twice, 10 seconds apart. Only when all three fail is the service down.
- You get one message when a service goes down and one when it is back. If a message can't be sent, it is sent again with the next round.
- During planned maintenance a service isn't checked, so it raises no alarm and doesn't count against the uptime.
- The page shows the uptime and the outages of the last 90 days. It works without JavaScript and sets no cookies.
- A second page, `/checks`, is only for you. It shows every check with its response times, the reason for each outage and which messages Telegram accepted, and it has a button that sends a test. It says so when the checker itself has stopped.
- Every Monday you get a short summary of the last seven days, also when nothing was down. If it doesn't come, look at `/checks`.

It can't tell you about an outage of Cloudflare itself, because it runs there.

## Add a service

Add one entry in [`src/config.ts`](src/config.ts):

```ts
{ id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' }
```

To check something without showing it on the public page, put it as a JSON list in the same form into the Worker's secret `MORE_SERVICES`: `npx wrangler secret put MORE_SERVICES`. You get a message when that list has a mistake.

Keep both lists together to six services or fewer, so that all of them can be checked at the same time. Planned maintenance goes into `src/config.ts`. In a public repo everybody can read it there, so leave out services that you don't want to show.

## Set it up for yourself

1. Copy this repo and run `npm install`.
2. Put your own services and address in `src/config.ts`, your name in `src/page.ts`, `src/checks.ts`, `src/check.ts` and `scripts/check-live.sh`, and your logo in `src/layout.ts` and `public/`.
3. Run `npx wrangler d1 create status` and put the id it shows into `wrangler.jsonc`.
4. Run `npx wrangler d1 execute status --remote --file schema.sql`.
5. Make a Telegram bot with [@BotFather](https://t.me/BotFather) and press Start in the chat with it.
6. Run `npx wrangler deploy`, then `npx wrangler secret put TELEGRAM_TOKEN` and `npx wrangler secret put TELEGRAM_CHAT`. The second one is the number of your chat with the bot. You find it as `chat.id` in the answer of `https://api.telegram.org/bot<token>/getUpdates`.
7. Connect your own address to the Worker in the Cloudflare dashboard.

`npm run dev` starts it on your computer. Open `/__scheduled` there to run a round of checks. `npm test` runs the tests.

## Open the page with all checks

`/checks` answers "Not found" until this is done:

1. Turn on Cloudflare Zero Trust and add the service you sign in with, such as Microsoft Entra ID or Google, under Integrations > Identity providers.
2. Add a self-hosted Access application for `status.example.com/checks` with one rule that allows only your email address.
3. Set three secrets with `npx wrangler secret put`: `ACCESS_TEAM` is your team name without `.cloudflareaccess.com`, `ACCESS_AUD` is the audience tag of the application, and `ACCESS_EMAIL` is your email address.

The Worker also checks every sign-in itself.

## Get a message before a free amount is used up

The checker can also read, every ten minutes, how much of the free amounts for R2, Workers and D1 your Cloudflare account has used. You get a message at 50% and at 80%, and `/checks` shows every amount. It only warns you and stops nothing. The checker uses the same free amounts, so once they are used up it can stop too, until midnight UTC.

Set two secrets with `npx wrangler secret put`: `USAGE_ACCOUNT` is your account ID, and `USAGE_TOKEN` is an API token with only the permission Account Analytics: Read. A third one, `USAGE_NOTE`, is optional: its text is added to the message at 80% for R2, for example what you want to pause then.

## Licence

MIT, see [LICENSE](LICENSE). The Inter font is under the SIL Open Font License, see [public/fonts/OFL.txt](public/fonts/OFL.txt). The Besfort name and logo are not included, see [TRADEMARKS.md](TRADEMARKS.md).

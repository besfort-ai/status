# Set it up

First [put your name and services in](../README.md#make-it-yours). Then do the first section here. The others are optional.

## Put it online

These steps create a [Worker](https://developers.cloudflare.com/workers/) and a [D1](https://developers.cloudflare.com/d1/) database in your Cloudflare account.

1. Run `npx wrangler d1 create status`. In `wrangler.jsonc`, replace the `database_id` with the id it shows. If wrangler offers to change the file for you, say no.
2. Run `npx wrangler d1 execute status --remote --file schema.sql`.
3. Run `npx wrangler deploy`.
4. Connect your address to the Worker in the Cloudflare dashboard.

The page shows the first result after a few minutes.

## Get messages on your phone

1. Make a Telegram bot with [@BotFather](https://t.me/BotFather) and press Start in the chat with it.
2. Run `npx wrangler secret put TELEGRAM_TOKEN` and paste the token of the bot.
3. Open `https://api.telegram.org/bot<token>/getUpdates` and look for `chat.id`. Put this number in with `npx wrangler secret put TELEGRAM_CHAT`.

A message that can't be sent is sent again two minutes later. The checks run at Cloudflare, so when Cloudflare itself is down, no message comes.

## Services

An entry in `src/config.ts` looks like this:

```ts
{ id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' }
```

A service is down when it takes over 10 seconds, answers with an error or answers without the word, three times in a row. The word is optional.

To check something without showing it on the public page, put it into the secret `MORE_SERVICES`, as a JSON list in the same form: `[{ "id": "shop", "name": "Shop", "url": "https://shop.example.com/" }]`. Keep both lists together to six services or fewer.

Planned maintenance goes into `src/config.ts` too. The service isn't checked in that time, so there is no alarm and the uptime stays as it is:

```ts
{ from: '2027-01-31T20:00Z', to: '2027-01-31T22:00Z', services: ['shop'], text: 'New server' }
```

After a change in `src/config.ts`, run `npx wrangler deploy` again.

## Open the page with all checks

`/checks` shows every service with its response times, the reason for each outage and the messages to your phone. It also shows when the checks have stopped, and has a button that sends a test message. Until you set up the sign-in, it answers "Not found":

1. Turn on Cloudflare Zero Trust and add the service you sign in with, for example Microsoft Entra ID or Google.
2. Add a self-hosted Access application for `status.example.com/checks`, with one rule that allows only your email address.
3. Set three secrets with `npx wrangler secret put`:
   - `ACCESS_TEAM`: your team name, without `.cloudflareaccess.com`
   - `ACCESS_AUD`: the audience tag of the application
   - `ACCESS_EMAIL`: your email address

## Add your own script to the page with all checks

`/checks` can load one script of yours. Run `npx wrangler d1 execute status --remote --file schema.sql` once if your database has no table `extras`. Then add a row to it, with `checks` as `name` and the script as `body`. The script can read the results on the page as JSON from `/checks/results.json`, behind the same sign-in. Delete the row to remove the script, and load the page again after each change.

The page shows new results every minute. Elements that your script adds directly to `main` or `body` stay. Your script can listen for these events on `document`:

- `checks:update`: the page shows new results. `detail` holds them, as in `/checks/results.json`.
- `checks:stale`: new results can't be loaded, or the sign-in has run out.
- `checks:test`: somebody sends a test message. `detail.state` is `sending`, then `sent` or `failed`. It is also `failed` when no answer came.

## Know before a free amount is used up

You can get a message when your Cloudflare account has used 50% and 80% of the free amounts for R2, Workers and D1. Set two secrets with `npx wrangler secret put`:

- `USAGE_ACCOUNT`: your account ID
- `USAGE_TOKEN`: an API token with only the permission Account Analytics: Read

## Show numbers of your own

`/checks` can show how much of something is used, such as a disk or a monthly allowance. A program of yours sends the numbers, and only the page with all checks shows them. They raise no alarm.

1. Run `npx wrangler d1 execute status --remote --file schema.sql` once if your database has no table `extras`.
2. Make a long random key. This writes it into a file that only you can read, as the header that `curl` sends:

   ```sh
   (umask 077; echo "Authorization: Bearer $(openssl rand -hex 32)" > ~/.numbers-key)
   ```

3. Store the same key in the Worker: `cut -d ' ' -f 3 ~/.numbers-key | npx wrangler secret put NUMBERS_KEY`. Until then `/numbers` answers "Not found", and it does the same for a wrong key.
4. Send a list. `curl` reads the key from the file, so it isn't on the command line:

   ```sh
   curl --header @"$HOME/.numbers-key" --data '[
     { "name": "Backup disk", "used": 0.42 },
     { "name": "Build minutes", "used": 0.8, "resets": 1798761600 }
   ]' https://status.example.com/numbers
   ```

Each list replaces the one before, and an empty list `[]` takes the section off the page. A list has up to 20 entries and 8 KB:

- `name`: up to 40 letters, and each name only once
- `used`: the share that is used, from 0 to 1
- `resets`: when it starts at 0 again, in seconds since 1970. You can leave it out.

A list with a mistake is refused as a whole, and the answer says what is wrong. Send the list again at least every 30 minutes, also when nothing has changed. Otherwise the bars turn grey and the page shows when the last update came.

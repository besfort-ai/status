# Set it up

First [put your name and services in](../README.md#make-it-yours). Then do the first section here. The others are optional.

## Put it online

These steps create a [Worker](https://developers.cloudflare.com/workers/) and a [D1](https://developers.cloudflare.com/d1/) database in your Cloudflare account.

1. Run `npx wrangler d1 create status`. In `wrangler.jsonc`, replace the `database_id` with the id it shows. If wrangler offers to change the file for you, say no.
2. Run `npx wrangler d1 execute DB --remote --file schema.sql`. `DB` stands for the database in `wrangler.jsonc`, whatever its name is.
3. Run `npx wrangler deploy`.
4. Connect your address to the Worker in the Cloudflare dashboard.

The page shows the first result after a few minutes.

## Bring your copy up to date

The history is in your D1 database, and these steps keep it. Run them in the folder of your copy, on `main`, with `wrangler.jsonc` and `src/config.ts` as you use them. They are the same for each later update.

1. [Save the history](#save-the-history-and-move-it) to a file.
2. Commit your own changes, and keep a way back with `git branch -f before-update`. In a later update, this moves the branch to the version that you have now. Without git in the folder, run `git init -b main`, `git add .` and `git commit -m "My copy"` first.
3. Get the new version. The first line is only for the first update, so leave it out when `git remote` already lists `upstream`:

   ```sh
   git remote add upstream https://github.com/besfort-ai/status.git
   git fetch upstream
   git merge --no-ff upstream/main
   ```

4. Keep what is yours, as described below, and commit.
5. Run `npm ci` and `npm test`. The test names what is missing or wrong in `src/config.ts`.
6. Run `npm run upgrade-db -- --remote`. It adds the tables and columns that your database doesn't have. It never deletes a row, and you can run it as often as you like. It asks before it changes the database at Cloudflare. With `--local` it does the same for the database of `npm run dev`.
7. Run `npx wrangler deploy`.

If your repo puts each push live by itself, do step 6 before you push.

### What stays yours

A merge can stop at a conflict in these files. Also look at what it changed in them without one, with `git diff before-update -- src public wrangler.jsonc`.

- `src/config.ts`: keep your values, and take in what is new, such as a new list. It can be empty.
- `src/logo.ts`: keep yours.
- The pictures in `public/`: keep yours, for example with `git checkout --ours public/favicon.ico`. The picture for shared links has had other names. `og:image` in `src/page.ts` has the one that counts, so move your picture there, for example with `git add public/og-image.png` and `git mv -f public/og-image.png public/preview-3.png`.
- The colors: take the new `public/style.css`, in a conflict with `git checkout --theirs public/style.css`, and put your colors into `:root` and the `light-dark()` values at its top again.
- `wrangler.jsonc`: keep your `name`, `database_name` and `database_id`, and take in new lines.
- `.github/workflows/deploy.yml`, if you use it: keep the name of your repo in it.

### When git refuses to merge

A copy made with "Use this template" or as a download shares no history with this repo, and git says `refusing to merge unrelated histories`. Take the new files instead of step 3, and then your own ones back:

```sh
git checkout upstream/main -- .
git checkout before-update -- src/config.ts src/logo.ts wrangler.jsonc 'public/*.png' 'public/favicon.*'
```

Leave out `src/logo.ts` if your copy had none. This replaces every other file that you changed. `git diff before-update` shows what is different now, to take back your colors and other changes. Then add what is new to `src/config.ts`, commit and go on with step 5.

### What to look at afterwards

- The public page shows your name, logo, colors and services, and the days from before. Look again after 10 minutes: it must not say "No recent checks".
- `/status.json` and `/feed.xml` answer.
- On `/checks`, if you use it, the button for a test message works.

A copy from before response times were stored has none for its old checks. Averages that include those checks are lower than they should be until the checks are too old to count.

### Go back

The database can stay as it is, because the version from before works with the added tables and columns. Deploy that version:

```sh
git switch before-update
npm ci
npx wrangler deploy
```

Then go back to your branch with `git switch main`. It still has the update. If your repo puts each push live, also undo it there, with `git revert -m 1 <commit of the merge>`, or without `-m 1` if you took the files instead. Revert that revert before you update again.

## Save the history and move it

This writes all tables and rows of your database into one file:

```sh
npx wrangler d1 export DB --remote --output ../status-history.sql
```

The database doesn't answer other requests while this runs. The file has everything that the page with all checks shows, so keep it private and out of your repo. `DB` is the name under which `wrangler.jsonc` has your database. With `--local` instead of `--remote`, these commands use the database on your computer.

To put it into another database:

1. Create one with `npx wrangler d1 create status-2`. In `wrangler.jsonc`, put its `database_name` and `database_id` in place of the old ones.
2. Run `npx wrangler d1 execute DB --remote --file ../status-history.sql`. The database has to be empty, so don't run `schema.sql` before. With a table that is there already, the command stops with an error.
3. Run `npm run upgrade-db -- --remote`, in case the file is from an older version.
4. Run `npx wrangler deploy`.

What is checked between the export and the deploy stays in the old database only, and a message about that time can come twice.

### What isn't in the copy

Neither your repo nor this file has the secrets: `TELEGRAM_TOKEN`, `TELEGRAM_CHAT`, `WEBHOOK_URL`, `WEBHOOK_KEY`, `ACCESS_TEAM`, `ACCESS_AUD`, `ACCESS_EMAIL`, `USAGE_ACCOUNT`, `USAGE_TOKEN`, `NUMBERS_KEY`, `MORE_SERVICES` and `CLOUD_HEALTH_URL`. `npx wrangler secret list` shows which ones your Worker has, but not their values. A new database for the same Worker keeps them. In another Cloudflare account, set each one again, set up the sign-in of `/checks` and connect your address there, and turn off the old Worker so that it sends no more messages.

## Get messages on your phone

1. Make a Telegram bot with [@BotFather](https://t.me/BotFather) and press Start in the chat with it.
2. Run `npx wrangler secret put TELEGRAM_TOKEN` and paste the token of the bot.
3. Open `https://api.telegram.org/bot<token>/getUpdates` and look for `chat.id`. Put this number in with `npx wrangler secret put TELEGRAM_CHAT`.

A message that can't be sent is sent again two minutes later. The checks run at Cloudflare, so when Cloudflare itself is down, no message comes.

## Send the messages to your own address

A program of yours can get the messages too, beside Telegram or instead of it. Run `npx wrangler secret put WEBHOOK_URL` and paste its address, which has to start with `https://`. Each message then arrives there as a POST request with this JSON:

```json
{
  "kind": "alarm",
  "text": "🔴 Shop: down since 31 Jan, 20:06 UTC. Answered with error 503.\nhttps://status.example.com",
  "time": "2027-01-31T20:06:00Z"
}
```

- `kind` is `alarm`, `back`, `week` for the summary on Monday or `test`. `back` means that everything in the message is over. A message in which one service goes down and another one is back is an `alarm`.
- `text` is what Telegram gets, with one line for each piece of news.
- `time` is when the check or the test started, in UTC.

Answer within 10 seconds with a status from 200 to 299. Then the message counts as accepted. Any other answer, also one that leads to another address, means that it is sent again two minutes later, with a new `time` and with the news since then. Only a test isn't sent again. When your answer comes too late, you can get the same news twice.

With both ways set, each one gets every message, and only the one that didn't accept it gets it again. A new way starts with the next news and doesn't get what was told before. That is also so for a way that you delete and set again later: what it missed is dropped within a few minutes after you delete it. A new address that you set without deleting the old one first gets what the old one missed. To stop using Telegram, delete both of its secrets with `npx wrangler secret delete`. `/checks` shows which way accepted each message, and its button tests all of them. An older database works as it is.

To make sure that a message comes from your status page, make a key with `openssl rand -hex 32`, and give it to your program and to `npx wrangler secret put WEBHOOK_KEY`. Each request then has a header like this:

```
X-Status-Signature: t=1801425964,v1=5f0c…
```

`t` is the time of sending, in seconds since 1970. `v1` is the HMAC-SHA-256 of `t`, a dot and the body, with your key as text, in hex. Check it over the body exactly as it arrived, before you read the JSON. In Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function isGenuine(header, body, key) {
  const [, time, signature] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '') ?? [];
  // A request older than five minutes can be a copy that somebody sends again.
  if (!time || Math.abs(Date.now() / 1000 - time) > 300) return false;
  const right = createHmac('sha256', key).update(`${time}.${body}`).digest('hex');
  return timingSafeEqual(Buffer.from(signature), Buffer.from(right));
}
```

## Services

An entry in `src/config.ts` looks like this:

```ts
{ id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' }
```

A service is down when it takes over 10 seconds, answers with an error or answers without the word, three times in a row. The word is optional.

To check something without showing it on the public page, put it into the secret `MORE_SERVICES`, as a JSON list in the same form: `[{ "id": "shop", "name": "Shop", "url": "https://shop.example.com/" }]`.

The Worker itself has no hardcoded limit on the number of services. How many it can check depends on the limits of your Cloudflare plan. On the Free plan, these count:

- [D1 queries in one run of the Worker](https://developers.cloudflare.com/d1/platform/limits/), at most 50. You reach this one first. Each round writes 4 statements for each service and needs at least 4 more. Count each statement as a query, also in a batch. Some rounds need about 20 more: those that also read the [free amounts](#know-before-a-free-amount-is-used-up), send the weekly summary or delete old results. Alarms and repeated writes add to that.
- [Subrequests in one run](https://developers.cloudflare.com/workers/platform/limits/), with up to three visits to each service.
- [D1 rows written per day](https://developers.cloudflare.com/d1/platform/pricing/).

**On the Free plan, six services are a safe number**, counting `src/config.ts`, `MORE_SERVICES` and [`CLOUD_HEALTH_URL`](#check-a-cloud-and-a-relay) together. With six, the round with the weekly summary and the free amounts needs 48 queries, and with seven it needs 52. An alarm in that same round can still take six over the limit. Any number of alarms in one message needs 3 queries more: 2 to note the message and 1 to mark them as told. When alarms about [telemetry](#send-telemetry-about-your-agents) or the [heartbeat](#check-a-cloud-and-a-relay) start or end, another 3 come before that: 2 to write them down and 1 to read the news again. When something [snoozed or muted](#snooze-or-mute-an-alarm) ends, 1 more marks it, for any number of them. It is more when Telegram and the webhook get different messages. Results and alarms are written first, so then it is the summary that can be delayed or missing from the messages on `/checks`. With many more services, results and alarms fail too. `npm test` reports more than six entries in `src/config.ts`, but it can't see `MORE_SERVICES` and `CLOUD_HEALTH_URL`.

Planned maintenance goes into `src/config.ts` too. The service isn't checked in that time, so there is no alarm and the uptime stays as it is. An outage that is still open ends at the start of the maintenance, with one message to you. If the service is still down afterwards, a new outage starts:

```ts
{ from: '2027-01-31T20:00Z', to: '2027-01-31T22:00Z', services: ['shop'], text: 'New server', at: '2027-01-28T09:00Z' }
```

`at` is optional and says when you entered it. The [feed](#let-people-follow-the-page) dates the maintenance with it, and without it with the start, which some readers can't handle while it is in the future.

`npm test` also finds mistakes in `services`, `maintenance` and [`expiries`](#know-before-a-certificate-or-a-key-runs-out), such as an id used twice, an address that doesn't start with `https://`, a time that isn't exactly in the form above, overlapping maintenance of one service or a text with more than 500 characters. It reads only `src/config.ts`, so maintenance can't name a service that is only in `MORE_SERVICES`.

After a change in `src/config.ts`, run `npm test` and then `npx wrangler deploy` again.

## Know before a certificate or a key runs out

A Worker can't see the certificate of a site it checks, so you enter the day yourself. Add it to `expiries` in `src/config.ts`, for a certificate, a domain, a key or anything else that stops working on a known day:

```ts
{ what: 'Certificate of shop.example.com', on: '2027-04-30' }
```

You get one message 14 days before and one 3 days before, from 07:00 UTC, and `/checks` shows each date with the days that are left. Nothing of this is on the public page. A date that you enter later than that gets one message at once.

**The date is not checked against anything.** After you renew, put the new one in, and the warning ends by itself. When something is renewed automatically, its date changes too. `npm test` finds a date that isn't a real day in this form, but it can't tell whether it is the right one. A day in the past is accepted and shows as "Ran out".

To keep private expiry dates out of your repository, a program of yours can also send them to `POST /expiries` using the same `NUMBERS_KEY` as [the numbers](#show-numbers-of-your-own):

```sh
curl --header "@$HOME/.status-numbers" \
  --data '[{ "what": "Certificate of shop.example.com", "on": "2027-04-30" }]' \
  https://status.example.com/expiries
```

The list has 0 to 100 entries and at most 16 KB, each with `what` (1 to 100 characters on one line) and `on` (`YYYY-MM-DD`), without duplicate `(what, on)` pairs. Each push replaces the pushed list in the database and is merged with `expiries` in `src/config.ts`. An empty list clears the pushed entries, and a payload with a mistake returns 400 without changing what was stored.

## Which time is shown

The public page, `/feed.xml`, `/status.json` and the messages use UTC, for every visitor. UTC has no summer time. A day also runs from midnight to midnight UTC: in the bars and the uptime, in the weekly summary on Monday, which goes out from 07:00, in the warnings about dates and when old results are deleted.

Only `/checks` shows times in your own time zone, which Cloudflare tells from where you are, and it names that zone. When the clocks go back, a time there can come twice. How long something lasted is the time that really passed, also when the clocks change in between. From 48 hours on it is given in days.

## Tell visitors what is going on

During an outage you can say in your own words what you know and when you will write again. Add a note at the top of `notes` in `src/config.ts`, with the time in UTC and the ids of the services it is about:

```ts
{ at: '2027-01-31T20:15Z', services: ['shop'], text: 'We found the cause and are bringing the shop back.' }
```

It is live after a deploy. `npm test` finds a note with a mistake, so run it before you deploy: a time that isn't valid or is in the future, a service that isn't on the public page, no text or more than 500 characters. The workflow in `.github/workflows/deploy.yml` does both after each merge.

- A note stands below an outage of its service when its time is between the start and 24 hours after the end. An outage that still goes on is also shown at the top of the page when it has notes, and they stand only there.
- Without such an outage it stands at the top as a notice for 24 hours, for example when something is only slow.
- The headline shows only what the checks measured, and a note doesn't change it.
- The text is plain. HTML in it isn't used, and an address doesn't become a link.
- A note disappears after 90 days, like the outages.

## Let people follow the page

`/feed.xml` is an Atom feed with what the public page says about outages, your notes and planned maintenance, and "RSS / Atom" at the bottom of the page leads to it.

To get it into Microsoft Teams, make a flow in Power Automate that starts with "When a feed item is published" of the [RSS connector](https://learn.microsoft.com/en-us/connectors/rss/), with `https://status.example.com/feed.xml` as the URL, and goes on with "Post message in a chat or channel" of the [Teams connector](https://learn.microsoft.com/en-us/connectors/teams/). Set "Chosen property will be used to determine which items are new" to `UpdatedOn`, so that the end of an outage and a new note are posted too, and expect a message up to half an hour later, because the flow can't look more often than that.

## Read the status from another program

`/status.json` has what the public page says now, as data. Any website can read it, it sets no cookie, and like the page it is up to a minute old:

```json
{
  "version": 1,
  "status": "outage",
  "headline": "Shop outage",
  "lastCheck": "2027-01-31T20:14:00Z",
  "services": [
    { "id": "website", "name": "Website", "status": "operational", "uptime90Days": 100, "uptimeSince": "2026-11-03" },
    { "id": "shop", "name": "Shop", "status": "outage", "uptime90Days": 99.95, "uptimeSince": "2026-11-03" }
  ],
  "outages": [{ "service": "shop", "started": "2027-01-31T20:06:00Z" }],
  "maintenance": [
    { "services": ["website"], "from": "2027-02-03T20:00:00Z", "to": "2027-02-03T22:00:00Z", "text": "New server" }
  ]
}
```

`status` is one of these words, for the whole page and for each service:

| Word | For a service | For the whole page |
| --- | --- | --- |
| `operational` | The last check was good. | All services are operational. |
| `outage` | The service is down. | At least one service is down. |
| `maintenance` | Planned maintenance is going on. | No service is down or unknown, and at least one is in maintenance. |
| `unknown` | There was no check for 10 minutes, or none yet. | No service is down, and at least one is unknown. |

- `headline` is the headline of the page. It is meant for people, so let your program decide by `status`.
- `uptime90Days` is the percent of good checks in the last 90 days, rounded down. `uptimeSince` is the first day it counts. Both are `null` without a check.
- `outages` has the outages that go on now. `maintenance` has what is planned or going on.
- All times are in UTC. `lastCheck` is `null` before the first check.

When the results can't be read, the answer has the HTTP status 503 and only this, without services or outages:

```json
{ "version": 1, "status": "unknown", "headline": "Status unavailable" }
```

A program should also treat no answer as `unknown`.

## Open the page with all checks

`/checks` shows every service with its response times, the reason for each outage and the messages that went out. It also shows when the checks have stopped, and has a button that sends a test message. Until you set up the sign-in, it answers "Not found":

At the top it sums up the services, the fullest 5-hour and weekly window of your agents, the worker pool, the queue and CI. Below that are five views: **Overview** says only what needs a look, **Health & Infra** has the services and the free amounts, **AI Quotas** your agents and numbers, **Queue & CI** the queue and the runners, and **Alerts & History** the messages and outages. The left and right arrow keys move between them, and the address says which one is open. Without scripts all of them stand below each other. What comes from [telemetry](#send-telemetry-about-your-agents) is grey when nothing arrived for 30 minutes.

1. Turn on Cloudflare Zero Trust and add the service you sign in with, for example Microsoft Entra ID or Google.
2. Add a self-hosted Access application for `status.example.com/checks`, with one rule that allows only your email address.
3. Set three secrets with `npx wrangler secret put`:
   - `ACCESS_TEAM`: your team name, without `.cloudflareaccess.com`
   - `ACCESS_AUD`: the audience tag of the application
   - `ACCESS_EMAIL`: your email address

## Check a Cloud and a Relay

Both are only on `/checks` and in your messages, never on the public page.

- **Cloud health:** run `npx wrangler secret put CLOUD_HEALTH_URL` and paste an `https://` address that answers without an error while your Cloud works. It is checked like a service with the id `cloud`, so it also counts towards the number of [services](#services) your plan can check. Don't give another service the id `cloud`, in `src/config.ts` or in `MORE_SERVICES`. Otherwise the address is not checked, and `/checks` says so.
- **Relay heartbeat:** let your Relay send an empty request at least every few minutes. It uses the same key as [the numbers](#show-numbers-of-your-own), so follow steps 1 to 3 there first:

  ```sh
  curl --header "@$HOME/.status-numbers" --request POST https://status.example.com/heartbeat
  ```

  After the first one, you get a message when none arrived for 10 minutes. To stop, stop what sends it, then run `npx wrangler d1 execute DB --remote --command "DELETE FROM extras WHERE name = 'heartbeat'; DELETE FROM outages WHERE service = 'telemetry/heartbeat'"`.

### Send the heartbeat with systemd

When your Relay is a systemd system service on Linux, the files in [`heartbeat/`](../heartbeat) send the request every 4 minutes, and only while that service is active. The machine needs `curl`. The key also lets its holder send numbers, telemetry and expiry dates, so put it only on a machine you trust with that.

1. Copy the folder `heartbeat/` and your key file `.status-numbers` to the machine of the Relay, and run the next steps in the folder that has both.
2. Install the script and give the key to a user of its own, which alone can read it:

   ```sh
   sudo useradd --system --no-create-home --shell /usr/sbin/nologin status-heartbeat
   sudo install -m 755 heartbeat/heartbeat.sh /usr/local/bin/status-heartbeat
   sudo install -d /etc/status-heartbeat
   sudo install -o status-heartbeat -m 400 .status-numbers /etc/status-heartbeat/key
   ```

   Then delete the copy of `.status-numbers` that you made in step 1. Keep the file if it is the original, for example because this machine also sends your numbers or telemetry.

3. Write your address and the name of the Relay's service into `/etc/status-heartbeat/env`:

   ```sh
   STATUS_ADDRESS=https://status.example.com
   RELAY_UNIT=relay.service
   ```

4. Switch it on:

   ```sh
   sudo install -m 644 heartbeat/status-heartbeat.service heartbeat/status-heartbeat.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now status-heartbeat.timer
   ```

5. Run `sudo systemctl start status-heartbeat.service` and look at `journalctl -u status-heartbeat.service`. Then `/checks` shows when the last heartbeat arrived. While the Relay is stopped, the log says so and nothing is sent. A service name that systemd doesn't know is an error there.

To stop sending, run `sudo systemctl disable --now status-heartbeat.timer`.

## Snooze or mute an alarm

Run `npx wrangler d1 execute DB --remote --file schema.sql` once if your database has no table `extras`. Without it nothing can be snoozed or muted, and the buttons lead to an error page.

Under **Alerts & History** on `/checks`, each check and alarm can be snoozed for 1 hour, 24 hours or 7 days, or muted until you unmute it. No message goes out about it in that time, and the pages still show its state. When it still goes on after a snooze, you get the message then. What starts and ends while it is muted is never told, and neither is the end of an alarm that you were told about before.

The summary on Monday leaves out what is snoozed or muted at that time, and outages that ended while they were muted. When it has nothing else to report, it says "nothing to report, apart from what was muted". It names a free amount only while the alarm for it isn't muted.

The message that the database isn't working is the exception. It names the services that are down, and leaves out the snoozed and muted ones only when the database can still be read. When it can't, nobody knows which ones those are, so the message names them too, and can come again when one of them goes down or comes back.

## Add your own script to the page with all checks

`/checks` can load one script of yours. Run `npx wrangler d1 execute DB --remote --file schema.sql` once if your database has no table `extras`. Then add a row to it, with `checks` as `name` and the script as `body`. The script can read the results on the page as JSON from `/checks/results.json`, behind the same sign-in. Delete the row to remove the script, and load the page again after each change.

The page shows new results every minute. Elements that your script adds directly to `main` or `body` stay. Your script can listen for these events on `document`:

- `checks:update`: the page shows new results. `detail` holds them, as in `/checks/results.json`.
- `checks:stale`: new results can't be loaded, or the sign-in has run out.
- `checks:test`: somebody sends a test message. `detail.state` is `sending`, then `sent` or `failed`. It is also `failed` when no answer came or when only one of two ways accepted the message.

## Know before a free amount is used up

You can get a message when your Cloudflare account has used 50% and 80% of the free amounts for R2, Workers and D1. Set two secrets with `npx wrangler secret put`:

- `USAGE_ACCOUNT`: your account ID
- `USAGE_TOKEN`: an API token with only the permission Account Analytics: Read

## Show numbers of your own

The page with all checks can show numbers that a program of yours sends, such as how full a disk is or how much of a monthly allowance is used. Each one gets a bar. Nobody sees them without the sign-in, and they raise no alarm.

1. Run `npx wrangler d1 execute DB --remote --file schema.sql` once if your database has no table `extras`.
2. Make a long random key, in a file that only you can read:

   ```sh
   (umask 077 && echo "Authorization: Bearer $(openssl rand -hex 32)" > "$HOME/.status-numbers")
   ```

3. Run `npx wrangler secret put NUMBERS_KEY` and paste the key from that file, which is the part after `Bearer `.
4. Send a list. `curl` reads the key from the file, so it isn't on the command line, where other programs could see it:

   ```sh
   curl --header "@$HOME/.status-numbers" \
     --data '[{ "name": "Backup disk", "used": 0.42 }, { "name": "Mobile data", "used": 0.8, "resets": 1893456000 }]' \
     https://status.example.com/numbers
   ```

The list has 0 to 20 entries and at most 8 KB:

- `name`: 1 to 40 characters on one line, each name only once
- `used`: the used share, from 0 to 1
- `resets`: when it starts again, in whole seconds since 1970. You can leave it out. The page shows only a time in the future.

Each list replaces the one before, and an empty list removes the section. A list with a mistake is refused, and the one before stays. A wrong key gets the answer "Not found".

Send the list again at least every 30 minutes, also when nothing has changed. Otherwise the page shows the time of the last update, the bars turn grey and the percent loses its color.

## Send telemetry about your agents

A program of yours can send the state of its agents, such as coding assistants that work through a queue, and you get a message when one needs you. It uses the same key as [the numbers](#show-numbers-of-your-own): follow steps 1 to 3 there, then send:

```sh
curl --header "@$HOME/.status-numbers" --data @telemetry.json https://status.example.com/telemetry
```

```json
{
  "agents": [{ "id": "agent-a", "state": "idle", "idleSince": 1801425600,
    "windows": [{ "kind": "5h", "used": 0.6, "resets": 1801440000 }, { "kind": "7d", "used": 0.3 }] }],
  "health": [{ "id": "db", "group": "infra", "name": "Database", "state": "ok" }],
  "queue": { "ready": 2, "inProgress": 1, "inReview": 0, "blocked": 0, "open": 3 },
  "ci": { "minutesUsed": 120, "minutesLimit": 2000, "runnersOnline": 2 },
  "blocked": [{ "title": "Waits for a key", "url": "https://tracker.example.com/items/a", "since": 1801425600 }]
}
```

The answer is 204, or 400 for a payload with a mistake, which changes nothing. It can be at most 16 KB. Unknown fields are refused, and texts can't have control characters. All times are whole seconds since 1970.

| Field | Value |
| --- | --- |
| `agents` | Up to 16, each with its own `id` of 1 to 40 characters, a `state` of `busy`, `idle`, `down` or `limited`, maybe `idleSince`, and `windows`. |
| `windows` | At most one of each `kind`, `5h` and `7d`, with `used` from 0 to 1, and maybe `resets` and a number `pace`, which the page shows as you send it. |
| `health` | Up to 32, each with its own `id`, a `group` of `infra`, `pool`, `sync` or `runner`, a `name` of 1 to 40 characters, a `state` of `ok`, `warn` or `down`, and maybe `detail` of 1 to 80 characters and `ageSec`. |
| `queue` | Optional. The counts `ready`, `inProgress`, `inReview`, `blocked` and `open`, and maybe `failureRate24h` from 0 to 1. |
| `ci` | Optional. Any of `minutesUsed`, `minutesLimit`, `resetsAt`, `runnersOnline`, `runnersBusy` and `queuedJobs`. |
| `blocked` | Optional. Up to 30 pieces of blocked work, which `/checks` lists with their links: a `title` of 1 to 100 characters, an `https://` `url` of at most 300 characters, each only once, and maybe `since`. The 16 KB limit holds for the whole payload. |

Each payload replaces the one before. The next check looks at it, and you get one message when one of these starts and one when it is over:

- A window is used up. When the agent is still `limited` and no window is full, the alarm stays until it isn't.
- An agent is `limited` although no window is used up. The message says how full its fullest window is.
- An agent is `idle` and `queue.ready` is above 0, both for 10 minutes.
- All agents are `idle` and nothing is ready, both for 10 minutes. The message says whether work is blocked or the queue is empty.
- A health item is `down`.
- 80% or more of the CI minutes are used (`ci.minutesUsed` of `ci.minutesLimit`).
- No self-hosted runner is online (`ci.runnersOnline` is 0).
- 20% or more of the jobs failed in the last 24 hours (`queue.failureRate24h`).
- Nothing arrived for 30 minutes. Until something does, the other alarms stay as they are.

The time for the queue counts from the first payload in a row that said so, and so does the time for an agent without `idleSince`. When many alarms come at once, a message takes as many as fit, outages of services first, and the rest follows with the next checks.

So send at least every few minutes. `/checks/results.json` has the newest payload as `telemetry`, with times in UTC and `stale` set after 30 minutes, and nothing of it is public. To stop, delete it together with its open alarms. Otherwise you get the message that nothing arrives, and alarms that are still open never end. No message says that the deleted ones are over. An alarm about the [heartbeat](#check-a-cloud-and-a-relay) stays, as it doesn't come from telemetry:

```sh
npx wrangler d1 execute DB --remote --command "DELETE FROM extras WHERE name = 'telemetry'; DELETE FROM outages WHERE service LIKE 'telemetry/%' AND service <> 'telemetry/heartbeat' AND ended IS NULL"
```

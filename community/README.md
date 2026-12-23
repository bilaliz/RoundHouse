# RoundHouse shared results

The public collection of what RoundHouse users choose to share, and the site that shows it: which engine ran which model
on which graphics card, whether it worked, and how fast. It is one Cloudflare Worker with one D1 database. It is not part
of the app, and the app works without it.

## What it takes

| Row | Sent | Address |
| --- | --- | --- |
| `compat/1` | after a finished run that was ticked to be shared, or after every run by people who turned sharing on: did it work or fail | `POST /v1/compat {install, secret, rows}` |
| `bench/1` | when a person publishes one speed result | `POST /v1/bench {install, secret, rows}` |

`test/fixtures/share-rows.json` has an example of `bench/1`. A row with an unknown field, or a value out of range, is
refused. The same `bench/1` id sent again replaces the row of that setup.

`POST /v1/forget {install, secret, ids?}` deletes. With `ids` (1 to 50) it deletes those speed results. Without `ids` it
deletes every row of the setup, and the setup itself.

Two more addresses are for the app of someone who shares. Both need at least one row of that setup in the collection (else 409)
and its secret (else 403), and both store and count nothing:

| Address | Answers |
| --- | --- |
| `POST /v1/pass {install, secret}` | `{pass, until}`: opens the detailed results. The app opens `<site>/#pass=<pass>` |
| `POST /v1/compare {install, secret, row}` | one `bench/1` row beside the speeds other setups published for the same model, quantisation and card |

Limits a day: 400 rows from one setup, 2000 rows and 20 new setups from one network. At most 50 rows and 128 KB at once.

`bench/1` may also say under which settings the model ran (`settings`) and what it took (`total`, `loadMs`, `peakMb`, `watts`).
Each may be missing, which means the app did not know it. The site then says "Not stated" and never guesses.

A new measure or a new setting of `bench/1` is one line in `MEASURES` or `SETTINGS` in `src/rules.js`. The check, the
storage, the figures and the totals of old rows all read those tables. The database needs no change. Give it a name in `src/site.html` too. It is for people who share unless its id is also in `OPEN_MEASURES` or `OPEN_SETTINGS`.

## What it shows

The page at `/` compares engines for one model, quantisation, graphics card and set of settings. `/privacy` says what is collected.

Everyone sees writing and reading speed over all settings together, for each model, quantisation and card, and whether engines
worked. The other settings, measures and charts are for people who share. `OPEN_MEASURES` and `OPEN_SETTINGS` in `src/rules.js`
are the one place that says what is open, and the Worker keeps to it, not only the page: without a pass, nothing else is in any answer.

A pass (`src/pass.js`) is an expiry day and a signature over it (HMAC-SHA-256, with a random key the Worker makes and keeps in the
table `meta`). It is good until the start (UTC) of the seventh day after it was asked for. Everyone who asks on the same day gets the same one, so it
cannot say who is looking. Deleting the row `pass-key` from `meta` ends all passes at once.

The same figures as JSON. The open ones can be read from every site, the ones for a pass (`Authorization: Bearer <pass>`) only from this one:

| Address | Holds |
| --- | --- |
| `GET /api/results` | open: writing and reading speed over all settings together, and worked or failed, for each engine, model and card |
| `GET /api/model?key=…` | open: the same for one model |
| `GET /api/settings` | the values of each setting, the share of setups that use them, and the settings the page starts at. Without a pass only for model, `bits` and card, with `open: true` |
| `GET /api/view?card=…&context=…` | what every chart shows for one set of settings. Leave out what stays at the start. `m` is the measure, `e` the engines in colour, `f` the engine looked at closely, `x` the setting that changes along the chart. Without a pass only `model`, `bits`, `card`, `m` (`write` or `read`), `e` and `f` count, with `open: true` |

- **Only names that are known.** Engines that RoundHouse ships. Models from a known publisher that exist on Hugging Face:
  the Worker asks once, sending only the name. Known architectures. Graphics cards whose whole name looks like a real card;
  others are "unlisted GPU". Rows with an unknown engine or a name that is not checked yet stay stored, and appear once known.
- **One model, many publishers.** `bartowski/Example-8B-GGUF` and `unsloth/Example-8B-GGUF` at the same quantisation are
  one model. A model without a public source is grouped by architecture, size and quantisation.
- **Worked or failed** counts setups, never runs, and only from 3 setups on. A setup whose runs all worked is "worked", one
  whose runs all failed is "failed", and one with both is "sometimes failed".
- **Speed** is the median of each setup's median. It is shown from one setup on, and marked early below 3.
- **Settings.** The page starts at the most used value of each setting. A row that does not state a setting stays in until someone asks
  for another value of it. A view without results offers the closest one that has some.
- **Speed index** compares engines on the same model and card. 100 is typical.
- **24 months.** Older rows are added to totals without a setup id, where a total stands for at least 3 setups, and are
  deleted. The first request of a day does this, so no timer is needed.

Nobody can prove that a shared result comes from real hardware. The checks keep invented names out, not invented numbers.

## Run it on this computer

Node 24 is enough. Nothing goes online, and SQLite stands in for D1.

```sh
node community/build.mjs
node community/test/local.mjs 18787 --seed          # or --seed=few (5 speeds), --seed=many (some thousand, takes about a minute)
```

Open http://127.0.0.1:18787. `--seed` fills it with invented results through the same addresses the app uses; leave it out
for an empty site. To try the app with it, start RoundHouse with `ROUNDHOUSE_COMMUNITY_URL=http://127.0.0.1:18787`.

Run `node community/build.mjs` after a change in `community/src`, in `lib/sharelists.js`, or to an engine's id, name or
formats. It writes `src/lists.js` and `src/site.js`. The tests (`test/unit/collector.test.js`) fail when these are out of date.

## Put it online

This uses Cloudflare's `cf` command. Its version is fixed in `package.json`, because the folder layout it reads can still change.

```sh
cd community
npm ci
npm run check          # packs the Worker and does a dry run: sends nothing, needs no sign-in
npx cf auth login
npx cf auth whoami     # the right account?
npm run deploy
```

`npm run deploy` packs the Worker itself (`package-worker.mjs`) and runs `cf deploy --prebuilt`. Plain `cf deploy` does not work
here: it wants a build tool in the project, and these modules need none. The first deploy should create the D1 database named in
`cloudflare.config.ts`. If it does not, run `npx cf d1 create --name roundhouse-shared` and deploy again. The Worker makes its own tables.

Then check the address that `cf` prints: `/`, `/privacy` and `/api/results` should all answer.

Last, set that address (without a slash at the end) as `ENDPOINT` in `lib/features/community.js`. Until then the app says that the
collection is not open yet, and sends nothing.

Good to know:

- Figures are made at most once every 5 minutes, and only when something changed. Making them reads about 4 database rows for each
  stored row. The page is answered from slices: the speeds of one card, or of one model, kept ready in the table `kept`. A slice is
  made again only when somebody looks at it and a speed was added or deleted since, and reads only its own rows. The free plan allows 5 million a day, so with constant traffic it is enough for about 4,000 stored rows. It also allows only
  10 ms of processor time for each request. Move to the paid plan before the collection grows past that.
- Cloudflare keeps recovery copies of a D1 database (7 days on the free plan, 30 on the paid plan). The privacy page says so.
